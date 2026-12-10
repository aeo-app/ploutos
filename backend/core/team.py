"""
core/team.py — team members ("employees") of an account
=======================================================

The account owner (a registered customer) can invite people to work in their account. Each team member signs in with
their own email and password, and everything they do happens inside the OWNER's account: the owner's domains, data, plan
and limits. The owner's user id is the team member's *parent id*:

  Cognito       custom:parent_id = <owner id>            (so team members can be listed and sorted by owner there)
  DynamoDB      owner partition   SK = TEAM#<member id>   (the member's name, email, status)
                TEAM_INDEX        SK = <member id>        (member id -> parent id, one read when a member signs in)

A team member can do everything in the account except what only the owner may: billing and plan changes, the team list
itself, the company profile and deleting the account.
"""
from __future__ import annotations

import logging
import os
import time

logger = logging.getLogger(__name__)

MAX_TEAM_MEMBERS = int(os.getenv("MAX_TEAM_MEMBERS", "10"))
_TTL = 60                                      # seconds a member -> owner answer is reused (removal takes effect within this)
_cache: dict[str, tuple[str, float]] = {}


def parent_of(user_id: str) -> str:
    """The owner this signed-in person works for, or '' when they are an owner themselves (or the lookup is unavailable)."""
    if not user_id:
        return ""
    hit = _cache.get(user_id)
    now = time.monotonic()
    if hit and hit[1] > now:
        return hit[0]
    try:
        from db.dynamo import get_team_parent
        parent = get_team_parent(user_id) or ""
    except Exception as e:  # noqa: BLE001 - a lookup problem must not lock owners out; they simply act as themselves
        logger.warning(f"[team] could not look up the owner of {user_id}: {e}")
        return ""
    _cache[user_id] = (parent, now + _TTL)
    return parent


def forget(user_id: str) -> None:
    _cache.pop(user_id, None)
