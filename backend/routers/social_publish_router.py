"""
routers/social_publish_router.py — Direct posting to Facebook, Instagram,
LinkedIn, and Google Business Profile
================================================================================
Each platform is its own OAuth app with its own approval process (see the
module docstrings in services/social_publish/*.py for exactly what's
required) — this router is the code side of that; the credentials/app
review are separate, real, external steps you still need to do per platform
before any of this actually works in production. Nothing here bypasses
that.

Facebook and Instagram share ONE Meta OAuth connection (Instagram publishing
rides on a linked Facebook Page's access token) — connecting "meta" stores
BOTH a `facebook` and an `instagram` social connection record if an
Instagram Business Account is linked, so the rest of the app (status,
publish) can treat all four platforms uniformly.

Meta connections fetch every Facebook Page the authorizing user manages and
save the Page token only after the authorizing user picks a specific Page in
the page-picker UI. LinkedIn now works the same way — it posts as a
Company Page the authorizing member administers, not their personal
profile, so it fetches every Company Page they administer and saves the
connection only after they pick one, same as Meta. Google Business retains
its own connection flow (first location, no picker yet — see that
service's module docstring).
"""
from __future__ import annotations

import logging
import os
import re
import secrets
import uuid
from datetime import datetime, timezone

from pydantic import BaseModel
from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile

from core.security import get_real_workspace_id as get_current_user_id  # never "act as" a customer here; the signed-in person's own domain workspace
# Uploads are the one exception: an admin preparing a post for a customer uploads the picture or reel INTO the customer's
# account, so the customer's own publish (and the admin's publish for them) can read it.
# Whose account a connection is saved on: the signed-in user, or — for a verified admin using Customer view —
# the customer being viewed (header or ?act_as=). Connect / disconnect use this so an admin never lands it on their own account.
from core.security import get_current_user_id as get_upload_owner_id
from core.paywall import paywall_guard
from db import (
    cancel_scheduled_post,
    delete_social_connection,
    get_page_invite,
    get_scheduled_post,
    get_social_connection,
    list_page_invites_for_user,
    list_scheduled_posts_for_user,
    list_social_connections,
    save_page_invite,
    save_scheduled_post,
    save_social_connection,
    update_page_invite,
    update_scheduled_post_status,
)
from db.dynamo import get_poster
from models.social_publish_models import (
    AvailablePageOption,
    CancelScheduledPostResponse,
    ConnectResponse,
    CreateInviteRequest,
    CreateInviteResponse,
    INVITABLE_CONNECT_GROUPS,
    PageInviteListItem,
    PageInviteListResponse,
    PublishRequest,
    PublishResponse,
    ScheduledPostListResponse,
    ScheduledPostSummary,
    ScheduleRequest,
    ScheduleResponse,
    SelectInvitePageRequest,
    SelectInvitePageResponse,
    SocialConnectionsStatusResponse,
    SocialPlatformStatus,
    UploadMediaResponse,
)
from services import activity_service as activity
from services.media_upload_service import MediaUploadError, upload_image
from services.social_publish import google_business_service as gbp
from services.social_publish import linkedin_service as li
from services.social_publish import meta_service as meta
from services.social_publish import youtube_service as yt
from services.social_publish.profile_url import profile_url
from services.social_publish.publish_service import PLATFORM_LABELS, publish_to_platforms
from services.social_publish import connection_health as health
from services.social_publish.scheduler import execute_post, summary_fields, _apply as _apply_outcome
import hmac
import hashlib

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/social-publish", tags=["Social Publishing"])


# ── Status ───────────────────────────────────────────────────────────────────
def platform_status(platform: str, conn: dict | None, include_error: bool = False) -> SocialPlatformStatus:
    """One platform's status, built only from that platform's own record."""
    d = health.describe(conn)
    return SocialPlatformStatus(
        platform=platform, connected=conn is not None,
        account_label=(conn or {}).get("extra", {}).get("label", ""),
        profile_url=profile_url(platform, conn),
        needs_reconnect=bool((conn or {}).get("needs_reconnect", False)),
        state=d["state"], warning=d["warning"], expires_at=d["expires_at"],
        last_checked_at=(conn or {}).get("last_validated_at", ""),
        last_error=((conn or {}).get("last_error", "") if include_error else ""),
    )


@router.get("/status", response_model=SocialConnectionsStatusResponse, summary="Which platforms are connected")
async def status(user_id: str = Depends(get_current_user_id)):
    connections = {c["platform"]: c for c in list_social_connections(user_id)}
    return SocialConnectionsStatusResponse(platforms=[
        platform_status(p, connections.get(p)) for p in ("facebook", "instagram", "linkedin", "google_business", "youtube")
    ])


@router.post("/{platform}/recheck", response_model=SocialPlatformStatus, summary="Check this connection with the platform now (clears a false 'Reconnect')")
async def recheck(platform: str, user_id: str = Depends(get_current_user_id)):
    if platform not in PLATFORM_LABELS:
        raise HTTPException(status_code=404, detail=f"Unknown platform: {platform}")
    return recheck_connection(user_id, platform)


def recheck_connection(user_id: str, platform: str, include_error: bool = False) -> SocialPlatformStatus:
    """Asks the platform whether the stored token still works. Valid clears any warning/flag; invalid flags it; an
    inconclusive check (network, platform outage) changes nothing."""
    from db import mark_connection_needs_reconnect, record_connection_ok
    conn = get_social_connection(user_id, platform)
    if conn:
        verdict = health.validate_connection(user_id, platform, conn)
        if verdict == health.VALID:
            record_connection_ok(user_id, platform)
        elif verdict == health.INVALID:
            mark_connection_needs_reconnect(user_id, platform, "validated invalid by the platform")
        conn = get_social_connection(user_id, platform)
    return platform_status(platform, conn, include_error)


@router.post("/{platform}/disconnect", summary="Disconnect a platform")
async def disconnect(platform: str, user_id: str = Depends(get_upload_owner_id)):
    if platform not in PLATFORM_LABELS:
        raise HTTPException(status_code=404, detail=f"Unknown platform: {platform}")
    delete_social_connection(user_id, platform)
    return {"disconnected": platform}


# ── Meta (Facebook + Instagram) ──────────────────────────────────────────────
@router.get("/meta/connect", response_model=ConnectResponse, summary="Get the Meta authorize URL (covers Facebook + Instagram)")
async def meta_connect(user_id: str = Depends(get_upload_owner_id)):
    # Use the same one-time page-picker flow as a customer invite. The
    # authenticated user is the requester, so the resulting connection is
    # stored on their account after they choose a specific Page.
    invite_token = secrets.token_urlsafe(24)
    save_page_invite(
        invite_token=invite_token,
        platform="meta",
        requested_by_user_id=user_id,
        requested_by_label="Your account",
        return_to_app=True,
    )
    return ConnectResponse(
        authorize_url=meta.build_authorize_url(_invite_state(invite_token)),
    )


@router.get("/meta/callback", summary="Meta OAuth redirect target")
async def meta_callback(
    code: str | None = Query(None), state: str | None = Query(None),
    error: str | None = Query(None), error_description: str | None = Query(None),
):
    # code/state deliberately optional here — if either is missing, or Meta
    # sent an explicit error instead (denied access, misconfiguration,
    # etc.), FastAPI's automatic validation would otherwise reject the
    # request with a raw 422 before this function runs at all, bypassing
    # the try/except below entirely and leaving the browser stuck on a
    # confusing backend JSON response instead of redirecting anywhere.
    if error or not code or not state:
        logger.warning(
            f"[social-publish] Meta callback incomplete or errored: error={error!r}, "
            f"error_description={error_description!r}, code_present={bool(code)}, state_present={bool(state)}"
        )
        return _redirect_result("error", reason=error_description or "Missing code or state from Meta")
    is_invite, invite_token = _is_invite_state(state)
    if is_invite:
        return await _handle_meta_invite_callback(invite_token, code)

    # Meta connections must use a server-created invite state so the Page
    # selection step cannot be skipped and state cannot be forged.
    return _redirect_result("error", reason="Invalid or expired Meta connection state")


# ── LinkedIn ─────────────────────────────────────────────────────────────────
@router.get("/linkedin/connect", response_model=ConnectResponse, summary="Get the LinkedIn authorize URL")
async def linkedin_connect(user_id: str = Depends(get_upload_owner_id)):
    # Same one-time page-picker flow as Meta (see meta_connect above) — now
    # that LinkedIn posts as a Company Page rather than the member's own
    # profile, there can be more than one Page to choose between, so this
    # goes through an invite/pages_ready round trip instead of connecting
    # straight away.
    invite_token = secrets.token_urlsafe(24)
    save_page_invite(
        invite_token=invite_token,
        platform="linkedin",
        requested_by_user_id=user_id,
        requested_by_label="Your account",
        return_to_app=True,
    )
    return ConnectResponse(
        authorize_url=li.build_authorize_url(_invite_state(invite_token)),
    )


@router.get("/linkedin/callback", summary="LinkedIn OAuth redirect target")
async def linkedin_callback(
    code: str | None = Query(None), state: str | None = Query(None),
    error: str | None = Query(None), error_description: str | None = Query(None),
):
    if error or not code or not state:
        logger.warning(
            f"[social-publish] LinkedIn callback incomplete or errored: error={error!r}, "
            f"error_description={error_description!r}, code_present={bool(code)}, state_present={bool(state)}"
        )
        return _redirect_result("error", reason=error_description or "Missing code or state from LinkedIn")

    is_invite, invite_token = _is_invite_state(state)
    if is_invite:
        return await _handle_linkedin_invite_callback(invite_token, code)

    # LinkedIn connections must use a server-created invite state so the
    # Company Page selection step cannot be skipped and state cannot be
    # forged — mirrors meta_callback's fallback above.
    return _redirect_result("error", reason="Invalid or expired LinkedIn connection state")


# ── Google Business Profile ──────────────────────────────────────────────────
@router.get("/google_business/connect", response_model=ConnectResponse, summary="Get the Google authorize URL")
async def google_business_connect(user_id: str = Depends(get_upload_owner_id)):
    return ConnectResponse(authorize_url=gbp.build_authorize_url(new_user_state(user_id)))


@router.get("/google_business/callback", summary="Google OAuth redirect target")
async def google_business_callback(
    code: str | None = Query(None), state: str | None = Query(None),
    error: str | None = Query(None), error_description: str | None = Query(None),
):
    if error or not code or not state:
        logger.warning(
            f"[social-publish] Google Business callback incomplete or errored: error={error!r}, "
            f"error_description={error_description!r}, code_present={bool(code)}, state_present={bool(state)}"
        )
        return _redirect_result("error", reason=error_description or "Missing code or state from Google")
    is_invite, invite_token = _is_invite_state(state)
    if is_invite:
        return await _handle_google_business_invite_callback(invite_token, code)
    user_id = user_from_state(state)
    if not user_id:
        return _redirect_result("error", reason="Invalid or expired connection state. Start the connection again")

    try:
        tokens = gbp.exchange_code_for_token(code)
        access_token = tokens["access_token"]

        accounts = gbp.list_accounts(access_token)
        if not accounts:
            logger.warning(f"[social-publish] Google Business connect for {user_id}: no accounts found")
            return _redirect_result("error", reason="No Google Business accounts found")
        account = accounts[0]
        account_id = account["name"].split("/")[-1]

        locations = gbp.list_locations(access_token, account["name"])
        if not locations:
            logger.warning(f"[social-publish] Google Business connect for {user_id}: no locations found")
            return _redirect_result("error", reason="No Google Business locations found")
        location = locations[0]  # see module docstring — first location, no picker yet
        location_id = location["name"].split("/")[-1]

        save_social_connection(
            user_id=user_id, platform="google_business", access_token=access_token,
            refresh_token=tokens.get("refresh_token", ""), expires_at=health.expiry_from_seconds(tokens.get("expires_in")),
            extra={"account_id": account_id, "location_id": location_id, "label": location.get("title", "")},
        )
        return _redirect_result("connected")
    except Exception as e:
        logger.error(f"[social-publish] Google Business OAuth callback failed: {e}", exc_info=True)
        return _redirect_result("error", reason=str(e))


# ── YouTube ──────────────────────────────────────────────────────────────────
@router.get("/youtube/connect", response_model=ConnectResponse, summary="Get the YouTube (Google) authorize URL")
async def youtube_connect(user_id: str = Depends(get_upload_owner_id)):
    return ConnectResponse(authorize_url=yt.build_authorize_url(new_user_state(user_id)))


@router.get("/youtube/callback", summary="YouTube OAuth redirect target")
async def youtube_callback(
    code: str | None = Query(None), state: str | None = Query(None),
    error: str | None = Query(None), error_description: str | None = Query(None),
):
    if error or not code or not state:
        logger.warning(
            f"[social-publish] YouTube callback incomplete or errored: error={error!r}, "
            f"error_description={error_description!r}, code_present={bool(code)}, state_present={bool(state)}"
        )
        return _redirect_result("error", reason=error_description or "Missing code or state from Google")
    is_invite, invite_token = _is_invite_state(state)
    if is_invite:
        return await _handle_youtube_invite_callback(invite_token, code)
    user_id = user_from_state(state)
    if not user_id:
        return _redirect_result("error", reason="Invalid or expired connection state. Start the connection again")

    try:
        tokens = yt.exchange_code_for_token(code)
        access_token = tokens["access_token"]

        channel = yt.get_own_channel(access_token)
        save_social_connection(
            user_id=user_id, platform="youtube", access_token=access_token,
            refresh_token=tokens.get("refresh_token", ""), expires_at=health.expiry_from_seconds(tokens.get("expires_in")),
            extra={"channel_id": channel["channel_id"], "label": channel["title"]},
        )
        return _redirect_result("connected")
    except Exception as e:
        logger.error(f"[social-publish] YouTube OAuth callback failed: {e}", exc_info=True)
        return _redirect_result("error", reason=str(e))

# Absolute URL, not a relative path — a relative "/" redirect only lands on
# the frontend if it happens to share the exact same origin as this backend
# (true in some production setups, but NOT in local dev, where the backend
# typically runs on a different port than the React dev server — a relative
# redirect there just hits this backend's own root endpoint instead of the
# frontend at all).
FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:3000").rstrip("/")


def _redirect_result(result: str, reason: str | None = None):
    from fastapi.responses import RedirectResponse
    from urllib.parse import quote

    url = f"{FRONTEND_URL}/?social_publish={result}"
    if reason:
        # Truncate — this is for a quick diagnostic glance at the URL, not
        # a replacement for server logs, which still get the full message.
        url += f"&reason={quote(reason[:200])}"
    return RedirectResponse(url=url)


# ── Resolving an image source (a generated poster OR a direct upload) ──────
def _resolve_image_url(user_id: str, poster_id: str | None, image_url: str | None) -> str:
    """Every publish/schedule request carries exactly one image source
    (enforced by models.social_publish_models._ImageSourceMixin). A direct
    image_url is used as-is; a poster_id resolves to that poster's own
    poster_image_url.

    Does NOT call Canva's export API here anymore. That used to be
    unconditional, back when every poster was necessarily a Canva
    autofill design — but a poster's source is now most commonly
    "openai" (see routers/canva_router.py's generate_poster), with no
    design_id at all, so calling create_export_job on it failed outright
    ('design_id' must not be blank). More importantly, it's now also
    unnecessary for a poster that DOES have a Canva design: an admin's
    edits made in Canva only ever reach the app via the explicit
    sync-from-canva step (routers/canva_router.py's
    sync_poster_from_canva), which updates poster_image_url directly —
    so that field is already the correct, current image either way, and
    publish/schedule never needs to reach into Canva at all.
    """
    if image_url:
        return image_url

    poster = get_poster(user_id, poster_id)
    if not poster:
        raise HTTPException(status_code=404, detail=f"Poster {poster_id} not found")
    if not poster.get("poster_image_url"):
        raise HTTPException(status_code=422, detail=f"Poster {poster_id} has no generated image yet.")
    return poster["poster_image_url"]


# ── Direct image upload (a user's own poster, not created via Canva) ───────
@router.post("/uploads", response_model=UploadMediaResponse, summary="Upload your own image to post/schedule (instead of a Canva poster)")
async def upload_media(user_id: str = Depends(get_upload_owner_id), file: UploadFile = File(...)):
    contents = await file.read()
    if not contents:
        raise HTTPException(status_code=422, detail="Uploaded file is empty")
    try:
        url = upload_image(contents, file.filename or "upload.jpg", user_id)
    except MediaUploadError as e:
        raise HTTPException(status_code=502, detail=str(e))
    activity.log(user_id, "upload", media="image")
    return UploadMediaResponse(image_url=url)


def _finish_short(data: bytes, user_id: str):
    from services.media_upload_service import signed_view_url, upload_video
    from services.shorts_service import ShortError, check_uploaded_short, to_mp4

    try:
        info = check_uploaded_short(data)
        video_url = upload_video(to_mp4(data), user_id)
        thumb_url = upload_image(info["thumbnail"], "short-thumb.jpg", user_id)
    except ShortError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except MediaUploadError as e:
        raise HTTPException(status_code=502, detail=str(e))
    activity.log(user_id, "upload", media="reel")
    return {"video_url": video_url, "thumb_url": thumb_url, "duration": round(info["duration"], 1),
            "video_view_url": signed_view_url(video_url, user_id) or video_url,
            "thumb_view_url": signed_view_url(thumb_url, user_id) or thumb_url}


@router.post("/uploads/video", summary="Upload your own YouTube Short (vertical or square video, up to 3 minutes)")
async def upload_short_video(user_id: str = Depends(get_upload_owner_id), file: UploadFile = File(...)):
    return _finish_short(await file.read(), user_id)


# A big video can be refused by whatever sits in front of the app (nginx, a load balancer, API Gateway) with
# "413 Request Entity Too Large". So the browser sends it in small pieces and then asks us to put them together.
MAX_VIDEO_BYTES = 125 * 1024 * 1024
MAX_VIDEO_PARTS = 400


def _upload_prefix(user_id: str, upload_id: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9-]{8,64}", upload_id or ""):
        raise HTTPException(status_code=422, detail="Invalid upload id.")
    return f"tmp/{user_id}/{upload_id}/"


@router.post("/uploads/video/part", summary="One piece of a large video upload")
async def upload_video_part(upload_id: str = Query(...), index: int = Query(..., ge=0), user_id: str = Depends(get_upload_owner_id), file: UploadFile = File(...)):
    from services.media_upload_service import put_temp_part

    if index >= MAX_VIDEO_PARTS:
        raise HTTPException(status_code=413, detail="That video is too large.")
    data = await file.read()
    if not data:
        raise HTTPException(status_code=422, detail="Empty piece.")
    try:
        put_temp_part(f"{_upload_prefix(user_id, upload_id)}{index:05d}", data)
    except MediaUploadError as e:
        raise HTTPException(status_code=502, detail=str(e))
    return {"ok": True, "index": index}


class VideoCompleteRequest(BaseModel):
    upload_id: str
    parts: int


@router.post("/uploads/video/complete", summary="Put the pieces of a large video together and finish the upload")
async def upload_video_complete(req: VideoCompleteRequest, user_id: str = Depends(get_upload_owner_id)):
    from services.media_upload_service import delete_temp_parts, read_temp_parts

    if not 1 <= req.parts <= MAX_VIDEO_PARTS:
        raise HTTPException(status_code=422, detail="Invalid number of parts.")
    prefix = _upload_prefix(user_id, req.upload_id)
    try:
        data = read_temp_parts(prefix, req.parts)
    except MediaUploadError as e:
        raise HTTPException(status_code=422, detail=str(e))
    if len(data) > MAX_VIDEO_BYTES:
        delete_temp_parts(prefix, req.parts)
        raise HTTPException(status_code=413, detail="Please choose a video under 120 MB.")
    try:
        return _finish_short(data, user_id)
    finally:
        delete_temp_parts(prefix, req.parts)


@router.delete("/uploads", summary="Delete a previously uploaded image, if it's yours and not needed anymore")
async def delete_uploaded_image(image_url: str = Query(...), force: bool = Query(False), user_id: str = Depends(get_current_user_id)):
    from services.media_upload_service import delete_image

    # Safety check: don't delete an image still referenced by a
    # successfully published post unless the user explicitly overrides it
    # (force=true) — a published post's image disappearing from a live
    # Facebook/Instagram post isn't something this can undo, so silently
    # deleting it out from under a real post would be a real data-loss risk,
    # not just a UI inconvenience.
    if not force:
        posts = list_scheduled_posts_for_user(user_id)
        still_used = [
            p for p in posts
            if p.get("image_url") == image_url and p.get("status") in ("posted", "partial")
        ]
        if still_used:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"This image is still associated with {len(still_used)} successfully published "
                    f"post(s). Pass force=true to delete it anyway (the already-published post itself "
                    f"is unaffected on the platform — only this image's storage here is removed)."
                ),
            )

    try:
        delete_image(image_url, user_id)
    except MediaUploadError as e:
        raise HTTPException(status_code=502, detail=str(e))
    return {"deleted": True, "image_url": image_url}


# ── Page connection invitations ─────────────────────────────────────────────
# For a normal Meta connection, the authenticated user starts the same
# server-backed picker used by invites. For LinkedIn/Google Business, users
# still generate an invite link and send it to whoever administers the
# page/profile they want connected.
# That person clicks the link, authorizes DIRECTLY with the platform
# themselves (there's no way around this — every one of these platforms
# requires the actual admin to go through their own OAuth consent screen;
# there's no API to "request access" without that), picks the specific
# page from what they manage, and the connection is saved under the
# ORIGINAL REQUESTER's account — not the approving admin's, who may have
# no account here at all.
_INVITE_CONNECT_GROUP_TO_PLATFORMS = {
    "meta": ("facebook", "instagram"),
    "linkedin": ("linkedin",),
    "google_business": ("google_business",),
}


def _state_secret() -> bytes:
    return (os.getenv("OAUTH_STATE_SECRET") or os.getenv("GOOGLE_BUSINESS_CLIENT_SECRET") or os.getenv("YOUTUBE_CLIENT_SECRET")
            or os.getenv("META_CLIENT_SECRET") or "aeo-oauth-state").encode()


def new_user_state(user_id: str) -> str:
    """OAuth state for a Google / YouTube connect: names the customer the connection will be saved on, signed so
    the callback can trust it (the browser cannot swap in another customer's id)."""
    nonce = secrets.token_urlsafe(16)
    sig = hmac.new(_state_secret(), f"{user_id}:{nonce}".encode(), hashlib.sha256).hexdigest()[:32]
    return f"{user_id}:{nonce}.{sig}"


def user_from_state(state: str) -> str:
    """The customer id in a signed state, or "" if it is missing / malformed / tampered with."""
    user_id, sep, rest = (state or "").partition(":")
    nonce, dot, sig = rest.rpartition(".")
    if not (user_id and sep and dot and nonce and sig):
        return ""
    good = hmac.new(_state_secret(), f"{user_id}:{nonce}".encode(), hashlib.sha256).hexdigest()[:32]
    return user_id if hmac.compare_digest(good, sig) else ""


def _invite_state(invite_token: str) -> str:
    return f"invite:{invite_token}"


def _is_invite_state(state: str) -> tuple[bool, str]:
    if state.startswith("invite:"):
        return True, state.split(":", 1)[1]
    return False, ""


@router.post("/invites", response_model=CreateInviteResponse, summary="Create a page-connection invite link to send to a page/profile admin")
async def create_invite(req: CreateInviteRequest, user_id: str = Depends(get_current_user_id)):
    if req.connect_group not in INVITABLE_CONNECT_GROUPS:
        raise HTTPException(status_code=422, detail=f"Unknown connect_group: {req.connect_group!r}")

    from db.dynamo import register_user
    users = {}
    try:
        from db.dynamo import list_all_users
        users = {u["user_id"]: u for u in list_all_users()}
    except Exception:
        pass
    requester_label = (users.get(user_id) or {}).get("company_name") or "A business using AEO-APP.ai"

    invite_token = secrets.token_urlsafe(24)
    save_page_invite(
        invite_token=invite_token, platform=req.connect_group,
        requested_by_user_id=user_id, requested_by_label=req.label.strip() or requester_label,
    )
    invite = get_page_invite(invite_token)
    return CreateInviteResponse(
        invite_token=invite_token, invite_url=f"{FRONTEND_URL}/connect-page/{invite_token}",
        platform=req.connect_group, status=invite["status"], expires_at=invite["expires_at"],
    )


@router.get("/invites", response_model=PageInviteListResponse, summary="List invites you've sent, and their status")
async def list_invites(user_id: str = Depends(get_current_user_id)):
    items = list_page_invites_for_user(user_id)
    return PageInviteListResponse(items=[
        PageInviteListItem(
            invite_token=i["invite_token"], platform=i["platform"], status=i["status"],
            created_at=i["created_at"], expires_at=i["expires_at"], approved_at=i.get("approved_at"),
            selected_page_label=(i.get("selected_page") or {}).get("label", ""),
        )
        for i in items
    ])


@router.get("/invites/{invite_token}", summary="PUBLIC — what the approving page admin sees before authorizing (no login required)")
async def get_invite_public_status(invite_token: str):
    """Deliberately unauthenticated — the person opening this link is a
    page admin who may have no account on this platform at all. Returns a
    different shape depending on where the invite is in its lifecycle;
    the frontend's /connect-page/:token route branches on `stage`."""
    invite = get_page_invite(invite_token)
    if not invite:
        raise HTTPException(status_code=404, detail="This invite link is invalid.")

    if invite["status"] in ("expired", "cancelled", "approved"):
        return {
            "stage": invite["status"],
            "platform": invite["platform"],
            "requested_by_label": invite["requested_by_label"],
            "selected_page_label": (invite.get("selected_page") or {}).get("label", ""),
            "return_to_app": invite.get("return_to_app", False),
        }
    if invite["status"] == "pages_ready":
        return {
            "stage": "pick_page",
            "platform": invite["platform"],
            "requested_by_label": invite["requested_by_label"],
            # Only what the picker needs. The Page access tokens saved with the invite never leave the server.
            "available_pages": [
                {"id": p.get("id"), "label": p.get("label"), "instagram_linked": bool(p.get("ig_user_id"))}
                for p in invite.get("available_pages", [])
            ],
            "return_to_app": invite.get("return_to_app", False),
        }
    return {
        "stage": "pending",
        "platform": invite["platform"],
        "requested_by_label": invite["requested_by_label"],
        "expires_at": invite["expires_at"],
    }


@router.get("/invites/{invite_token}/{connect_group}/connect", response_model=ConnectResponse, summary="PUBLIC — authorize URL for the page admin to click")
async def invite_connect(invite_token: str, connect_group: str):
    invite = get_page_invite(invite_token)
    if not invite:
        raise HTTPException(status_code=404, detail="This invite link is invalid.")
    if invite["platform"] != connect_group:
        raise HTTPException(status_code=422, detail="This invite is not for this platform.")
    if invite["status"] not in ("pending",):
        raise HTTPException(status_code=409, detail=f"This invite is already {invite['status']} and can't be re-authorized.")

    state = _invite_state(invite_token)
    if connect_group == "meta":
        return ConnectResponse(authorize_url=meta.build_authorize_url(state))
    elif connect_group == "linkedin":
        return ConnectResponse(authorize_url=li.build_authorize_url(state))
    elif connect_group == "google_business":
        return ConnectResponse(authorize_url=gbp.build_authorize_url(state))
    elif connect_group == "youtube":
        return ConnectResponse(authorize_url=yt.build_authorize_url(state))
    raise HTTPException(status_code=422, detail=f"Unknown connect_group: {connect_group!r}")


@router.post("/invites/{invite_token}/select-page", response_model=SelectInvitePageResponse, summary="PUBLIC — the page admin picks which specific page/location to connect")
async def select_invite_page(invite_token: str, req: SelectInvitePageRequest):
    invite = get_page_invite(invite_token)
    if not invite:
        raise HTTPException(status_code=404, detail="This invite link is invalid.")
    if invite["status"] != "pages_ready":
        raise HTTPException(status_code=409, detail=f"This invite isn't ready for page selection (status: {invite['status']}).")

    page = next((p for p in invite.get("available_pages", []) if p["id"] == req.page_id), None)
    if not page:
        raise HTTPException(status_code=404, detail="That page wasn't in this invite's available list.")

    requester_id = invite["requested_by_user_id"]
    access_token = invite["oauth_access_token"]

    if invite["platform"] == "meta":
        save_social_connection(
            user_id=requester_id, platform="facebook", access_token=page["page_access_token"],
            extra={"page_id": page["id"], "label": page["label"]},
        )
        if page.get("ig_user_id"):
            save_social_connection(
                user_id=requester_id, platform="instagram", access_token=page["page_access_token"],
                extra={"ig_user_id": page["ig_user_id"], "page_id": page["id"], "label": page["label"]},
            )
    elif invite["platform"] == "google_business":
        save_social_connection(
            user_id=requester_id, platform="google_business", access_token=access_token,
            refresh_token=invite.get("oauth_refresh_token", ""), expires_at=invite.get("oauth_expires_at", ""),
            extra={"account_id": page["account_id"], "location_id": page["location_id"], "label": page["label"]},
        )
    elif invite["platform"] == "linkedin":
        # page["id"] is already the full "urn:li:organization:{id}" string
        # (see list_organizations) — unlike Meta, every Page shares the
        # same member-level access token, there's no separate per-Page
        # token to swap in.
        save_social_connection(
            user_id=requester_id, platform="linkedin", access_token=access_token,
            refresh_token=invite.get("oauth_refresh_token", ""), expires_at=invite.get("oauth_expires_at", ""),
            extra={"organization_urn": page["id"], "label": page["label"]},
        )
    else:
        raise HTTPException(status_code=422, detail=f"{invite['platform']} doesn't use a page-selection step.")

    update_page_invite(invite_token, status="approved", selected_page={"id": page["id"], "label": page["label"]})
    logger.info(f"[social-publish] invite {invite_token} approved: {invite['platform']} page {page['label']!r} connected to user {requester_id}")
    return SelectInvitePageResponse(approved=True, selected_page_label=page["label"],
                                    instagram_connected=bool(invite["platform"] == "meta" and page.get("ig_user_id")))


async def _handle_meta_invite_callback(invite_token: str, code: str):
    """Called from meta_callback when the admin authorized via an invite
    link rather than the direct logged-in-user flow. Fetches EVERY page
    this admin manages (not just the first one) and hands them to the
    frontend's page-picker — the admin, not this app, decides which
    specific page gets connected."""
    invite = get_page_invite(invite_token)
    if not invite or invite["status"] != "pending":
        return _invite_redirect(invite_token, error=True)
    try:
        short_lived = meta.exchange_code_for_token(code)
        long_lived = meta.exchange_for_long_lived_token(short_lived["access_token"])
        user_token = long_lived["access_token"]
        pages = meta.list_pages(user_token)
        if not pages:
            update_page_invite(invite_token, status="pending")  # stays retryable
            logger.warning(f"[social-publish] invite {invite_token}: no Facebook Pages found for this admin")
            return _invite_redirect(invite_token, error=True, reason="Facebook returned no Pages. In the Facebook dialog choose Edit settings, tick the Page(s) to connect, then try again. If the Page is in a Business portfolio, you need full control of it")

        available = [
            {
                "id": p["id"], "label": p.get("name", p["id"]), "page_access_token": p["access_token"],
                "ig_user_id": (p.get("instagram_business_account") or {}).get("id", ""),
            }
            for p in pages
        ]
        update_page_invite(invite_token, status="pages_ready", available_pages=available, oauth_access_token=user_token)
        return _invite_redirect(invite_token)
    except Exception as e:
        logger.error(f"[social-publish] invite {invite_token} Meta callback failed: {e}", exc_info=True)
        return _invite_redirect(invite_token, error=True, reason=str(e))


async def _handle_linkedin_invite_callback(invite_token: str, code: str):
    """Fetches every Company Page the authorizing member administers and
    hands them to the frontend's page-picker — same shape as
    _handle_meta_invite_callback above. The member's own identity
    (get_member_urn) is only used to label the invite/connection with a
    human name; it is never the post author once a Page is picked."""
    invite = get_page_invite(invite_token)
    if not invite or invite["status"] != "pending":
        return _invite_redirect(invite_token, error=True)
    try:
        tokens = li.exchange_code_for_token(code)
        access_token = tokens["access_token"]

        organizations = li.list_organizations(access_token)
        if not organizations:
            update_page_invite(invite_token, status="pending")  # stays retryable
            logger.warning(f"[social-publish] invite {invite_token}: no LinkedIn Company Pages found for this admin")
            return _invite_redirect(
                invite_token, error=True,
                reason="No LinkedIn Company Pages were found for this account — make sure you administer at least one Page",
            )

        available = [{"id": org["id"], "label": org["label"]} for org in organizations]
        update_page_invite(
            invite_token, status="pages_ready", available_pages=available,
            oauth_access_token=access_token, oauth_refresh_token=tokens.get("refresh_token", ""),
            oauth_expires_at=health.expiry_from_seconds(tokens.get("expires_in")),
        )
        return _invite_redirect(invite_token)
    except Exception as e:
        logger.error(f"[social-publish] invite {invite_token} LinkedIn callback failed: {e}", exc_info=True)
        return _invite_redirect(invite_token, error=True, reason=str(e))


async def _handle_youtube_invite_callback(invite_token: str, code: str):
    """Same no-picker shape as LinkedIn's handler above — a Google
    account has one YouTube channel in the vast majority of cases (unlike
    Business Profile locations, which are commonly plural), so there's
    nothing to choose between; identifying the channel IS the connection."""
    invite = get_page_invite(invite_token)
    if not invite or invite["status"] != "pending":
        return _invite_redirect(invite_token, error=True)
    try:
        tokens = yt.exchange_code_for_token(code)
        access_token = tokens["access_token"]
        channel = yt.get_own_channel(access_token)

        save_social_connection(
            user_id=invite["requested_by_user_id"], platform="youtube", access_token=access_token,
            refresh_token=tokens.get("refresh_token", ""), expires_at=health.expiry_from_seconds(tokens.get("expires_in")),
            extra={"channel_id": channel["channel_id"], "label": channel["title"]},
        )
        update_page_invite(
            invite_token, status="approved",
            selected_page={"id": channel["channel_id"], "label": channel["title"]},
        )
        logger.info(f"[social-publish] invite {invite_token} approved: YouTube channel connected to user {invite['requested_by_user_id']}")
        return _invite_redirect(invite_token)
    except Exception as e:
        logger.error(f"[social-publish] invite {invite_token} YouTube callback failed: {e}", exc_info=True)
        return _invite_redirect(invite_token, error=True)


async def _handle_google_business_invite_callback(invite_token: str, code: str):
    """Fetches EVERY location across every account this admin manages, so
    the picker can offer all of them — a Business Profile manager often
    has several locations, not just one."""
    invite = get_page_invite(invite_token)
    if not invite or invite["status"] != "pending":
        return _invite_redirect(invite_token, error=True)
    try:
        tokens = gbp.exchange_code_for_token(code)
        access_token = tokens["access_token"]

        accounts = gbp.list_accounts(access_token)
        available = []
        for account in accounts:
            account_id = account["name"].split("/")[-1]
            locations = gbp.list_locations(access_token, account["name"])
            for loc in locations:
                available.append({
                    "id": loc["name"], "label": loc.get("title", loc["name"]),
                    "account_id": account_id, "location_id": loc["name"].split("/")[-1],
                })

        if not available:
            update_page_invite(invite_token, status="pending")
            logger.warning(f"[social-publish] invite {invite_token}: no Google Business locations found for this admin")
            return _invite_redirect(invite_token, error=True)

        update_page_invite(
            invite_token, status="pages_ready", available_pages=available,
            oauth_access_token=access_token, oauth_refresh_token=tokens.get("refresh_token", ""),
            oauth_expires_at=health.expiry_from_seconds(tokens.get("expires_in")),
        )
        return _invite_redirect(invite_token)
    except Exception as e:
        logger.error(f"[social-publish] invite {invite_token} Google Business callback failed: {e}", exc_info=True)
        return _invite_redirect(invite_token, error=True)


def _invite_redirect(invite_token: str, error: bool = False, reason: str | None = None):
    """Self-connect (the logged-in user connecting their OWN account,
    return_to_app=True) goes back into THIS app, where the page picker
    modal takes over. A real invite sent to a different page admin (who
    may have no account here at all) goes to the standalone public
    approval page instead."""
    from fastapi.responses import RedirectResponse
    from urllib.parse import quote

    invite = get_page_invite(invite_token)
    if invite and invite.get("return_to_app"):
        result = "error" if error else "pages_ready"
        url = f"{FRONTEND_URL}/?social_publish={result}&invite_token={invite_token}"
        if reason:
            url += f"&reason={quote(reason[:200])}"
        return RedirectResponse(url=url)

    suffix = "?error=1" if error else ""
    if reason:
        suffix += f"&reason={quote(reason[:200])}" if suffix else f"?reason={quote(reason[:200])}"
    return RedirectResponse(url=f"{FRONTEND_URL}/connect-page/{invite_token}{suffix}")


# ── Publish now ──────────────────────────────────────────────────────────────
@router.post("/publish", dependencies=[Depends(paywall_guard)], response_model=PublishResponse, summary="Post a poster (Canva or your own upload) directly to one or more platforms, right now")
async def publish(req: PublishRequest, user_id: str = Depends(get_current_user_id)):
    image_url = req.video_url if req.video_url else _resolve_image_url(user_id, req.poster_id, req.image_url)
    results = publish_to_platforms(user_id, req.platforms, image_url, req.caption, cta_url=req.cta_url,
                                   video_url=req.video_url, title=req.title)

    # Previously nothing was persisted here at all — an immediate "post
    # now" left no trace once the response was received, so there was no
    # way to see it again in any history/status view (only scheduled posts
    # were ever saved). Reuses the same storage as scheduled posts, just
    # with the outcome already known at save time instead of filled in
    # later by the scheduler.
    successes = sum(1 for r in results if r["success"])
    if successes == len(results):
        overall_status = "posted"
    elif successes == 0:
        overall_status = "failed"
    else:
        overall_status = "partial"

    schedule_id = str(uuid.uuid4())
    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    save_scheduled_post(
        schedule_id=schedule_id, user_id=user_id,
        day_date=req.day_date or datetime.now(timezone.utc).date().isoformat(), post_number=req.post_number,
        platforms=req.platforms, caption=req.caption, image_url=image_url, cta_url=req.cta_url or "",
        scheduled_time_iso=now_iso, status=overall_status,
        results=results,
    )
    logger.info(f"[social-publish] immediate publish {schedule_id} for user={user_id}: {overall_status} ({successes}/{len(results)} succeeded)")
    activity.log_posts(user_id, results, caption=req.caption, is_reel=bool(req.video_url), title=req.title or "",
                       sched_id=schedule_id, post_key=req.post_key or "")
    if successes:
        try:
            from services.email_service import notify_post_published
            notify_post_published(user_id=user_id, platforms=[r["platform"] for r in results if r.get("success")], caption=req.caption,
                                  image_url=image_url, is_reel=bool(req.video_url), how="now")
        except Exception as e:  # noqa: BLE001 — a mail problem must never fail a publish
            logger.warning(f"[social-publish] could not queue the published-post email: {e}")

    return PublishResponse(results=results)


# ── Scheduling (Facebook + Instagram) ───────────────────────────────────────
@router.post("/schedule", dependencies=[Depends(paywall_guard)], response_model=ScheduleResponse, summary="Schedule a poster (Canva or your own upload) to post at a future time")
async def schedule(req: ScheduleRequest, user_id: str = Depends(get_current_user_id)):
    try:
        scheduled_dt = datetime.fromisoformat(req.scheduled_time.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(status_code=422, detail=f"Invalid scheduled_time: {req.scheduled_time!r} — use ISO 8601")
    if scheduled_dt <= datetime.now(timezone.utc):
        raise HTTPException(status_code=422, detail="scheduled_time must be in the future")

    # The platforms picked must be connected (a connection flagged "Reconnect" is allowed: the post waits for it).
    connected = {c["platform"] for c in list_social_connections(user_id)}
    missing = [PLATFORM_LABELS.get(p, p) for p in req.platforms if p not in connected]
    if missing:
        raise HTTPException(status_code=409, detail=f"{', '.join(missing)} is not connected yet, so a post cannot be scheduled there.")

    image_url = req.video_url if req.video_url else _resolve_image_url(user_id, req.poster_id, req.image_url)
    schedule_id = str(uuid.uuid4())
    scheduled_iso = scheduled_dt.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")

    save_scheduled_post(
        schedule_id=schedule_id, user_id=user_id, day_date=req.day_date, post_number=req.post_number, platforms=req.platforms,
        caption=req.caption, image_url=image_url, cta_url=req.cta_url or "", scheduled_time_iso=scheduled_iso,
        video_url=req.video_url or "", title=req.title or "", post_key=req.post_key or "",
    )
    # Saved against the calendar post too, so the date and time show on the poster/reel for the customer and the admin.
    from services.social_publish.scheduler import update_calendar_state
    update_calendar_state(user_id, req.post_key, {"approved": True, "published": False, "sched_id": schedule_id, "sched_at": scheduled_iso})
    activity.log(user_id, "scheduled", req.title or req.caption, platforms=req.platforms, media="reel" if req.video_url else "image",
                 post_key=req.post_key, sched_id=schedule_id, for_time=scheduled_iso)
    logger.info(f"[social-publish] scheduled post {schedule_id} for user={user_id} at {scheduled_iso}")
    return ScheduleResponse(schedule_id=schedule_id, scheduled_time=scheduled_iso, status="pending")


@router.get("/scheduled", response_model=ScheduledPostListResponse, summary="List your scheduled posts (any status)")
async def scheduled_posts(user_id: str = Depends(get_current_user_id)):
    items = list_scheduled_posts_for_user(user_id)
    return ScheduledPostListResponse(items=[
        ScheduledPostSummary(
            schedule_id=i["schedule_id"], day_date=i.get("day_date", ""), post_number=i.get("post_number"), platforms=i.get("platforms", []),
            caption=i.get("caption", ""), image_url=i.get("image_url", ""), scheduled_time=i.get("scheduled_time", ""),
            status=i.get("status", "pending"), results=i.get("results", []), video_url=i.get("video_url", ""), **summary_fields(i),
        )
        for i in items
    ])


@router.delete("/scheduled/{schedule_id}", response_model=CancelScheduledPostResponse, summary="Cancel a pending scheduled post")
async def cancel_scheduled(schedule_id: str, user_id: str = Depends(get_current_user_id),
                           replaced: bool = Query(False, description="The post was published now or given a new time instead, so this is not a cancellation")):
    prior = get_scheduled_post(schedule_id)
    ok = cancel_scheduled_post(schedule_id, user_id)
    if not ok:
        raise HTTPException(status_code=404, detail="No pending scheduled post found with that id for your account")
    if prior:
        from services.social_publish.scheduler import update_calendar_state
        update_calendar_state(user_id, prior.get("post_key"), {"approved": False, "sched_id": "", "sched_at": "", "needs_reconnect": False, "conn_warning": ""})  # cancelling a schedule also removes the approval
        if not replaced:
            log_cancelled(prior)
    return CancelScheduledPostResponse(cancelled=True)


def log_cancelled(post: dict) -> None:
    activity.log(post["user_id"], "cancelled", post.get("title") or post.get("caption") or "", platforms=post.get("platforms") or [],
                 media="reel" if post.get("video_url") else "image", sched_id=post.get("schedule_id") or "", post_key=post.get("post_key") or "")


@router.post("/scheduled/{schedule_id}/retry", dependencies=[Depends(paywall_guard)], response_model=ScheduledPostSummary, summary="Retry a failed, partially-failed or waiting post now")
async def retry_scheduled(schedule_id: str, user_id: str = Depends(get_current_user_id)):
    post = get_scheduled_post(schedule_id)
    if not post or post.get("user_id") != user_id:
        raise HTTPException(status_code=404, detail="No scheduled post found with that id for your account")
    return retry_post(post, user_id)


def retry_post(post: dict, user_id: str) -> ScheduledPostSummary:
    """Shared by the customer and admin retry endpoints. Only the platforms that have not posted yet are tried, so
    nothing that already went out is posted twice."""
    schedule_id = post["schedule_id"]
    if post.get("status") not in ("failed", "partial", "needs_reconnect"):
        raise HTTPException(status_code=409, detail=f"Only failed, partially-failed or waiting posts can be retried (this one is {post.get('status')!r}).")
    from db import update_scheduled_post_status as _set_status
    _set_status(schedule_id, "processing", results=post.get("results") or [])  # blocks the background worker from picking it up too
    outcome = execute_post(post, manual=True)
    _apply_outcome(post, outcome)
    logger.info(f"[social-publish] retry {schedule_id} for user={user_id}: {outcome['status']}")
    merged = dict(post, status=outcome["status"], pending_platforms=outcome["extra"].get("pending_platforms"), attempts=outcome["extra"].get("attempts") or 0)
    return ScheduledPostSummary(
        schedule_id=schedule_id, day_date=post.get("day_date", ""), post_number=post.get("post_number"), platforms=post.get("platforms", []),
        caption=post.get("caption", ""), image_url=post.get("image_url", ""), scheduled_time=post.get("scheduled_time", ""),
        status=outcome["status"], results=outcome["results"], video_url=post.get("video_url", ""), **summary_fields(merged),
    )



