from __future__ import annotations

import math
import os
from datetime import datetime, timedelta, timezone
from typing import Optional


def parse_ts(ts) -> Optional[datetime]:
    try:
        d = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


# After a paid period ends, the customer keeps the same plan for this many days, then moves to the free plan. 0 = off.
EXTRA_DAYS = float(os.getenv("PLAN_EXTRA_DAYS", "14"))
# Plans that ended before this date (UTC) get neither: they stay locked until a plan is bought. Set it to the go-live date.
EXTRA_FROM = parse_ts(os.getenv("PLAN_EXTRA_FROM", "2026-12-18")) or datetime(2026, 12, 18, tzinfo=timezone.utc)


def _now(now: Optional[datetime]) -> datetime:
    return now or datetime.now(timezone.utc)


def extra_until(paid_until) -> Optional[datetime]:
    """When the extra time of a paid period ends, or None when that period gets no extra time."""
    end = parse_ts(paid_until)
    if end is None or EXTRA_DAYS <= 0 or end < EXTRA_FROM:
        return None
    return end + timedelta(days=EXTRA_DAYS)


def has_access(paid_until, now: Optional[datetime] = None) -> bool:
    end = extra_until(paid_until) or parse_ts(paid_until)
    return end is not None and end > _now(now)


def in_extra_time(paid_until, now: Optional[datetime] = None) -> bool:
    end, extra = parse_ts(paid_until), extra_until(paid_until)
    return extra is not None and end <= _now(now) < extra


def extra_time_over(paid_until, now: Optional[datetime] = None) -> bool:
    extra = extra_until(paid_until)
    return extra is not None and extra <= _now(now)


def days_left(paid_until, now: Optional[datetime] = None) -> int:
    if not in_extra_time(paid_until, now):
        return 0
    return math.ceil((extra_until(paid_until) - _now(now)).total_seconds() / 86400)


def next_period_end(paid_until, length: timedelta, is_renewal: bool, now: Optional[datetime] = None) -> datetime:
    """End of access for a payment made now. Extra time is not free time: a payment made during it counts from the day the
    old period ended. A renewal charged a little early also counts from that day. Any other payment counts from now."""
    now = _now(now)
    end = parse_ts(paid_until)
    if in_extra_time(paid_until, now):
        # A period shorter than the days already used (a one-day test plan) would be over before it began.
        return end + length if end + length > now else now + length
    if is_renewal and end is not None:
        return max(now, end) + length
    return now + length


def iso(d: Optional[datetime]) -> Optional[str]:
    return d.isoformat().replace("+00:00", "Z") if d else None
