"""
services/cognito_service.py — AWS Cognito authentication layer
==============================================================

User Pool flow
--------------
1. sign_up()           → creates unconfirmed user, sends OTP via SES
2. confirm_sign_up()   → verifies the OTP, activates account
3. resend_confirmation_code() → new OTP to email
4. login()             → InitiateAuth → returns AccessToken + RefreshToken + IdToken
5. refresh_tokens()    → new access token from refresh token (no password)
6. get_user()          → decode access token, return user attributes
7. forgot_password()   → sends reset code (bonus endpoint)
8. confirm_forgot_password() → resets password with code

Environment variables required
-------------------------------
COGNITO_USER_POOL_ID           e.g. ap-southeast-1_AbCdEfGhI
COGNITO_CLIENT_ID              App client ID (no secret = public client; with secret = confidential)
COGNITO_CLIENT_SECRET          Optional — only if app client has a secret
AWS_REGION                     e.g. ap-southeast-1
MOVERSLY_AWS_ACCESS_KEY_ID     Single AWS account used for every AWS service in this app
MOVERSLY_AWS_SECRET_ACCESS_KEY

Cognito User Pool must be configured with:
  - Email as username (or username + email alias)
  - Email verification required
  - SES or Cognito built-in email for OTP delivery
  - Auth flows: ALLOW_USER_PASSWORD_AUTH + ALLOW_REFRESH_TOKEN_AUTH
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import os
from typing import Any, Optional

import boto3
from botocore.exceptions import ClientError
from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger(__name__)

# ── Config ─────────────────────────────────────────────────────────────────────
POOL_ID = os.getenv("COGNITO_USER_POOL_ID", "")

CLIENT_ID = os.getenv("COGNITO_CLIENT_ID", "")

CLIENT_SECRET = os.getenv("COGNITO_CLIENT_SECRET", "")   # optional
AWS_REGION = os.getenv("AWS_REGION", "ap-southeast-1")

MOVERSLY_AWS_ACCESS_KEY_ID = os.getenv("MOVERSLY_AWS_ACCESS_KEY_ID")
MOVERSLY_AWS_SECRET_ACCESS_KEY = os.getenv("MOVERSLY_AWS_SECRET_ACCESS_KEY")

# ── Singleton client ───────────────────────────────────────────────────────────
_idp: Any = None


def _get_client():
    global _idp

    # Single AWS account for this service now — no more STS assume_role
    # cross-account hop, so there are no temporary credentials to expire
    # and refresh. Build the client once and cache it for the life of the
    # process.
    if _idp is None:
        _idp = boto3.client(
            "cognito-idp",
            region_name=AWS_REGION,
            aws_access_key_id=MOVERSLY_AWS_ACCESS_KEY_ID,
            aws_secret_access_key=MOVERSLY_AWS_SECRET_ACCESS_KEY,
        )

        logger.info(f"[cognito] client ready — pool={POOL_ID} region={AWS_REGION}")

    return _idp


def _require_config():
    """Raise if pool/client IDs are not configured."""
    if not POOL_ID or not CLIENT_ID:
        raise RuntimeError(
            "COGNITO_USER_POOL_ID and COGNITO_CLIENT_ID must be set. "
            "See .env.example for configuration."
        )


# ── SECRET_HASH helper ────────────────────────────────────────────────────────
def _secret_hash(username: str) -> Optional[str]:
    """
    Compute the SECRET_HASH required when the App Client has a client secret.
    Returns None if CLIENT_SECRET is not set (public client).
    """
    if not CLIENT_SECRET:
        return None
    msg = username + CLIENT_ID
    digest = hmac.new(
        CLIENT_SECRET.encode("utf-8"),
        msg.encode("utf-8"),
        hashlib.sha256,
    ).digest()
    return base64.b64encode(digest).decode()


def _auth_params(username: str, extra: dict) -> dict:
    """Build AuthParameters dict, injecting SECRET_HASH if needed."""
    params = {"USERNAME": username, **extra}
    sh = _secret_hash(username)
    if sh:
        params["SECRET_HASH"] = sh
    return params


# ── Error mapper ──────────────────────────────────────────────────────────────
class CognitoError(Exception):
    def __init__(self, code: str, message: str):
        self.code = code
        self.message = message
        super().__init__(message)


def _map_error(e: ClientError) -> CognitoError:
    code = e.response["Error"]["Code"]
    msg = e.response["Error"]["Message"]
    logger.warning(f"[cognito] ClientError: {code} — {msg}")
    return CognitoError(code, msg)


# ── Public API ────────────────────────────────────────────────────────────────

def sign_up(email: str, password: str, full_name: str, company_name: str, domain: str, country: str) -> dict:
    """
    Register a new user with email + password + company_name + domain.
    Cognito sends a 6-digit OTP to the email address. company_name/domain
    are stored as custom attributes — the source of truth for which
    domain this account is permanently linked to (one domain per account;
    see db.dynamo.check_and_lock_domain, which validates every analysis
    request against this).

    Returns:
        {"user_sub": str, "confirmed": bool, "delivery": str}
    """
    _require_config()
    client = _get_client()
    try:
        resp = client.sign_up(
            ClientId=CLIENT_ID,
            Username=email,
            Password=password,
            SecretHash=_secret_hash(email) or "",
            UserAttributes=[
                {"Name": "email", "Value": email},
                {"Name": "name", "Value": full_name},
                {"Name": "custom:company_name", "Value": company_name},
                {"Name": "custom:domain", "Value": domain},
                {"Name": "custom:country", "Value": country},
        ],)
        destination = resp.get("CodeDeliveryDetails", {}).get("Destination", email)
        logger.info(f"[cognito] sign_up OK — sub={resp['UserSub']} email={email} domain={domain}")
        return {
            "user_sub": resp["UserSub"],
            "confirmed": resp["UserConfirmed"],
            "delivery": destination,
            "message": f"Verification code sent to {destination}",
        }
    except ClientError as e:
        raise _map_error(e)


def confirm_sign_up(email: str, code: str) -> dict:
    """
    Confirm email with the OTP received after sign_up().

    Returns:
        {"confirmed": True, "message": str}
    """
    _require_config()
    client = _get_client()
    try:
        client.confirm_sign_up(
            ClientId=CLIENT_ID,
            Username=email,
            ConfirmationCode=code,
            SecretHash=_secret_hash(email) or "",
        )
        logger.info(f"[cognito] confirm_sign_up OK — {email}")
        join_group_best_effort(email, REGISTERED_GROUP_NAME)
        return {"confirmed": True, "message": "Email verified. You can now sign in."}
    except ClientError as e:
        raise _map_error(e)


def resend_confirmation_code(email: str) -> dict:
    """
    Resend the OTP to the email address for account confirmation.

    Returns:
        {"delivery": str, "message": str}
    """
    _require_config()
    client = _get_client()
    try:
        resp = client.resend_confirmation_code(
            ClientId=CLIENT_ID,
            Username=email,
            SecretHash=_secret_hash(email) or "",
        )
        destination = resp.get("CodeDeliveryDetails", {}).get("Destination", email)
        logger.info(f"[cognito] resend_code OK — {email}")
        return {
            "delivery": destination,
            "message": f"New verification code sent to {destination}",
        }
    except ClientError as e:
        raise _map_error(e)


def login(email: str, password: str) -> dict:
    """
    Authenticate with email + password via USER_PASSWORD_AUTH flow.

    Returns:
        {
          "access_token":  str,
          "id_token":      str,
          "refresh_token": str,
          "token_type":    "Bearer",
          "expires_in":    int,  # seconds
        }
    """
    _require_config()
    client = _get_client()
    try:
        resp = client.initiate_auth(
            AuthFlow="USER_PASSWORD_AUTH",
            ClientId=CLIENT_ID,
            AuthParameters=_auth_params(email, {"PASSWORD": password}),
        )
        result = resp.get("AuthenticationResult", {})
        logger.info(f"[cognito] login OK — {email}")
        return {
            "access_token": result["AccessToken"],
            "id_token": result["IdToken"],
            "refresh_token": result["RefreshToken"],
            "token_type": result.get("TokenType", "Bearer"),
            "expires_in": result.get("ExpiresIn", 3600),
        }
    except ClientError as e:
        raise _map_error(e)


def refresh_tokens(refresh_token: str, email: str) -> dict:
    """
    Get a new access token using a refresh token. No password required.

    Returns same shape as login() but without refresh_token.
    """
    _require_config()
    client = _get_client()
    try:
        resp = client.initiate_auth(
            AuthFlow="REFRESH_TOKEN_AUTH",
            ClientId=CLIENT_ID,
            AuthParameters=_auth_params(email, {"REFRESH_TOKEN": refresh_token}),
        )
        result = resp.get("AuthenticationResult", {})
        logger.info(f"[cognito] refresh_tokens OK — {email}")
        return {
            "access_token": result["AccessToken"],
            "id_token": result["IdToken"],
            "token_type": result.get("TokenType", "Bearer"),
            "expires_in": result.get("ExpiresIn", 3600),
        }
    except ClientError as e:
        raise _map_error(e)


def get_user(access_token: str) -> dict:
    """
    Get user attributes from a valid access token.

    Returns:
        {"username": str, "email": str, "name": str, "sub": str, ...}
    """
    _require_config()
    client = _get_client()
    try:
        resp = client.get_user(AccessToken=access_token)
        attrs = {a["Name"]: a["Value"] for a in resp.get("UserAttributes", [])}
        return {
            "username": resp.get("Username", attrs.get("email", "")),
            "email": attrs.get("email", ""),
            "name": attrs.get("name", ""),
            "sub": attrs.get("sub", ""),
            **{k: v for k, v in attrs.items() if k not in ("email", "name", "sub")},
        }
    except ClientError as e:
        raise _map_error(e)


# ── Groups (role-based access control — see core.security.require_admin) ────
# Cognito Groups (unlike custom attributes) can be added to an EXISTING user
# pool at any time — no schema-immutability issue — and group membership is
# embedded directly in the JWT as the `cognito:groups` claim once a token is
# (re-)issued. This is the canonical, AWS-native RBAC mechanism; the
# DynamoDB-backed db.dynamo.is_admin/set_admin remains as a fallback (see
# core.security.require_admin) for local/dev mode and for immediate effect
# without waiting on a token refresh.
ADMIN_GROUP_NAME = os.getenv("COGNITO_ADMIN_GROUP", "Admins")


def add_user_to_group(username: str, group_name: str = ADMIN_GROUP_NAME) -> None:
    """`username` is the Cognito Username (usually the email for this pool's
    signup flow) — NOT the `sub`. AdminAddUserToGroup requires Username,
    not sub."""
    _require_config()
    client = _get_client()
    try:
        client.admin_add_user_to_group(UserPoolId=POOL_ID, Username=username, GroupName=group_name)
        logger.info(f"[cognito] added {username} to group {group_name}")
    except ClientError as e:
        raise _map_error(e)


REGISTERED_GROUP_NAME = os.getenv("COGNITO_REGISTERED_GROUP", "RegisteredUsers")   # account owners (the people who sign up and pay)
TEAM_GROUP_NAME = os.getenv("COGNITO_TEAM_GROUP", "TeamMembers")                   # employees added by an account owner


def join_group_best_effort(username: str, group_name: str) -> None:
    """Put a user in a Cognito group, creating the group first if the pool does not have it yet. Never raises: the
    groups are for organising users in Cognito, and what a person can do in the app never depends on them."""
    try:
        _require_config()
        client = _get_client()
        try:
            client.admin_add_user_to_group(UserPoolId=POOL_ID, Username=username, GroupName=group_name)
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") != "ResourceNotFoundException":
                raise
            try:
                client.create_group(UserPoolId=POOL_ID, GroupName=group_name, Description=f"{group_name} (created by the app)")
            except ClientError as ce:
                if ce.response.get("Error", {}).get("Code") != "GroupExistsException":
                    raise
            client.admin_add_user_to_group(UserPoolId=POOL_ID, Username=username, GroupName=group_name)
        logger.info(f"[cognito] {username} is in group {group_name}")
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[cognito] could not add {username} to group {group_name} (non-fatal): {e}")


def remove_user_from_group(username: str, group_name: str = ADMIN_GROUP_NAME) -> None:
    _require_config()
    client = _get_client()
    try:
        client.admin_remove_user_from_group(UserPoolId=POOL_ID, Username=username, GroupName=group_name)
        logger.info(f"[cognito] removed {username} from group {group_name}")
    except ClientError as e:
        raise _map_error(e)


def create_team_member(email: str, name: str, parent_id: str, company_name: str, domain: str, country: str) -> str:
    """
    Create the Cognito login of a team member, linked to the owner by custom:parent_id, and return their `sub`.
    No Cognito email is sent: the member gets our own invitation, then sets their password with "Forgot password".
    The account starts with a random password nobody sees; email_verified is set so the reset code can be delivered.
    The company, domain and country are copied from the owner so the member never sees the complete-your-profile step.
    """
    import secrets
    import string
    _require_config()
    client = _get_client()
    attrs = [
        {"Name": "email", "Value": email}, {"Name": "email_verified", "Value": "true"}, {"Name": "name", "Value": name},
        {"Name": "custom:company_name", "Value": company_name or "-"}, {"Name": "custom:domain", "Value": domain or "-"},
        {"Name": "custom:country", "Value": country or "--"},
    ]
    try:
        try:
            resp = client.admin_create_user(UserPoolId=POOL_ID, Username=email, UserAttributes=attrs + [{"Name": "custom:parent_id", "Value": parent_id}],
                                            MessageAction="SUPPRESS")
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") != "InvalidParameterException":
                raise
            # The pool does not have the parent_id attribute yet (see infra/add_parent_id_attribute.py): the link is still
            # kept in DynamoDB, which is what decides access, so the invitation goes ahead.
            logger.warning("[cognito] custom:parent_id is not in this user pool yet; creating the member without it")
            resp = client.admin_create_user(UserPoolId=POOL_ID, Username=email, UserAttributes=attrs, MessageAction="SUPPRESS")
        alphabet = string.ascii_letters + string.digits + "!@#$%^&*"
        password = "Aa1!" + "".join(secrets.choice(alphabet) for _ in range(24))
        client.admin_set_user_password(UserPoolId=POOL_ID, Username=email, Password=password, Permanent=True)
        sub = next((a["Value"] for a in resp["User"]["Attributes"] if a["Name"] == "sub"), "")
        join_group_best_effort(email, TEAM_GROUP_NAME)
        logger.info(f"[cognito] team member created — sub={sub} parent={parent_id}")
        return sub
    except ClientError as e:
        raise _map_error(e)


def delete_user_by_sub(sub: str) -> bool:
    """Permanently deletes the Cognito account whose `sub` is given. Returns False when there is no such account
    (already deleted), True when one was deleted."""
    _require_config()
    client = _get_client()
    try:
        users = client.list_users(UserPoolId=POOL_ID, Filter=f'sub = "{sub}"', Limit=1).get("Users", [])
        if not users:
            return False
        client.admin_delete_user(UserPoolId=POOL_ID, Username=users[0]["Username"])
        logger.warning(f"[cognito] deleted account {users[0]['Username']} (sub={sub})")
        return True
    except ClientError as e:
        if e.response.get("Error", {}).get("Code") == "UserNotFoundException":
            return False
        raise _map_error(e)


def list_users_in_group(group_name: str = ADMIN_GROUP_NAME) -> list[dict]:
    """Returns Cognito's raw user records for everyone in the group —
    mainly useful for reconciling the DynamoDB registry against the
    canonical Cognito group membership if they ever drift."""
    _require_config()
    client = _get_client()
    try:
        resp = client.list_users_in_group(UserPoolId=POOL_ID, GroupName=group_name)
        return resp.get("Users", [])
    except ClientError as e:
        raise _map_error(e)


_country_cache: dict[str, str] = {}


def get_user_country_admin(username: str, sub: str = "") -> str:
    """A customer's registered country (custom:country), read with admin rights — for the admin's customer view.
    Tries the Cognito Username (the email in this pool) first, then the sub. Returns "" if it can't be read."""
    key = username or sub
    if not key:
        return ""
    if key in _country_cache:
        return _country_cache[key]
    try:
        _require_config()
        client = _get_client()
    except Exception:  # noqa: BLE001
        return ""
    for who in [w for w in (username, sub) if w]:
        try:
            resp = client.admin_get_user(UserPoolId=POOL_ID, Username=who)
            attrs = {a["Name"]: a["Value"] for a in resp.get("UserAttributes", [])}
            country = attrs.get("custom:country", "") or ""
            _country_cache[key] = country
            return country
        except Exception as e:  # noqa: BLE001
            logger.warning(f"[cognito] admin_get_user({who!r}) failed: {e}")
    return ""


def get_user_attributes_admin(username: str) -> dict:
    """The attributes (sub, email, name, custom:*) of a user, looked up by Cognito username (the email). {} if not readable."""
    try:
        _require_config()
        resp = _get_client().admin_get_user(UserPoolId=POOL_ID, Username=username)
        return {a["Name"]: a["Value"] for a in resp.get("UserAttributes", [])}
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[cognito] admin_get_user({username!r}) failed: {e}")
        return {}


def update_user_profile(access_token: str, company_name: str, domain: str, country: str) -> dict:
    """
    Sets custom:company_name / custom:domain for the CURRENTLY authenticated
    user (via their own access token — no admin credentials needed). Used
    for the one-time profile-completion flow: existing users who signed up
    before these attributes existed are prompted once to fill them in
    (frontend gates on ProfileResponse.has_profile being False).

    Note: this only sets the Cognito attributes. The actual one-to-one
    domain enforcement happens in db.dynamo.check_and_lock_domain, called
    separately by the router right after this succeeds, so both stay
    in sync.
    """
    _require_config()
    client = _get_client()
    try:
        client.update_user_attributes(
            AccessToken=access_token,
            UserAttributes=[
                {"Name": "custom:company_name", "Value": company_name},
                {"Name": "custom:domain", "Value": domain},
                {"Name": "custom:country", "Value": country},
            ],
        )
        logger.info(f"[cognito] update_user_profile OK — domain={domain} country={country}")
        return {"company_name": company_name, "domain": domain, "country": country}
    except ClientError as e:
        raise _map_error(e)


def get_user_country_from_token(access_token: str) -> str | None:
    """Read the registered country using the user's token-scoped Cognito access."""
    return get_user(access_token).get("custom:country") or None


def forgot_password(email: str) -> dict:
    """
    Initiate the forgot-password flow — sends a reset code to email.

    Returns:
        {"delivery": str, "message": str}
    """
    _require_config()
    client = _get_client()
    # The app client hides unknown users (Cognito "prevent user existence errors"), so forgot_password reports a code
    # as sent for any email. Sign-up already tells people an email is taken, so saying so here gives nothing away.
    try:
        status = client.admin_get_user(UserPoolId=POOL_ID, Username=email).get("UserStatus")
    except ClientError as e:
        if e.response.get("Error", {}).get("Code") == "UserNotFoundException":
            raise CognitoError("UserNotFoundException", "No account found with this email.")
        # Can't tell (for example a missing permission): carry on as before rather than block a real customer.
        logger.warning(f"[cognito] forgot_password could not look up {email}: {e}")
        status = None
    if status == "UNCONFIRMED":
        raise CognitoError("UserNotConfirmedException", "This email is not verified yet.")
    try:
        resp = client.forgot_password(
            ClientId=CLIENT_ID,
            Username=email,
            SecretHash=_secret_hash(email) or "",
        )
        destination = resp.get("CodeDeliveryDetails", {}).get("Destination", email)
        logger.info(f"[cognito] forgot_password OK — {email}")
        return {
            "delivery": destination,
            "message": f"Password reset code sent to {destination}",
        }
    except ClientError as e:
        raise _map_error(e)


def confirm_forgot_password(email: str, code: str, new_password: str) -> dict:
    """
    Complete the forgot-password flow with the reset code and new password.

    Returns:
        {"message": str}
    """
    _require_config()
    client = _get_client()
    try:
        client.confirm_forgot_password(
            ClientId=CLIENT_ID,
            Username=email,
            ConfirmationCode=code,
            Password=new_password,
            SecretHash=_secret_hash(email) or "",
        )
        logger.info(f"[cognito] confirm_forgot_password OK — {email}")
        return {"message": "Password reset successfully. You can now sign in."}
    except ClientError as e:
        raise _map_error(e)