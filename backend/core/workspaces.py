"""
core/workspaces.py — domain workspaces (Agency multi-domain)
============================================================

One account can manage several domains. Each domain is a *workspace* and owns its own DynamoDB partition, so SEO,
AEO, social calendars, posters, insights and connected accounts never mix between domains.

  workspace 1  -> the owner's own partition (partition id == owner user id), so existing data needs no migration
  workspace n  -> "<owner user id>::ws<n>" for n = 2..MAX_WORKSPACES

Everything about money and identity stays at the OWNER level: payments, the plan, the paywall, plan limits, emails
and the admin user list all resolve a partition id back to the owner with owner_of(). This module has no imports so
any layer (db, core, services) can use it.
"""
from __future__ import annotations

from typing import Optional

SEP = "::ws"
MAX_WORKSPACES = 4
AGENCY_PLAN = "agency"
# Slots per plan. Only Agency manages several domains; every other plan has its single (first) domain.
SLOTS_BY_PLAN = {AGENCY_PLAN: MAX_WORKSPACES}


def owner_of(user_id: str) -> str:
    """The account that owns a data partition: the id itself for the first domain, the part before '::ws' otherwise."""
    return (user_id or "").split(SEP, 1)[0]


def partition_id(owner_id: str, number: int) -> str:
    """The partition id of workspace `number` (1-based) of an owner."""
    return owner_id if number == 1 else f"{owner_id}{SEP}{number}"


def number_of(partition: str) -> int:
    """1 for the owner's own partition, n for '<owner>::wsN'; 0 when the id is malformed."""
    if SEP not in (partition or ""):
        return 1
    tail = partition.split(SEP, 1)[1]
    return int(tail) if tail.isdigit() and 2 <= int(tail) <= MAX_WORKSPACES else 0


def is_workspace_of(partition: str, owner_id: str) -> bool:
    return bool(owner_id) and owner_of(partition) == owner_id and number_of(partition) >= 1


def slot_limit(plan_id: Optional[str]) -> int:
    return SLOTS_BY_PLAN.get(plan_id or "", 1)
