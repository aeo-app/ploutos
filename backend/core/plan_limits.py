"""
core/plan_limits.py - what each subscription plan includes each week
=====================================================================
Posters and reels are created one week at a time, and the numbers depend on the plan:

    Starter  3 posters a week + 2 reels a month
    Growth   5 posters + 2 reels a week
    Scale    7 posters + 3 reels a week
    Agency   5 posters + 2 reels a week, per brand

A free account sees its calendar and the content suggestion for each post, but creates no posters or reels; a Starter Pass adds
1 poster and 1 reel (core/starter_pass.py). A paid account whose plan is not recorded counts as Starter.

Content Strategy content (one per prompt) is limited by how many prompts it covers (MONTHLY_PROMPTS). Blogs are counted one by one:

                  Content              Blogs
    Free          1 prompt, once       paid plans only
    Starter Pass  5 prompts, once      1 blog (the pass)
    Starter       5 prompts a month    2 a month
    Growth        15 prompts a month   2 a week
    Scale         15 prompts a month   4 a week
    Agency        15 prompts a month   2 a week, per brand

Blogs written before these limits existed, and work our team does for a customer, are not counted.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

logger = logging.getLogger(__name__)

# What each plan includes (agency: per brand). Keep in step with PLANS[...]["features"] in services/airwallex_service.py and the
# pricing page.
#   posters: social posts a week on Facebook, Instagram, LinkedIn & Google Business Profile
#   reels:   (period, count) for Instagram & YouTube reels: Starter 2 a month, the rest a week
#   blogs:   (period, count)
#   competitors: how many competitors the competitor analysis covers
PLAN_POSTERS: dict[str, int] = {"starter": 3, "growth": 5, "scale": 7, "agency": 5}
PLAN_REELS: dict[str, tuple[str, int]] = {"starter": ("month", 2), "growth": ("week", 2), "scale": ("week", 3), "agency": ("week", 2)}
PLAN_BLOGS: dict[str, tuple[str, int]] = {"starter": ("month", 2), "growth": ("week", 2), "scale": ("week", 4), "agency": ("week", 2)}
PLAN_COMPETITORS: dict[str, int] = {"starter": 2, "growth": 3, "scale": 5, "agency": 5}
PLAN_WEEKLY: dict[str, tuple[int, int]] = {k: (PLAN_POSTERS[k], PLAN_REELS[k][1] if PLAN_REELS[k][0] == "week" else 0) for k in PLAN_POSTERS}
FREE_WEEKLY = (0, 0)
FREE_COMPETITORS = 3     # a free account sees a preview only; nothing is trimmed for it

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


def plan_layout(user_id: str) -> int:
    """The calendar layout code of this customer's plan (see models.aeo_models): posters and reels per week."""
    from models.aeo_models import PLAN_LAYOUT
    pid = plan_id_of(user_id)
    return PLAN_LAYOUT[pid] if pid else 3


def reel_rule(user_id: str) -> tuple[str, int]:
    """('week' | 'month', reels) a paid plan includes; ('week', 0) for a free account (a Starter Pass adds its own)."""
    pid = plan_id_of(user_id)
    return PLAN_REELS[pid] if pid else ("week", 0)


def competitor_limit(user_id: str) -> int | None:
    """How many competitors the plan covers; None for a free account."""
    pid = plan_id_of(user_id)
    return PLAN_COMPETITORS[pid] if pid else None


def weekly_limits(user_id: str) -> tuple[int, int]:
    """(posters per week, reels per week) for this customer. A plan whose reels are monthly (Starter) shows 0 here:
    see reel_rule and services.poster_weeks for the monthly count."""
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


def _period(now: datetime, per: str) -> tuple[datetime, str]:
    """(start of the current period, ISO date the next one starts). A week runs Monday to Sunday (UTC)."""
    if per == "week":
        start = (now - timedelta(days=now.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
        return start, (start + timedelta(days=7)).date().isoformat()
    return _month(now)


def blog_allowance(user_id: str, blogs: list[tuple[str, str]], now: datetime | None = None) -> dict | None:
    """How many more blogs a subscriber can write in the current period (a week or a month, by plan); None without a
    subscription (free and the Starter Pass are handled by the paywall). `blogs` holds (prompt, created_at) for the blogs
    the customer wrote; blogs from before the limits and work our team does are not counted."""
    pid = plan_id_of(user_id)
    if not pid:
        return None
    per, limit = PLAN_BLOGS[pid]
    start, resets_on = _period(now or datetime.now(timezone.utc), per)
    made = [(str(p).strip().lower(), d) for p, t in blogs if (d := _ts(t)) and d >= start]
    return {"plan": pid, "limit": limit, "used": len(made), "left": max(0, limit - len(made)), "period": per,
            "resets_on": resets_on, "prompts": sorted({p for p, _ in made if p})}


def trim_competitors(user_id: str, result, preferred: list[str] | None = None):
    """Cut a paid customer's competitor analysis down to the number of competitors their plan covers (Starter 2, Growth 3,
    Scale 5). The competitors the customer added themselves (`preferred`) stay first. Free accounts are left as they are.
    Works on the pydantic result in place and returns it."""
    limit = competitor_limit(user_id)
    if limit is None:
        return result
    want = [str(n).strip().lower() for n in (preferred or []) if str(n).strip()]

    def keep(rows):
        rows = [r for r in rows if not getattr(r, "locked", False)]
        order = sorted(range(len(rows)), key=lambda i: (0 if any(w and (w in rows[i].company.lower() or rows[i].company.lower() in w) for w in want) else 1, i))
        out = [rows[i] for i in order[:limit]]
        for n, r in enumerate(out, 1):
            r.rank = n
        return out

    names = None
    for field in ("competitor_overview", "competitor_scores"):
        rows = getattr(result, field, None)
        if rows is not None:
            setattr(result, field, keep(rows))
            names = names or {r.company.lower() for r in getattr(result, field)}
    vis = getattr(result, "seo_visibility", None)
    if vis is not None and names:
        mine = (getattr(result, "company", "") or "").lower()
        setattr(result, "seo_visibility", [v for v in vis if v.company.lower() in names or v.company.lower() == mine])
    return result
