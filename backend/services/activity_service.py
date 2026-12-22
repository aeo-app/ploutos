from __future__ import annotations

import logging

from db import save_activity

logger = logging.getLogger(__name__)

CREATED = {
    "blog": "blogs", "content": "contents", "poster": "posters", "reel": "reels", "page": "pages", "upload": "uploads",
    "calendar": "calendars", "seo_strategy": "seo_strategies", "analysis": "analyses",
}
SOCIAL = {"posted", "scheduled", "failed", "cancelled"}
TITLE_CHARS = 140


def _one_line(text) -> str:
    line = next((" ".join(x.split()) for x in str(text or "").splitlines() if x.strip()), "")
    return line if len(line) <= TITLE_CHARS else line[:TITLE_CHARS - 1].rstrip() + "…"


def log(user_id: str, kind: str, title: str = "", **details) -> None:
    """Never raises: the work itself is already done, so a missing log line must not turn it into an error."""
    try:
        save_activity(user_id, {"kind": kind, "title": _one_line(title), **{k: v for k, v in details.items() if v}})
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[activity] could not log {kind} for user={user_id}: {e}")


def log_posts(user_id: str, results: list[dict], caption: str = "", is_reel: bool = False, title: str = "",
              sched_id: str = "", post_key: str = "") -> None:
    media = "reel" if is_reel else "image"
    link = {"sched_id": sched_id, "post_key": post_key}
    posted = [r["platform"] for r in results if r.get("success")]
    failed = [r for r in results if not r.get("success")]
    if posted:
        log(user_id, "posted", title or caption, platforms=posted, media=media, **link)
    if failed:
        log(user_id, "failed", title or caption, platforms=[r["platform"] for r in failed], media=media,
            reconnect=any(r.get("needs_reconnect") for r in failed), **link)


def _post_keys(entry: dict, platform: str) -> set[tuple]:
    # A schedule replaced by "Post now" or by a new time gets a new schedule id but keeps its calendar post,
    # so either link ties the lines of one post together.
    keys = {(name, entry.get(name), platform) for name in ("sched_id", "post_key") if entry.get(name)}
    return keys or {("id", entry.get("id"), platform)}


def _waiting_and_failed(entries: list[dict], later: list[dict]) -> tuple[int, int]:
    """Scheduled posts that have not gone out, failed or been cancelled yet, and failed posts that were not posted
    or given a new time afterwards (one post that failed twice is one)."""
    month_ids = {e.get("id") for e in entries}
    moved_on, tried_again, failed_seen = set(), set(), set()
    waiting = failed = 0
    for e in sorted([*entries, *later], key=lambda x: x.get("at") or "", reverse=True):
        kind = e.get("kind")
        if kind not in SOCIAL:
            continue
        mine = e.get("id") in month_ids
        for p in e.get("platforms") or []:
            keys = _post_keys(e, p)
            if mine and kind == "scheduled" and not keys & moved_on:
                waiting += 1
            if mine and kind == "failed" and not keys & (tried_again | failed_seen):
                failed += 1
            moved_on |= keys
            if kind in ("posted", "scheduled"):
                tried_again |= keys
            elif kind == "failed" and mine:
                failed_seen |= keys
    return waiting, failed


def totals(entries: list[dict], later: list[dict] = ()) -> dict:
    """`later`: lines written after the month, read only to see what became of the month's scheduled and failed posts."""
    out = dict.fromkeys(CREATED.values(), 0)
    platforms: dict[str, dict] = {}
    for e in entries:
        kind = e.get("kind")
        if kind in CREATED:
            out[CREATED[kind]] += 0 if e.get("again") else 1
        elif kind == "posted":
            for p in e.get("platforms") or []:
                row = platforms.setdefault(p, {"platform": p, "images": 0, "reels": 0})
                row["reels" if e.get("media") == "reel" else "images"] += 1
    waiting, failed = _waiting_and_failed(entries, list(later))
    rows = sorted(platforms.values(), key=lambda r: -(r["images"] + r["reels"]))
    return {**out, "platforms": rows, "posted": sum(r["images"] + r["reels"] for r in rows), "waiting": waiting, "failed": failed}
