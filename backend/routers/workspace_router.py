"""
routers/workspace_router.py — domain workspaces (Agency multi-domain)
=====================================================================
  GET   /api/v1/workspaces              The account's domains and how many slots are used
  POST  /api/v1/workspaces              Add a domain to the next free slot
  PATCH /api/v1/workspaces/{id}         Rename, archive or restore a domain

These are account-level: they work on the OWNER (the signed-in person, or the customer an admin is viewing),
never on one domain's partition. Every other endpoint works on the domain named by the X-Workspace-ID header.
A domain keeps its slot while archived (its data is kept), so archiving never frees a slot.
"""
from __future__ import annotations

import logging
import re
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from core.plan_limits import plan_id_of
from core.security import get_owner_id
from core.workspaces import MAX_WORKSPACES, number_of, slot_limit
from db.dynamo import claim_domain, create_workspace, list_workspaces, normalize_domain, update_workspace

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/workspaces", tags=["Workspaces"])

_DOMAIN_RE = re.compile(r"^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")


_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]{2,}$")


class CreateWorkspace(BaseModel):
    domain: str = Field(..., min_length=3, max_length=300)
    name: str = Field(..., min_length=1, max_length=120, description="Company or business name")
    country: str = Field(..., min_length=2, max_length=100, description="Country code, e.g. SG")
    email: str = Field(..., max_length=254, description="Contact email for this domain")


class PatchWorkspace(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=120)
    status: Optional[str] = Field(None, pattern="^(active|archived)$")
    country: Optional[str] = Field(None, min_length=2, max_length=100)


def _stats(partition: str) -> dict:
    """What a domain card shows: this month's content prompts used, this week's posters made, and whether it has been set up
    (has at least one analysis). A figure that cannot be read is left out, never guessed."""
    from core.plan_limits import content_allowance
    from db.dynamo import list_aeo_content, list_analyses
    from services import poster_weeks
    out: dict = {"setup_done": False}
    try:
        out["setup_done"] = bool(list_analyses(partition, limit=1).get("items"))
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[workspaces] setup state of {partition} unreadable: {e}")
    try:
        made = [(c.get("data") or {}) for c in list_aeo_content(partition) if c.get("kind") == "prompt_content"]
        a = content_allowance(partition, [d.get("created_at", "") for d in made if not d.get("by_team")])
        out.update(prompts_used=a["used"], prompts_limit=a["limit"])
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[workspaces] prompt usage of {partition} unreadable: {e}")
    try:
        p = poster_weeks.status(partition)
        out.update(posters_made=p["posters_made"], posters_limit=p["poster_limit"])
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[workspaces] poster usage of {partition} unreadable: {e}")
    return out


def _listing(owner: str) -> dict:
    items = [{**w, "stats": _stats(w["id"])} for w in list_workspaces(owner)]
    limit = slot_limit(plan_id_of(owner))
    return {"workspaces": items, "slots_total": limit, "slots_used": len(items), "max_slots": MAX_WORKSPACES, "plan": plan_id_of(owner) or "",
            "multi_domain": limit > 1 or len(items) > 1}


@router.get("", summary="The account's domains and slots")
def list_(owner: str = Depends(get_owner_id)):
    return _listing(owner)


@router.post("", status_code=201, summary="Add a domain to the next free slot")
def add(req: CreateWorkspace, owner: str = Depends(get_owner_id)):
    domain = normalize_domain(req.domain)
    if not _DOMAIN_RE.match(domain):
        raise HTTPException(status_code=422, detail="Enter a valid domain, for example example.com.")
    email = req.email.strip().lower()
    if not _EMAIL_RE.match(email):
        raise HTTPException(status_code=422, detail="Enter a valid email address.")
    items = list_workspaces(owner)
    limit = slot_limit(plan_id_of(owner))
    if len(items) >= limit:
        raise HTTPException(status_code=403, detail=(
            f"Your plan includes {limit} domain{'s' if limit != 1 else ''} and all are in use."
            if limit > 1 else "Your plan includes one domain. Upgrade to the Agency plan to manage up to 4 domains."))
    if any(w["domain"] == domain for w in items):
        raise HTTPException(status_code=409, detail="That domain is already in your account.")
    taken = {w["number"] for w in items}
    number = next(n for n in range(1, MAX_WORKSPACES + 1) if n not in taken)
    if not claim_domain(domain, owner):
        raise HTTPException(status_code=409, detail="That domain is already linked to another account.")
    try:
        created = create_workspace(owner, number, domain, req.name.strip(), req.country.strip(), email)
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))
    logger.info(f"[workspaces] owner={owner} added {domain} as workspace {number}")
    return {"workspace": created, **_listing(owner)}


@router.patch("/{workspace_id:path}", summary="Rename, archive or restore a domain")
def change(workspace_id: str, req: PatchWorkspace, owner: str = Depends(get_owner_id)):
    from core.workspaces import is_workspace_of
    if not is_workspace_of(workspace_id, owner) or number_of(workspace_id) < 1:
        raise HTTPException(status_code=404, detail="Domain not found.")
    if req.name is None and req.status is None and req.country is None:
        raise HTTPException(status_code=422, detail="Nothing to change.")
    updated = update_workspace(owner, number_of(workspace_id), name=req.name.strip() if req.name else None, status=req.status,
                            country=req.country.strip() if req.country else None)
    if not updated:
        raise HTTPException(status_code=404, detail="Domain not found.")
    return {"workspace": updated, **_listing(owner)}
