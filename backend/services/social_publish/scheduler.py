"""
services/social_publish/scheduler.py — executes due scheduled posts
================================================================================
Called periodically by main.py's APScheduler job. Facebook could rely on
Meta's own native scheduling instead, but Instagram has no equivalent at
all (see the module docstring in db/dynamo.py's scheduled-posts section) —
using this same in-app scheduler for both keeps one consistent code path
and status model, and makes it trivial to add LinkedIn/Google Business
scheduling later without inventing a second mechanism.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from db import (
    claim_scheduled_post,
    get_social_connection,
    list_due_scheduled_posts,
    list_scheduled_posts_waiting_for_reconnect,
    update_scheduled_post_status,
)
from services import activity_service as activity
from services.social_publish.publish_service import PLATFORM_LABELS, publish_to_platforms

logger = logging.getLogger(__name__)

# A temporary failure (network, rate limit, provider outage) is retried automatically with a growing delay; only
# after every attempt has failed is the post marked failed — and even then it stays in the list for a manual retry.
BACKOFF_MINUTES = (5, 15, 60, 180, 360, 720)
MAX_ATTEMPTS = len(BACKOFF_MINUTES)


def _names(platforms) -> str:
    return ", ".join(PLATFORM_LABELS.get(p, p) for p in platforms)


def post_note(post: dict) -> str:
    """The customer-facing line shown next to a scheduled post that is waiting."""
    waiting = post.get("pending_platforms") or []
    if post.get("status") == "needs_reconnect":
        return f"Waiting for {_names(waiting)} to be reconnected. Your post is saved and will go out automatically after you reconnect."
    if post.get("status") == "pending" and post.get("attempts"):
        return f"{_names(waiting) or 'The platform'} had a temporary problem. Retrying automatically; your post is saved."
    return ""


def summary_fields(post: dict) -> dict:
    return {"waiting_platforms": list(post.get("pending_platforms") or []), "attempts": int(post.get("attempts") or 0), "note": post_note(post)}


def _log_results(post: dict, results: list[dict]) -> None:
    activity.log_posts(post["user_id"], results, caption=post.get("caption") or "", is_reel=bool(post.get("video_url")), title=post.get("title") or "",
                       sched_id=post.get("schedule_id") or "", post_key=post.get("post_key") or "")


def execute_post(post: dict, manual: bool = False) -> dict:
    """Publishes the platforms of `post` that still need it and decides the post's next state.

    Never loses a post: platforms that already succeeded are kept (and not posted twice); a platform whose
    connection needs a reconnect parks the post as 'needs_reconnect'; a temporary failure schedules a retry.
    Returns {"status", "results", "extra"} where `extra` are the fields to store alongside the status."""
    all_platforms = list(post["platforms"])
    prior = {r.get("platform"): r for r in (post.get("results") or []) if r.get("success")}
    if post.get("pending_platforms"):
        todo = [p for p in post["pending_platforms"] if p in all_platforms]
    else:
        todo = [p for p in all_platforms if p not in prior] or all_platforms
    fresh = publish_to_platforms(
        post["user_id"], todo, post["image_url"], post["caption"],
        cta_url=post.get("cta_url") or None, video_url=post.get("video_url") or None, title=post.get("title") or None,
    )
    newly_ok = [r["platform"] for r in fresh if r.get("success")]
    if newly_ok:      # tell the customer and the admins; only the platforms that went live in THIS run, so a retry never repeats an earlier one
        try:
            from services.email_service import notify_post_published
            notify_post_published(user_id=post["user_id"], platforms=newly_ok, caption=post.get("caption") or "", image_url=post.get("image_url") or "",
                                  is_reel=bool(post.get("video_url")), how="now" if manual else "scheduled")
        except Exception as e:  # noqa: BLE001 — a mail problem must never stop a post
            logger.warning(f"[scheduler] could not queue the published-post email: {e}")
    _log_results(post, [r for r in fresh if r.get("success")])
    by_platform = dict(prior)
    for r in fresh:
        by_platform[r["platform"]] = r
    results = [by_platform[p] for p in all_platforms if p in by_platform]
    failed = [r for r in results if not r["success"]]
    successes = len(results) - len(failed)
    attempts = int(post.get("attempts") or 0)

    if not failed:
        return {"status": "posted", "results": results, "extra": {"pending_platforms": None, "retry_after": None, "attempts": None}}

    reconnect = [r["platform"] for r in failed if r.get("needs_reconnect")]
    transient = [r["platform"] for r in failed if r.get("retryable") and not r.get("needs_reconnect")]
    if reconnect:
        return {"status": "needs_reconnect", "results": results,
                "extra": {"pending_platforms": reconnect + transient, "retry_after": None}}
    if transient and not manual:
        attempts += 1
        if attempts < MAX_ATTEMPTS:
            when = (datetime.now(timezone.utc) + timedelta(minutes=BACKOFF_MINUTES[attempts - 1])).isoformat(timespec="seconds").replace("+00:00", "Z")
            return {"status": "pending", "results": results,
                    "extra": {"pending_platforms": transient, "retry_after": when, "attempts": attempts}}
    _log_results(post, failed)       # only here: a post that is still waiting or will be tried again has not failed
    return {"status": "partial" if successes else "failed", "results": results,
            "extra": {"pending_platforms": [r["platform"] for r in failed] or None, "retry_after": None}}


def _apply(post: dict, outcome: dict) -> None:
    update_scheduled_post_status(post["schedule_id"], outcome["status"], results=outcome["results"], **outcome["extra"])
    uid, key = post["user_id"], post.get("post_key")
    if outcome["status"] == "posted":
        mark_calendar_published(uid, key)
    elif outcome["status"] == "needs_reconnect":
        merged = dict(post, status="needs_reconnect", pending_platforms=outcome["extra"].get("pending_platforms"))
        update_calendar_state(uid, key, {"approved": True, "published": False, "needs_reconnect": True, "conn_warning": post_note(merged)})
    else:
        update_calendar_state(uid, key, {"needs_reconnect": False, "conn_warning": ""})


def resume_reconnected_posts() -> int:
    """Posts parked as 'needs_reconnect' go back to 'pending' once every platform they are waiting for is connected
    again (reconnecting clears the flag), so they publish on the next run with nothing for the customer to redo."""
    resumed = 0
    for post in list_scheduled_posts_waiting_for_reconnect():
        waiting = post.get("pending_platforms") or post.get("platforms") or []
        ready = True
        for plat in waiting:
            conn = get_social_connection(post["user_id"], plat)
            if not conn or conn.get("needs_reconnect"):
                ready = False
                break
        if ready:
            update_scheduled_post_status(post["schedule_id"], "pending", results=post.get("results") or [], retry_after=None)
            update_calendar_state(post["user_id"], post.get("post_key"), {"needs_reconnect": False, "conn_warning": ""})
            logger.info(f"[scheduler] post {post['schedule_id']} resumed after reconnect ({_names(waiting)})")
            resumed += 1
    return resumed


def process_due_scheduled_posts() -> int:
    """Returns how many posts were processed this run."""
    try:
        resume_reconnected_posts()
    except Exception as e:  # noqa: BLE001
        logger.error(f"[scheduler] resume step failed: {e}", exc_info=True)
    due = list_due_scheduled_posts(_now_iso())
    processed = 0
    for post in due:
        schedule_id = post["schedule_id"]
        if not claim_scheduled_post(schedule_id):  # another worker (or a manual retry) has it
            continue
        processed += 1
        logger.info(f"[scheduler] processing due scheduled post {schedule_id} for user={post['user_id']}")
        try:
            _apply(post, execute_post(post))
        except Exception as e:  # noqa: BLE001
            # Unexpected: keep the post and try again later instead of marking it failed straight away.
            logger.error(f"[scheduler] unexpected error processing {schedule_id}: {e}", exc_info=True)
            attempts = int(post.get("attempts") or 0) + 1
            if attempts < MAX_ATTEMPTS:
                when = (datetime.now(timezone.utc) + timedelta(minutes=BACKOFF_MINUTES[attempts - 1])).isoformat(timespec="seconds").replace("+00:00", "Z")
                update_scheduled_post_status(schedule_id, "pending", results=post.get("results") or [], attempts=attempts, retry_after=when)
            else:
                update_scheduled_post_status(schedule_id, "failed", results=(post.get("results") or []) + [{"platform": "unknown", "success": False, "error": str(e)}])
                _log_results(post, [{"platform": p} for p in post.get("pending_platforms") or post["platforms"]])
    return processed


def update_calendar_state(user_id: str, post_key: str | None, fields: dict) -> None:
    """Updates one calendar post's saved state (approved / published / scheduled) in the customer's account, so the customer's
    calendar and the admin's both show it. Never raises: the post itself has already been handled, so a failure here only
    means the label on the calendar is updated a little later."""
    if not post_key:
        return
    try:
        from db import get_aeo_state, save_aeo_state
        st = get_aeo_state(user_id)
        cur = dict((st.get("post_state") or {}).get(post_key) or {})
        cur.update(fields)
        st.setdefault("post_state", {})[post_key] = cur
        save_aeo_state(user_id, st)
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[scheduler] could not update calendar post {post_key!r} for {user_id}: {e}")


def mark_calendar_published(user_id: str, post_key: str | None) -> None:
    """Shows a calendar post as published once it has gone out."""
    update_calendar_state(user_id, post_key, {"approved": True, "published": True, "pub_at": _now_iso(), "sched_id": "", "sched_at": "", "needs_reconnect": False, "conn_warning": ""})


def _now_iso() -> str:
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
