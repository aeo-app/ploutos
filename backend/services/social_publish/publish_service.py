"""
services/social_publish/publish_service.py — shared execution logic for
posting to Facebook, Instagram, LinkedIn, and Google Business Profile.

Pulled out of routers/social_publish_router.py so the background scheduler
(main.py's APScheduler job, via services/social_publish/scheduler.py) can
reuse the exact same posting logic as the immediate /publish endpoint,
without the scheduler importing from the router module (which would create
a circular import — the router needs to call into the scheduler to create
jobs, and the scheduler needs the posting logic the router used to own).
"""
from __future__ import annotations

import logging

import requests

from db import get_social_connection, record_connection_ok
from services.social_publish import connection_health as health
from services.social_publish import google_business_service as gbp
from services.social_publish import linkedin_service as li
from services.social_publish import meta_service as meta
from services.social_publish import youtube_service as yt

logger = logging.getLogger(__name__)

PLATFORM_LABELS = {
    "facebook": "Facebook", "instagram": "Instagram",
    "linkedin": "LinkedIn", "google_business": "Google Business Profile",
    "youtube": "YouTube",
}


def _is_auth_failure(platform: str, exc: Exception) -> bool:
    """Kept for callers/tests; the strict rules live in connection_health.is_auth_failure. A True is only a
    suspicion: the connection is flagged "Reconnect" after the provider confirms the token is invalid."""
    return health.is_auth_failure(platform, exc)


def _get_valid_google_token(user_id: str, platform: str, conn: dict) -> str:
    """Google access tokens last about an hour. Refresh (partial update, record preserved) when near expiry; a
    refresh that fails for a temporary reason falls back to the stored token and the call itself decides."""
    try:
        return health.ensure_fresh_token(user_id, platform, conn)
    except health._RefreshRejected as e:
        raise _TokenRejected(str(e)) from e


class _TokenRejected(Exception):
    """Google rejected the refresh token (revoked / expired). status_code lets is_auth_failure see it."""
    status_code = 401


def publish_to_platform(user_id: str, platform: str, image_url: str, caption: str, cta_url: str | None = None,
                        video_url: str | None = None, title: str | None = None) -> dict:
    """Returns {"platform", "success", "post_id"?, "error"?} — never raises,
    so a caller publishing to several platforms in one request/job can
    always get a result for every platform, including whichever ones fail."""
    if platform not in PLATFORM_LABELS:
        return {"platform": platform, "success": False, "error": "Unknown platform"}

    conn = get_social_connection(user_id, platform)
    if not conn:
        return {"platform": platform, "success": False, "error": f"{PLATFORM_LABELS[platform]} is not connected"}

    try:
        if video_url and platform in ("facebook", "instagram"):
            # A reel (generated or uploaded by the user): only from OUR bucket and only the owner's; Meta fetches a signed link.
            from services.media_upload_service import read_user_image, signed_view_url
            if not read_user_image(video_url, user_id):
                raise ValueError("That video could not be found. Create or upload the reel again.")
            link = signed_view_url(video_url, user_id)
            if not link:
                raise ValueError("We could not prepare the reel for publishing. Please try again.")
            if platform == "facebook":
                post_id = meta.post_video_to_facebook_page(conn["extra"]["page_id"], conn["access_token"], link, caption)
            else:
                post_id = meta.post_reel_to_instagram(conn["extra"]["ig_user_id"], conn["access_token"], link, caption)
            record_connection_ok(user_id, platform)
            return {"platform": platform, "success": True, "post_id": post_id}
        if video_url and platform in ("linkedin", "google_business"):
            raise ValueError(f"{PLATFORM_LABELS[platform]} does not accept reels from outside apps. Download the reel and post it there.")
        if platform == "facebook":
            post_id = meta.post_to_facebook_page(conn["extra"]["page_id"], conn["access_token"], image_url, caption)
        elif platform == "instagram":
            post_id = meta.post_to_instagram(conn["extra"]["ig_user_id"], conn["access_token"], image_url, caption)
        elif platform == "linkedin":
            li_token = health.ensure_fresh_token(user_id, "linkedin", conn)
            image_bytes = requests.get(image_url, timeout=30).content
            image_urn = li.upload_image(li_token, conn["extra"]["organization_urn"], image_bytes)
            post_id = li.create_post(li_token, conn["extra"]["organization_urn"], caption, image_urn)
        elif platform == "google_business":
            token = _get_valid_google_token(user_id, "google_business", conn)
            post_id = gbp.create_local_post(
                token, conn["extra"]["account_id"], conn["extra"]["location_id"], caption, image_url, cta_url=cta_url,
            )
        elif platform == "youtube":
            token = _get_valid_google_token(user_id, "youtube", conn)
            if video_url:
                # A real Short (generated or uploaded by the user): read it from OUR bucket — and only
                # if it belongs to this user — then upload it as-is. No image-to-video conversion.
                from services.media_upload_service import read_user_image
                got = read_user_image(video_url, user_id)
                if not got:
                    raise ValueError("That video could not be found. Create or upload the Short again.")
                video_bytes = got[0]
            else:
                image_bytes = requests.get(image_url, timeout=30).content
                video_bytes = yt.generate_short_video_from_image(image_bytes)
            # YouTube has no separate "caption" field the way an image
            # post does — the caption becomes the video's description,
            # and its first line (or a truncated version of the whole
            # thing) doubles as the title, since a title is required and
            # a calendar post was never written with one in mind.
            title = ((title or "").strip() or (caption.strip().splitlines() or [caption])[0])[:100] or "New post"
            description = caption if video_url is None or "#shorts" in caption.lower() else f"{caption}\n\n#Shorts"
            post_id = yt.upload_video(token, video_bytes, title=title, description=description)
        else:
            raise ValueError(f"Unhandled platform: {platform}")

        # The token just worked: clear any warning, and any "Reconnect" flag that turned out to be a false alarm.
        record_connection_ok(user_id, platform)
        return {"platform": platform, "success": True, "post_id": post_id}
    except Exception as e:
        logger.error(f"[social-publish] {platform} publish failed for user={user_id}: {e}", exc_info=True)
        result = {"platform": platform, "success": False, "error": str(e)}
        # Not every error is a dead token. handle_failure checks with the provider before anything is flagged.
        verdict = health.handle_failure(user_id, platform, e)
        if verdict["needs_reconnect"]:
            result["needs_reconnect"] = True
            result["error"] = f"{PLATFORM_LABELS[platform]} connection has expired or been revoked — please reconnect. Your post is saved and will go out after you reconnect."
        elif verdict["retryable"]:
            result["retryable"] = True
            if verdict["message"]:
                result["error"] = f"{PLATFORM_LABELS[platform]}: {verdict['message']}. {str(e)[:200]}"
        return result


def publish_to_platforms(user_id: str, platforms: list[str], image_url: str, caption: str, cta_url: str | None = None,
                         video_url: str | None = None, title: str | None = None) -> list[dict]:
    return [publish_to_platform(user_id, p, image_url, caption, cta_url, video_url=video_url, title=title) for p in platforms]
