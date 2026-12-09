"""
core/plan_limits.py - what each subscription plan includes each week
=====================================================================
Posters and reels are created one week at a time, and the numbers depend on the plan:

    Starter  3 posters a week (reels come with Growth and Scale)
    Growth   5 posters + 2 reels a week
    Scale    7 posters + 2 reels a week

A free account sees its calendar and the content suggestion for each post, but creates no posters or reels; a Starter Pass adds
1 poster and 1 reel (core/starter_pass.py). A paid account whose plan is not recorded counts as Starter.

Content Strategy content (one per prompt) and blogs are limited by how many prompts they cover:

                  Content              Blogs
    Free          1 prompt, once       paid plans only
    Starter Pass  5 prompts, once      1 blog (the pass)
    Starter       5 prompts a month    5 prompts a month
    Growth        15 prompts a month   15 prompts a month
    Scale         15 prompts a month   15 prompts a month

A prompt counts once a month however many of its blogs are written. Blogs written before these limits existed, and
work our team does for a customer, are not counted.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

logger = logging.getLogger(__name__)

PLAN_WEEKLY: dict[str, tuple[int, int]] = {"starter": (3, 0), "growth": (5, 2), "scale": (7, 2), "agency": (5, 2)}   # agency: per brand
FREE_WEEKLY = (0, 0)

MONTHLY_PROMPTS: dict[str, int] = {"starter": 5, "growth": 15, "scale": 15, "agency": 15}
FREE_CONTENT = 1
PASS_CONTENT = 5


def plan_id_of(user_id: str) -> str | None:
    """'starter' | 'growth' | 'scale' for a paid customer, None for a free one."""
    from db.payments_dynamo import get_user_entitlement, is_user_paid
    from db.dynamo import is_admin
    try:
        if is_admin(user_id):
            return "scale"
        if not is_user_paid(user_id):
            return None
        # some accounts were saved with the display name ("Growth plan") instead of the id
        plan = str(get_user_entitlement(user_id).get("plan") or "").lower().removesuffix(" plan").strip()
        return plan if plan in PLAN_WEEKLY else "starter"
    except Exception as e:  # noqa: BLE001 - never block content over a lookup; fall back to the smallest paid plan
        logger.warning(f"[plan] could not read the plan of {user_id}: {e}")
        return "starter"


def weekly_limits(user_id: str) -> tuple[int, int]:
    """(posters per week, reels per week) for this customer."""
    pid = plan_id_of(user_id)
    return PLAN_WEEKLY[pid] if pid else FREE_WEEKLY


def _ts(value: str) -> datetime | None:
    try:
        d = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None


def _month(now: datetime) -> tuple[datetime, str]:
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return start, (start + timedelta(days=32)).replace(day=1).date().isoformat()


def content_allowance(user_id: str, made_at: list[str], now: datetime | None = None) -> dict:
    """How many more prompts this account can get Content Strategy content for.
    `made_at` holds the creation times of the content the customer generated (our team's work is not counted)."""
    from core import starter_pass

    now = now or datetime.now(timezone.utc)
    pid = plan_id_of(user_id)
    if pid:
        start, resets_on = _month(now)
        used = sum(1 for t in made_at if (d := _ts(t)) and d >= start)
        limit, period = MONTHLY_PROMPTS[pid], "month"
        plan = pid
    else:
        plan, limit = ("starter_pass", PASS_CONTENT) if starter_pass.active_pass(user_id) else ("free", FREE_CONTENT)
        used, period, resets_on = len(made_at), "total", ""
    left = max(0, limit - used)
    return {"plan": plan, "limit": limit, "used": used, "left": left, "period": period,
            "resets_on": resets_on, "can_generate": left > 0}


def blog_allowance(user_id: str, blogs: list[tuple[str, str]], now: datetime | None = None) -> dict | None:
    """How many prompts a subscriber can still get blogs for this month; None without a subscription (free and the
    Starter Pass are handled by the paywall). `blogs` holds (prompt, created_at) for the blogs the customer wrote."""
    pid = plan_id_of(user_id)
    if not pid:
        return None
    start, resets_on = _month(now or datetime.now(timezone.utc))
    prompts = sorted({str(p).strip().lower() for p, t in blogs if str(p).strip() and (d := _ts(t)) and d >= start})
    limit = MONTHLY_PROMPTS[pid]
    return {"plan": pid, "limit": limit, "used": len(prompts), "left": max(0, limit - len(prompts)),
            "resets_on": resets_on, "prompts": prompts}
