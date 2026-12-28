"""
core/security.py — JWT verification + FastAPI dependency
=========================================================

Cognito issues JWTs signed with RS256. We verify the token by:
  1. Fetching the JWKS from Cognito's public endpoint (cached in memory)
  2. Decoding the JWT header to find the key ID (kid)
  3. Verifying the signature and claims (exp, iss, token_use)
  4. Returning the decoded payload

Dependencies:
  pip install python-jose[cryptography]  (or PyJWT with cryptography)

We use PyJWT here because it ships with boto3-compatible environments.
"""
from __future__ import annotations

import json
import logging
import os
import urllib.request
from functools import lru_cache
from typing import Optional

from fastapi import Depends, Header, HTTPException, Query, status

logger = logging.getLogger(__name__)

AWS_REGION   = os.getenv("AWS_REGION", "ap-southeast-1")
POOL_ID      = os.getenv("COGNITO_USER_POOL_ID", "")
CLIENT_ID    = os.getenv("COGNITO_CLIENT_ID", "")
SKIP_AUTH    = os.getenv("SKIP_JWT_VERIFICATION", "false").lower() == "true"
JWT_CLOCK_SKEW_SECONDS = int(os.getenv("JWT_CLOCK_SKEW_SECONDS", "120"))

JWKS_URL = (
    f"https://cognito-idp.{AWS_REGION}.amazonaws.com/{POOL_ID}/.well-known/jwks.json"
)
ISSUER = f"https://cognito-idp.{AWS_REGION}.amazonaws.com/{POOL_ID}"


@lru_cache(maxsize=1)
def _get_jwks() -> dict:
    """Fetch and cache Cognito JWKS (public keys). Cached for process lifetime."""
    try:
        with urllib.request.urlopen(JWKS_URL, timeout=5) as resp:
            jwks = json.loads(resp.read())
            logger.info(f"[security] JWKS fetched — {len(jwks.get('keys', []))} keys")
            return jwks
    except Exception as e:
        logger.error(f"[security] Failed to fetch JWKS from {JWKS_URL}: {e}")
        raise


def _decode_token(token: str) -> dict:
    """
    Verify a Cognito JWT and return its decoded payload.
    Raises HTTPException(401) on any verification failure.
    """
    try:
        import jwt as pyjwt                    # PyJWT
        from jwt.algorithms import RSAAlgorithm

        # Decode header without verification to get kid
        header  = pyjwt.get_unverified_header(token)
        kid     = header.get("kid")

        # Find matching key in JWKS
        jwks   = _get_jwks()
        keys   = {k["kid"]: k for k in jwks.get("keys", [])}
        if kid not in keys:
            # Key not found — refresh JWKS cache and retry once
            _get_jwks.cache_clear()
            jwks = _get_jwks()
            keys = {k["kid"]: k for k in jwks.get("keys", [])}

        if kid not in keys:
            raise ValueError(f"Public key {kid!r} not found in JWKS")

        public_key = RSAAlgorithm.from_jwk(keys[kid])

        payload = pyjwt.decode(
            token,
            public_key,
            algorithms=["RS256"],
            options={"verify_exp": True},
            audience=CLIENT_ID,
            issuer=ISSUER,
            leeway=JWT_CLOCK_SKEW_SECONDS,
        )
        return payload

    except ImportError:
        # PyJWT not installed — fall through to stub decoder
        logger.warning("[security] PyJWT not installed — skipping JWT verification (dev mode)")
        return _stub_decode(token)
    except Exception as e:
        logger.warning(f"[security] JWT verification failed: {e}")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid or expired token: {e}",
            headers={"WWW-Authenticate": "Bearer"},
        )


def _stub_decode(token: str) -> dict:
    """
    Minimal base64 decode — NO signature verification.
    Only used when PyJWT is not installed or SKIP_JWT_VERIFICATION=true.
    NEVER use in production.
    """
    import base64
    parts = token.split(".")
    if len(parts) != 3:
        raise HTTPException(status_code=401, detail="Malformed JWT")
    padded = parts[1] + "=" * (4 - len(parts[1]) % 4)
    try:
        return json.loads(base64.urlsafe_b64decode(padded))
    except Exception:
        raise HTTPException(status_code=401, detail="Cannot decode JWT payload")


def get_signed_in_person_id(
    authorization: Optional[str] = Header(None, alias="Authorization"),
    x_user_id:     Optional[str] = Header(None, alias="X-User-ID"),
) -> str:
    """
    The Cognito `sub` of the person who signed in, exactly as in their token. For a team member this is the member's own
    id; most code wants get_real_user_id (the ACCOUNT they work in) instead.

    FastAPI dependency — extracts user_id from:
      1. Bearer token in Authorization header (Cognito access token, verified)
      2. X-User-ID header (fallback for dev / service-to-service)

    Returns the Cognito `sub` (stable UUID per user) as the user_id.
    This is what gets stored as the DynamoDB partition key.
    """
    # ── Bearer token path ──────────────────────────────────────────────────────
    if authorization and authorization.startswith("Bearer "):
        token = authorization.removeprefix("Bearer ").strip()
        if not token:
            raise HTTPException(status_code=401, detail="Empty Bearer token")

        if SKIP_AUTH:
            payload = _stub_decode(token)
        else:
            payload = _decode_token(token)

        # Use `sub` as the stable user identifier
        sub = payload.get("sub") or payload.get("username")
        if not sub:
            raise HTTPException(status_code=401, detail="Token missing 'sub' claim")
        return sub

    # ── Dev fallback: X-User-ID header ────────────────────────────────────────
    if x_user_id:
        if not SKIP_AUTH:
            logger.warning(
                "[security] X-User-ID header used without Bearer token. "
                "Set SKIP_JWT_VERIFICATION=true for local dev."
            )
        return x_user_id

    raise HTTPException(
        status_code=401,
        detail=(
            "Authentication required. "
            "Provide 'Authorization: Bearer <access_token>' header "
            "or 'X-User-ID' header (dev mode only)."
        ),
        headers={"WWW-Authenticate": "Bearer"},
    )

def get_real_user_id(person: str = Depends(get_signed_in_person_id)) -> str:
    """
    The ACCOUNT the signed-in person works in — never the customer an admin is viewing.
    Use this for anything an admin must NOT do on a customer's behalf
    (connecting accounts, publishing, payments) and for the admin check itself.

    A customer is their own account. A team member (an employee the owner invited) works inside the owner's account, so
    this is the owner's id: the owner's domains, data, plan and paywall all apply to them without any other change.
    """
    from core.team import parent_of
    return parent_of(person) or person


def require_account_owner(person: str = Depends(get_signed_in_person_id), account: str = Depends(get_real_user_id)) -> str:
    """For what only the account owner may do (billing, the team, the company profile). Team members get 403."""
    if person != account:
        raise HTTPException(status_code=403, detail="Only the account owner can do this.")
    return person


def get_owner_id(
    real: str = Depends(get_real_user_id),
    authorization: Optional[str] = Header(None, alias="Authorization"),
    x_act_as_user: Optional[str] = Header(None, alias="X-Act-As-User"),
    act_as: Optional[str] = Query(None, alias="act_as"),
) -> str:
    """
    The ACCOUNT a request belongs to. Normally the signed-in user. When a verified admin sends X-Act-As-User, it is
    that customer, so the admin sees and edits exactly what the customer would. Non-admins sending the header are
    rejected (never silently ignored) so it can't be used to probe other accounts.
    Billing, plan and the list of domains are owner-level; data endpoints use get_current_user_id (the domain).
    """
    # The header is the normal way; the query parameter does the same for setups where a gateway or proxy drops
    # custom headers. Either way the caller must be a verified admin.
    target = (x_act_as_user or act_as or "").strip()
    if not target or target == real:
        return real
    if "Admins" not in _groups_from_authorization(authorization):
        from db.dynamo import is_admin as _is_admin
        if not _is_admin(real):
            raise HTTPException(status_code=403, detail="Admin access required.")
    return target


def resolve_workspace(owner_id: str, workspace_id: Optional[str]) -> str:
    """
    The data partition a request works on. No header (or the owner's own id) is the first domain, which is the owner's
    own partition, so existing accounts and clients that never send the header behave exactly as before.
    Any other id must be '<owner>::wsN' of THIS owner and be an active workspace; otherwise it is refused, so one
    account can never read another's domain data by guessing an id.
    """
    from core.workspaces import is_workspace_of, number_of
    ws = (workspace_id or "").strip()
    if not ws or ws == owner_id:
        return owner_id
    if not is_workspace_of(ws, owner_id) or number_of(ws) < 2:
        raise HTTPException(status_code=403, detail="That domain does not belong to this account.")
    from db.dynamo import get_workspace
    rec = get_workspace(owner_id, number_of(ws))
    if not rec:
        raise HTTPException(status_code=404, detail="Domain not found.")
    if rec.get("status") == "archived":
        raise HTTPException(status_code=403, detail="This domain is archived. Restore it to use it again.")
    return ws


def get_current_user_id(
    owner: str = Depends(get_owner_id),
    x_workspace_id: Optional[str] = Header(None, alias="X-Workspace-ID"),
) -> str:
    """The data partition (domain workspace) a request works on — the owner's own id unless X-Workspace-ID names another."""
    return resolve_workspace(owner, x_workspace_id)


def get_real_workspace_id(
    real: str = Depends(get_real_user_id),
    x_workspace_id: Optional[str] = Header(None, alias="X-Workspace-ID"),
) -> str:
    """Like get_current_user_id but never 'acts as' a customer: the signed-in person's own domain workspace."""
    return resolve_workspace(real, x_workspace_id)


# ── Payment gate ─────────────────────────────────────────────────────────────
# Every endpoint in this app except auth (login/signup/forgot-password) sits
# behind this dependency instead of get_current_user_id directly. It composes
# on top of get_current_user_id (so it returns the exact same `user_id: str`
# — swapping one Depends() for the other requires no other code changes in
# the endpoints that use it) and additionally requires active paid access.
SKIP_PAYMENT_VERIFICATION = os.getenv("SKIP_PAYMENT_VERIFICATION", "false").lower() == "true"


def require_paid_access(user_id: str = Depends(get_current_user_id)) -> str:
    if SKIP_PAYMENT_VERIFICATION:
        return user_id

    # Imported here (not at module top) to avoid a circular import — db.dynamo
    # doesn't import from core.security, but keeping this lazy is cheap
    # insurance either way and matches how other lazy imports are used
    # elsewhere in this codebase.
    from db import is_user_paid

    if not is_user_paid(user_id):
        raise HTTPException(
            status_code=402,  # Payment Required
            detail="Payment required to access this feature.",
        )
    return user_id


# ── Admin gate ───────────────────────────────────────────────────────────────
# Two mechanisms, checked in order:
#   1. Cognito Groups — the "Admins" group (see services/cognito_service.py's
#      add_user_to_group/remove_user_from_group). This is the canonical,
#      AWS-native RBAC mechanism: membership is embedded directly in the JWT
#      as the `cognito:groups` claim, so checking it costs nothing extra
#      (no DB read). Unlike custom attributes (see infra/cognito.tf), Groups
#      can be added to an EXISTING user pool at any time — no schema-
#      immutability issue — so this was a real, viable choice, not blocked
#      the way custom attributes were.
#      CAVEAT: a user only picks up new group membership once their token is
#      re-issued (next login, or next refresh) — it does NOT take effect on
#      their currently-live token. That's exactly why (2) still exists.
#   2. DynamoDB fallback — db.dynamo.is_admin/set_admin, bootstrapped via
#      ADMIN_EMAILS at signup/login (see routers/auth_router.py). Kept
#      because it takes effect IMMEDIATELY (no token refresh needed) and
#      because SKIP_JWT_VERIFICATION dev/test mode has no real Cognito
#      groups claim to check at all.
def _groups_from_authorization(authorization: Optional[str]) -> list[str]:
    if not authorization or not authorization.startswith("Bearer "):
        return []
    token = authorization.removeprefix("Bearer ").strip()
    if not token:
        return []
    try:
        payload = _stub_decode(token) if SKIP_AUTH else _decode_token(token)
    except HTTPException:
        return []
    return payload.get("cognito:groups") or []


def email_from_authorization(authorization: Optional[str]) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        return ""
    token = authorization.removeprefix("Bearer ").strip()
    try:
        payload = _stub_decode(token) if SKIP_AUTH else _decode_token(token)
    except HTTPException:
        return ""
    return str(payload.get("email") or "")


def require_admin(
    user_id: str = Depends(get_signed_in_person_id),         # the person, never the owner a team member works for
    authorization: Optional[str] = Header(None, alias="Authorization"),
) -> str:
    if "Admins" in _groups_from_authorization(authorization):
        return user_id

    from db.dynamo import is_admin as _is_admin
    if not _is_admin(user_id):
        raise HTTPException(status_code=403, detail="Admin access required.")
    return user_id
