from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query

from core.security import get_current_user_id
from db import first_activity_at, list_activity
from models.activity_models import ActivityResponse, PostedByHandRequest
from services import activity_service as activity

router = APIRouter(prefix="/api/v1/aeo/activity", tags=["Activity Log"])

# The longest month, plus the hour a clock change can add.
MAX_SPAN = timedelta(days=31, hours=2)
# What became of a month's scheduled or failed post is written after the month when it goes out later.
# Three months covers posts scheduled well ahead without reading an old account's whole history.
OUTCOME_WINDOW = timedelta(days=92)


def _utc(value: str) -> datetime:
    try:
        at = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(status_code=422, detail="That date could not be read.")
    return (at if at.tzinfo else at.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


@router.get("", response_model=ActivityResponse, summary="Everything done for this domain in one month, with the totals")
def activity_month(
    start: str = Query(..., max_length=40, description="First moment of the month in the customer's own time zone (ISO 8601)"),
    end: str = Query(..., max_length=40, description="First moment of the next month"),
    user_id: str = Depends(get_current_user_id),
):
    since, until = _utc(start), _utc(end)
    if not timedelta(0) < until - since <= MAX_SPAN:
        raise HTTPException(status_code=422, detail="Choose one month at a time.")
    entries = list_activity(user_id, since, until)
    now = datetime.now(timezone.utc)
    later = list_activity(user_id, until, min(now, until + OUTCOME_WINDOW)) if until < now else []
    return ActivityResponse(first_at=first_activity_at(user_id), totals=activity.totals(entries, later), entries=entries)


@router.post("/posted-by-hand", summary="Note a post the customer published on the platform themselves")
def posted_by_hand(req: PostedByHandRequest, user_id: str = Depends(get_current_user_id)):
    activity.log(user_id, "posted", req.title, platforms=[req.platform], media=req.media, by_hand=True, post_key=req.post_key)
    return {"ok": True}
