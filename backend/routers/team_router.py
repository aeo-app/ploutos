"""
routers/team_router.py — team members (employees) of an account
===============================================================
  GET    /api/v1/team              The account's team (anyone in the account can see it)
  POST   /api/v1/team              Invite a team member by email (owner only)
  DELETE /api/v1/team/{member_id}  Remove a team member and their login (owner only)

A team member signs in with their own email and password and works inside the owner's account. The owner's user id is
stored as their parent id (DynamoDB and the Cognito attribute custom:parent_id). See core/team.py.
"""
from __future__ import annotations

import logging
import re

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from core.security import get_real_user_id, get_signed_in_person_id, require_account_owner
from core.team import MAX_TEAM_MEMBERS, forget
from db.dynamo import add_team_member, get_team_member, list_team_members, remove_team_member
from services import cognito_service
from services.cognito_service import CognitoError

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/team", tags=["Team"])

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]{2,}$")


def _owner_attributes(request: Request) -> dict:
    """The owner's name, email, company, domain and country. The app sends the (already verified) ID token, which carries
    them as claims; Cognito's GetUser needs an ACCESS token, so it is only a fallback when the claims are incomplete."""
    auth = request.headers.get("Authorization") or ""
    token = auth[7:].strip() if auth.lower().startswith("bearer ") else auth.strip()
    claims: dict = {}
    try:
        from core.security import _decode_token
        claims = _decode_token(token) or {}
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[team] could not read the owner's token claims: {e}")
    if not claims.get("custom:domain"):
        access = request.headers.get("X-Access-Token") or ""
        if access:
            try:
                return cognito_service.get_user(access)
            except Exception as e:  # noqa: BLE001
                logger.warning(f"[team] Cognito GetUser fallback failed: {e}")
    return claims


class InviteRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    email: str = Field(..., max_length=254)


def _listing(account: str, person: str) -> dict:
    return {"members": list_team_members(account), "limit": MAX_TEAM_MEMBERS, "is_owner": person == account}


@router.get("", summary="The account's team")
def team(account: str = Depends(get_real_user_id), person: str = Depends(get_signed_in_person_id)):
    return _listing(account, person)


@router.post("", status_code=201, summary="Invite a team member")
def invite(req: InviteRequest, request: Request, owner: str = Depends(require_account_owner)):
    email = req.email.strip().lower()
    name = req.name.strip()
    if not _EMAIL_RE.match(email):
        raise HTTPException(status_code=422, detail="Enter a valid email address.")
    members = list_team_members(owner)
    if len(members) >= MAX_TEAM_MEMBERS:
        raise HTTPException(status_code=403, detail=f"You can add up to {MAX_TEAM_MEMBERS} team members.")
    if any(m["email"].lower() == email for m in members):
        raise HTTPException(status_code=409, detail="That person is already on your team.")

    me = _owner_attributes(request)
    inviter = me.get("name") or me.get("email") or "Your colleague"
    company = me.get("custom:company_name") or ""
    domain = me.get("custom:domain") or ""
    country = me.get("custom:country") or ""
    try:
        sub = cognito_service.create_team_member(email, name, owner, company, domain, country)
    except CognitoError as e:
        if e.code == "UsernameExistsException":
            raise HTTPException(status_code=409, detail="That email already has an account. Ask them to use a different email, or remove their account first.")
        raise HTTPException(status_code=400, detail=e.message)
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    if not sub:
        raise HTTPException(status_code=502, detail="The login could not be created. Please try again.")

    member = add_team_member(owner, sub, email, name)
    forget(sub)
    from services.email_service import notify_team_invite
    notify_team_invite(email=email, name=name, inviter=inviter, company_name=company or domain or "AEO-APP")
    logger.info(f"[team] owner={owner} invited {email} as {sub}")
    return {"member": member, **_listing(owner, owner)}


@router.delete("/{member_id}", summary="Remove a team member")
def remove(member_id: str, owner: str = Depends(require_account_owner)):
    if not get_team_member(owner, member_id):
        raise HTTPException(status_code=404, detail="Team member not found.")
    try:
        cognito_service.delete_user_by_sub(member_id)
    except (CognitoError, RuntimeError) as e:
        raise HTTPException(status_code=502, detail=f"Could not remove their login: {getattr(e, 'message', e)}")
    remove_team_member(owner, member_id)
    forget(member_id)
    return _listing(owner, owner)
