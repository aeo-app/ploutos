"""
routers/admin_router.py — Admin panel
=========================================
Every endpoint here requires core.security.require_admin — a DynamoDB-backed
role (db.dynamo.is_admin/set_admin), bootstrapped via the ADMIN_EMAILS env
var at signup/login (see routers/auth_router.py). Not tied to Cognito custom
attributes, so it doesn't hit the schema-immutability constraints documented
in infra/cognito.tf.

Scope: user directory, and centralized review/editing of every user's saved
relocation social media calendars ("scheduling") AND blog posts, including
AI-assisted revisions — admin supplies a free-text instruction, Bedrock
revises the specific post/blog accordingly, admin reviews before it's saved.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException

from core import extra_time
from core.security import require_admin
from db import is_admin as db_is_admin
from db import get_user_entitlement, is_user_paid
from db.dynamo import get_analysis, list_all_users, list_analyses, save_analysis, set_admin, update_analysis_result
from models.blog_models import GenerateBlogRequest
from models.admin_models import (
    AdminBlogDetailResponse,
    AdminBlogListResponse,
    AdminBlogSummary,
    AdminCalendarDetailResponse,
    AdminCalendarListResponse,
    AdminCalendarSummary,
    CreateBlogForUserRequest,
    CreateCalendarForUserRequest,
    ReviseBlogRequest,
    ReviseCalendarPostRequest,
    SetAdminRequest,
    UpdateBlogRequest,
    UpdateCalendarRequest,
    UserListResponse,
    UserSummary,
)
from models.social_models import CompanyDetails, SocialCalendarRequest
from services.bedrock_service import TokenUsageTracker, generate_blog_post, revise_blog_post
from services.social_service import generate_social_calendar, revise_social_post

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/admin", tags=["Admin"])

CALENDAR_TYPE = "relocation_social_calendar"
BLOG_TYPE = "blog_post"


def _require_analysis(user_id: str, analysis_id: str, expected_type: str, label: str) -> dict:
    item = get_analysis(user_id, analysis_id)
    if not item or item.get("analysis_type") != expected_type:
        raise HTTPException(status_code=404, detail=f"No {label} {analysis_id} found for user {user_id}")
    return item


def _to_calendar_detail(analysis_id: str, user_id: str, item: Optional[dict]) -> AdminCalendarDetailResponse:
    # `item` can still be None here even right after a successful save — see
    # the retries= note on get_analysis — if the GSI's propagation delay
    # outlasts even the retry window. Treat that as "saved, but not yet
    # visible" rather than crashing the request with an AttributeError.
    if item is None:
        raise HTTPException(
            status_code=202,
            detail=f"Calendar {analysis_id} was saved but isn't available to read back yet — try again in a moment.",
        )
    return AdminCalendarDetailResponse(
        analysis_id=analysis_id, user_id=user_id, company_name=item.get("company_name", ""),
        market=item.get("market", ""), created_at=item.get("created_at", ""), status=item.get("status", ""),
        result=item.get("result", {}), request=item.get("request", {}),
    )


def _to_blog_detail(analysis_id: str, user_id: str, item: Optional[dict]) -> AdminBlogDetailResponse:
    if item is None:
        raise HTTPException(
            status_code=202,
            detail=f"Blog post {analysis_id} was saved but isn't available to read back yet — try again in a moment.",
        )
    return AdminBlogDetailResponse(
        analysis_id=analysis_id, user_id=user_id, company_name=item.get("company_name", ""),
        created_at=item.get("created_at", ""), status=item.get("status", ""),
        result=item.get("result", {}), request=item.get("request", {}),
    )


# ── Users ────────────────────────────────────────────────────────────────────
def _renewal_fields(entitlement: dict, active_paid: bool) -> dict:
    """Next payment = the date the plan is paid until (paid users only; a plan in its extra time has no date ahead)."""
    active_paid = active_paid and not extra_time.in_extra_time(entitlement.get("paid_until"))
    auto = bool(active_paid and entitlement.get("auto_renew") and entitlement.get("payment_consent_id"))
    return {"auto_renew": auto, "next_payment_date": entitlement.get("paid_until") if active_paid else None}


@router.get("/users", response_model=UserListResponse, summary="List every registered user")
async def list_users(admin_id: str = Depends(require_admin)):
    """
    Pulled from the registry written at signup/login (see
    db.dynamo.register_user) — accounts that predate this feature are
    backfilled into the registry the next time they log in, so this list
    may briefly miss very old, inactive accounts until their next login.
    """
    users = list_all_users()
    summaries = []
    for u in users:
        entitlement = get_user_entitlement(u["user_id"])
        now = datetime.now(timezone.utc)
        next_analysis_date = now.isoformat()
        active_paid = is_user_paid(u["user_id"])
        if active_paid:
            try:
                items = (list_analyses(u["user_id"], analysis_type="aeo_prompts", limit=1) or {}).get("items") or []
                last_run = datetime.fromisoformat(str(items[0].get("created_at")).replace("Z", "+00:00")) if items else None
                if last_run:
                    if last_run.tzinfo is None:
                        last_run = last_run.replace(tzinfo=timezone.utc)
                    paid_since = entitlement.get("paid_since")
                    if paid_since:
                        try:
                            paid_since_date = datetime.fromisoformat(str(paid_since).replace("Z", "+00:00"))
                            if paid_since_date.tzinfo is None:
                                paid_since_date = paid_since_date.replace(tzinfo=timezone.utc)
                            if last_run < paid_since_date:
                                last_run = None
                        except (TypeError, ValueError):
                            pass
                if last_run:
                    interval_days = int(os.getenv("ANALYSIS_INTERVAL_DAYS", os.getenv("FREE_ANALYSIS_INTERVAL_DAYS", "30")))
                    next_run = last_run + timedelta(days=interval_days)
                    next_analysis_date = next_run.isoformat() if next_run > now else now.isoformat()
            except Exception as e:
                logging.warning(f"[admin] next analysis lookup failed for user={u['user_id']}: {e}")
        elif not active_paid:
            next_analysis_date = None
        summaries.append(UserSummary(
            user_id=u["user_id"], email=u.get("email", ""), full_name=u.get("full_name", ""),
            company_name=u.get("company_name", ""), domain=u.get("domain", ""),
            created_at=u.get("created_at", ""),
            is_admin=db_is_admin(u["user_id"]),
            is_paid=is_user_paid(u["user_id"]),
            paid_until=entitlement.get("paid_until"),
            **_renewal_fields(entitlement, active_paid),
            next_analysis_date=next_analysis_date,
        ))
    return UserListResponse(users=summaries)


@router.post("/users/{user_id}/set-admin", response_model=UserSummary, summary="Grant or revoke admin access for a user")
async def set_user_admin(user_id: str, req: SetAdminRequest, admin_id: str = Depends(require_admin)):
    if user_id == admin_id and not req.is_admin:
        raise HTTPException(status_code=400, detail="You can't revoke your own admin access.")

    users = {u["user_id"]: u for u in list_all_users()}
    u = users.get(user_id)
    if not u:
        raise HTTPException(status_code=404, detail=f"User {user_id} not found in the registry")

    # Cognito Groups is the canonical mechanism (see core.security.require_admin)
    # — best-effort here, since local/dev environments may not have real
    # Cognito configured at all. DynamoDB below is what actually takes
    # effect immediately regardless of whether this succeeds.
    try:
        from services.cognito_service import add_user_to_group, remove_user_from_group
        email = u.get("email", "")
        if email:
            if req.is_admin:
                add_user_to_group(email)
            else:
                remove_user_from_group(email)
    except Exception as e:
        logger.warning(f"[admin] Cognito group sync failed for {user_id} (non-fatal, DynamoDB still updated): {e}")

    set_admin(user_id, req.is_admin)
    entitlement = get_user_entitlement(user_id)
    now = datetime.now(timezone.utc)
    next_analysis_date = now.isoformat()
    if is_user_paid(user_id):
        try:
            items = (list_analyses(user_id, analysis_type="aeo_prompts", limit=1) or {}).get("items") or []
            last_run = datetime.fromisoformat(str(items[0].get("created_at")).replace("Z", "+00:00")) if items else None
            if last_run:
                if last_run.tzinfo is None:
                    last_run = last_run.replace(tzinfo=timezone.utc)
                paid_since = entitlement.get("paid_since")
                if paid_since:
                    paid_since_date = datetime.fromisoformat(str(paid_since).replace("Z", "+00:00"))
                    if paid_since_date.tzinfo is None:
                        paid_since_date = paid_since_date.replace(tzinfo=timezone.utc)
                    if last_run < paid_since_date:
                        last_run = None
                if last_run:
                    interval_days = int(os.getenv("ANALYSIS_INTERVAL_DAYS", os.getenv("FREE_ANALYSIS_INTERVAL_DAYS", "30")))
                    next_run = last_run + timedelta(days=interval_days)
                    next_analysis_date = next_run.isoformat() if next_run > now else now.isoformat()
        except Exception as e:
            logging.warning(f"[admin] next analysis lookup failed for user={user_id}: {e}")
    else:
        next_analysis_date = None
    return UserSummary(
        user_id=u["user_id"], email=u.get("email", ""), full_name=u.get("full_name", ""),
        company_name=u.get("company_name", ""), domain=u.get("domain", ""),
        created_at=u.get("created_at", ""), is_admin=req.is_admin, is_paid=is_user_paid(user_id),
        paid_until=entitlement.get("paid_until"),
        **_renewal_fields(entitlement, is_user_paid(user_id)),
        next_analysis_date=next_analysis_date,
    )


# ── Scheduling (relocation social media calendars) ──────────────────────────
@router.delete("/users/{user_id}", summary="Permanently delete a user and everything stored about them (database, S3 files, Cognito account)")
async def delete_user(user_id: str, confirm: bool = False, admin_id: str = Depends(require_admin)):
    """Irreversible. Requires ?confirm=true so it can never happen by a stray request; the admin screen asks first."""
    if not confirm:
        raise HTTPException(status_code=400, detail="Deleting a user is permanent. Send confirm=true to continue.")
    if user_id == admin_id:
        raise HTTPException(status_code=400, detail="You can't delete your own account.")
    from services.user_deletion_service import DeletionError, delete_everything
    users = {u["user_id"]: u for u in list_all_users()}
    target = users.get(user_id)
    if target is None and user_id in ("REGISTRY", "SCHEDULED_QUEUE", "PAGE_INVITE"):
        raise HTTPException(status_code=400, detail="That is not a customer id.")
    if target and db_is_admin(user_id):
        raise HTTPException(status_code=400, detail="This user is an admin. Remove their admin access first, then delete them.")
    try:
        done = await asyncio.to_thread(delete_everything, user_id)
    except DeletionError as e:
        logger.error(f"[admin] delete user={user_id} failed at {e.step}: {e} (done so far: {e.done})")
        raise HTTPException(status_code=502, detail=f"Deleting stopped at the {e.step} step ({e}). Nothing is lost by trying again.")
    logger.warning(f"[admin] {admin_id} deleted user={user_id} email={(target or {}).get('email', '')}")
    return {"deleted": True, "user_id": user_id, "removed": done}


@router.get(
    "/users/{user_id}/calendars",
    response_model=AdminCalendarListResponse,
    summary="List a user's saved relocation social media calendars",
)
async def list_user_calendars(user_id: str, admin_id: str = Depends(require_admin)):
    page = list_analyses(user_id, analysis_type=CALENDAR_TYPE, limit=100)
    return AdminCalendarListResponse(items=[
        AdminCalendarSummary(
            analysis_id=i["analysis_id"], user_id=user_id, company_name=i.get("company_name", ""),
            market=i.get("market", ""), created_at=i.get("created_at", ""), status=i.get("status", ""),
        )
        for i in page["items"]
    ])


@router.get(
    "/users/{user_id}/calendars/{analysis_id}",
    response_model=AdminCalendarDetailResponse,
    summary="Get the full saved payload of one user's calendar, for editing",
)
async def get_user_calendar(user_id: str, analysis_id: str, admin_id: str = Depends(require_admin)):
    item = _require_analysis(user_id, analysis_id, CALENDAR_TYPE, "relocation calendar")
    return _to_calendar_detail(analysis_id, user_id, item)


@router.put(
    "/users/{user_id}/calendars/{analysis_id}",
    response_model=AdminCalendarDetailResponse,
    summary="Edit and save a user's relocation calendar (e.g. fix a caption, swap a day)",
)
async def update_user_calendar(user_id: str, analysis_id: str, req: UpdateCalendarRequest, admin_id: str = Depends(require_admin)):
    _require_analysis(user_id, analysis_id, CALENDAR_TYPE, "relocation calendar")
    updated = update_analysis_result(user_id, analysis_id, req.result)
    if not updated:
        raise HTTPException(status_code=404, detail=f"No relocation calendar {analysis_id} found for user {user_id}")
    logger.info(f"[admin] {admin_id} edited calendar {analysis_id} for user {user_id}")
    return _to_calendar_detail(analysis_id, user_id, updated)


@router.post(
    "/users/{user_id}/calendars/{analysis_id}/revise-post",
    response_model=AdminCalendarDetailResponse,
    summary="AI-assisted edit: give an instruction, Bedrock revises one post in the calendar, saves it",
)
async def revise_user_calendar_post(
    user_id: str, analysis_id: str, req: ReviseCalendarPostRequest, admin_id: str = Depends(require_admin),
):
    item = _require_analysis(user_id, analysis_id, CALENDAR_TYPE, "relocation calendar")
    result = item.get("result", {})
    days = result.get("days", [])

    day_slot = next((d for d in days if d.get("date") == req.date), None)
    if not day_slot or day_slot.get("locked") or not day_slot.get("schedule"):
        raise HTTPException(status_code=404, detail=f"No unlocked day {req.date} found in this calendar")
    posts = day_slot["schedule"].get("posts", [])
    post_idx = next((i for i, p in enumerate(posts) if p.get("post_number") == req.post_number), None)
    if post_idx is None:
        raise HTTPException(status_code=404, detail=f"No post #{req.post_number} found on {req.date}")

    try:
        tracker = TokenUsageTracker()
        revised = revise_social_post(posts[post_idx], req.instruction, usage_tracker=tracker)
    except Exception as e:
        logger.error(f"[admin] revise_social_post failed: {e}", exc_info=True)
        raise HTTPException(status_code=502, detail=f"Could not revise this post: {e}")

    posts[post_idx] = revised.model_dump()
    updated = update_analysis_result(user_id, analysis_id, result)
    logger.info(f"[admin] {admin_id} AI-revised {req.date} post #{req.post_number} for user {user_id}: {req.instruction!r}")
    return _to_calendar_detail(analysis_id, user_id, updated)


@router.post(
    "/users/{user_id}/calendars/create",
    response_model=AdminCalendarDetailResponse,
    summary="Admin creates a new social media calendar ON BEHALF OF a customer, saved under their account",
)
async def create_calendar_for_user(user_id: str, req: CreateCalendarForUserRequest, admin_id: str = Depends(require_admin)):
    """
    Same "create, not just revise" capability POST /blogs/create gives for
    blogs — uses the customer's own company_name (from the registry) unless
    the admin overrides contact details, generates the FULL calendar
    unlocked (is_paid=True) regardless of the customer's own paid status,
    since the admin is deliberately creating this for them. Saved under
    `user_id`, not the admin's own account.
    """
    users = {u["user_id"]: u for u in list_all_users()}
    target = users.get(user_id)
    if not target:
        raise HTTPException(status_code=404, detail=f"User {user_id} not found in the registry")

    try:
        social_req = SocialCalendarRequest(
            industry=req.industry, business_description=req.business_description,
            target_audience=req.target_audience, market=req.market,
            company=CompanyDetails(
                name=target.get("company_name") or "Your Company",
                phone=req.phone or None, email=req.email or None, website=req.website or target.get("domain") or None,
                instagram=req.instagram or None, facebook=req.facebook or None, linkedin=req.linkedin or None,
            ),
            start_date=req.start_date, end_date=req.end_date,
            content_suggestions=req.content_suggestions,
        )
    except Exception as e:
        raise HTTPException(status_code=422, detail=f"Invalid calendar request: {e}")

    try:
        tracker = TokenUsageTracker()
        result = generate_social_calendar(social_req, usage_tracker=tracker, is_paid=True)
        token_usage = tracker.as_dict()
    except Exception as e:
        logger.error(f"[admin] create_calendar_for_user failed: {e}", exc_info=True)
        raise HTTPException(status_code=502, detail=f"Could not create this calendar: {e}")

    result_dict = json.loads(result.model_dump_json())
    analysis_id = save_analysis(
        user_id=user_id, analysis_type=CALENDAR_TYPE, company_name=social_req.company.name,
        url=social_req.company.website or "", market=social_req.market, industry=social_req.industry,
        result=result_dict, request_data=social_req.model_dump(mode="json"),
        status="partial" if result.failed_dates else "success", token_usage=token_usage,
    )
    logger.info(f"[admin] {admin_id} created calendar {analysis_id} for user {user_id}, industry={req.industry!r}, market={req.market!r}")
    # retries= guards the GSI read-after-write race (see get_analysis's
    # docstring) — we just put_item'd this exact analysis_id a moment ago.
    return _to_calendar_detail(analysis_id, user_id, get_analysis(user_id, analysis_id, retries=3))


# ── Blogs ────────────────────────────────────────────────────────────────────
@router.get(
    "/users/{user_id}/blogs",
    response_model=AdminBlogListResponse,
    summary="List a user's saved blog posts",
)
async def list_user_blogs(user_id: str, admin_id: str = Depends(require_admin)):
    page = list_analyses(user_id, analysis_type=BLOG_TYPE, limit=100)
    return AdminBlogListResponse(items=[
        AdminBlogSummary(
            analysis_id=i["analysis_id"], user_id=user_id, company_name=i.get("company_name", ""),
            created_at=i.get("created_at", ""), status=i.get("status", ""),
        )
        for i in page["items"]
    ])


@router.get(
    "/users/{user_id}/blogs/{analysis_id}",
    response_model=AdminBlogDetailResponse,
    summary="Get the full saved payload of one user's blog post, for editing",
)
async def get_user_blog(user_id: str, analysis_id: str, admin_id: str = Depends(require_admin)):
    item = _require_analysis(user_id, analysis_id, BLOG_TYPE, "blog post")
    return _to_blog_detail(analysis_id, user_id, item)


@router.put(
    "/users/{user_id}/blogs/{analysis_id}",
    response_model=AdminBlogDetailResponse,
    summary="Edit and save a user's blog post directly",
)
async def update_user_blog(user_id: str, analysis_id: str, req: UpdateBlogRequest, admin_id: str = Depends(require_admin)):
    _require_analysis(user_id, analysis_id, BLOG_TYPE, "blog post")
    updated = update_analysis_result(user_id, analysis_id, req.result)
    if not updated:
        raise HTTPException(status_code=404, detail=f"No blog post {analysis_id} found for user {user_id}")
    logger.info(f"[admin] {admin_id} edited blog {analysis_id} for user {user_id}")
    return _to_blog_detail(analysis_id, user_id, updated)


@router.post(
    "/users/{user_id}/blogs/{analysis_id}/revise",
    response_model=AdminBlogDetailResponse,
    summary="AI-assisted edit: give an instruction, Bedrock revises the blog post, saves it",
)
async def revise_user_blog(user_id: str, analysis_id: str, req: ReviseBlogRequest, admin_id: str = Depends(require_admin)):
    item = _require_analysis(user_id, analysis_id, BLOG_TYPE, "blog post")
    result = item.get("result", {})
    current_post = result.get("post")
    if not current_post:
        raise HTTPException(status_code=422, detail="This blog record has no `post` content to revise")

    try:
        tracker = TokenUsageTracker()
        revised = revise_blog_post(current_post, req.instruction, usage_tracker=tracker)
    except Exception as e:
        logger.error(f"[admin] revise_blog_post failed: {e}", exc_info=True)
        raise HTTPException(status_code=502, detail=f"Could not revise this blog post: {e}")

    result["post"] = revised.model_dump()
    updated = update_analysis_result(user_id, analysis_id, result)
    logger.info(f"[admin] {admin_id} AI-revised blog {analysis_id} for user {user_id}: {req.instruction!r}")
    return _to_blog_detail(analysis_id, user_id, updated)


@router.post(
    "/users/{user_id}/blogs/create",
    response_model=AdminBlogDetailResponse,
    summary="Admin creates a new blog post ON BEHALF OF a customer, saved under their account",
)
async def create_blog_for_user(user_id: str, req: CreateBlogForUserRequest, admin_id: str = Depends(require_admin)):
    """
    Uses the customer's own company_name/domain (from the registry) and
    their most recent market/industry (from their own history, if any) —
    the admin only supplies the topic/keyword/instruction. Saved under
    `user_id`, not the admin's own account, so it shows up in this
    customer's normal History/Blog Topics pages exactly like anything
    they'd generated themselves.
    """
    users = {u["user_id"]: u for u in list_all_users()}
    target = users.get(user_id)
    if not target:
        raise HTTPException(status_code=404, detail=f"User {user_id} not found in the registry")

    recent = list_analyses(user_id, limit=1)
    latest = recent["items"][0] if recent["items"] else {}

    gen_req = GenerateBlogRequest(
        company_name=target.get("company_name", ""),
        url=target.get("domain", ""),
        market=latest.get("market", ""),
        industry=latest.get("industry", ""),
        topic=req.topic,
        target_keyword=req.target_keyword,
    )
    if req.instruction:
        gen_req.topic = f"{req.topic} (additional guidance: {req.instruction})"

    try:
        tracker = TokenUsageTracker()
        post = generate_blog_post(gen_req, usage_tracker=tracker)
        token_usage = tracker.as_dict()
    except Exception as e:
        logger.error(f"[admin] create_blog_for_user failed: {e}", exc_info=True)
        raise HTTPException(status_code=502, detail=f"Could not create this blog post: {e}")

    result = {"topic": req.topic, "target_keyword": req.target_keyword, "post": post.model_dump()}
    analysis_id = save_analysis(
        user_id=user_id, analysis_type=BLOG_TYPE, company_name=gen_req.company_name, url=gen_req.url,
        market=gen_req.market, industry=gen_req.industry, result=result,
        request_data=gen_req.model_dump(), token_usage=token_usage,
    )
    logger.info(f"[admin] {admin_id} created blog {analysis_id} for user {user_id}, topic={req.topic!r}")
    # retries= guards the GSI read-after-write race (see get_analysis's
    # docstring) — we just put_item'd this exact analysis_id a moment ago.
    return _to_blog_detail(analysis_id, user_id, get_analysis(user_id, analysis_id, retries=3))


# ── Social publishing (Facebook, Instagram — post/schedule on behalf of a
# customer, using THEIR connected accounts, not the admin's own) ───────────
from db import (
    cancel_scheduled_post as _cancel_scheduled_post,
    get_social_connection as _get_social_connection,
    list_scheduled_posts_for_user as _list_scheduled_posts_for_user,
    list_social_connections as _list_social_connections,
    save_scheduled_post as _save_scheduled_post,
)
from models.social_publish_models import (
    CancelScheduledPostResponse,
    PublishRequest as SocialPublishRequest,
    PublishResponse as SocialPublishResponse,
    ScheduledPostListResponse,
    ScheduledPostSummary,
    ScheduleRequest as SocialScheduleRequest,
    ScheduleResponse as SocialScheduleResponse,
    SocialConnectionsStatusResponse,
    SocialPlatformStatus,
    UploadMediaResponse,
)
from services.media_upload_service import MediaUploadError, upload_image as _upload_image
from services.social_publish.scheduler import summary_fields as _post_summary_fields
from services.social_publish.publish_service import publish_to_platforms as _publish_to_platforms
from services import activity_service as activity
from routers.social_publish_router import _resolve_image_url as _resolve_social_image_url, log_cancelled as _log_cancelled
from fastapi import File as _File, UploadFile as _UploadFile
import uuid as _uuid
from datetime import datetime as _datetime, timezone as _timezone


@router.get(
    "/users/{user_id}/social-publish/status",
    response_model=SocialConnectionsStatusResponse,
    summary="Which social platforms this customer has connected",
)
async def user_social_status(user_id: str, admin_id: str = Depends(require_admin)):
    from routers.social_publish_router import platform_status
    connections = {c["platform"]: c for c in _list_social_connections(user_id)}
    return SocialConnectionsStatusResponse(platforms=[
        platform_status(p, connections.get(p), include_error=True) for p in ("facebook", "instagram", "linkedin", "google_business", "youtube")
    ])


@router.get(
    "/social-publish/scheduler-status",
    summary="Is the scheduled-post worker keeping up? Counts by status and any post that is overdue",
)
async def social_scheduler_status(admin_id: str = Depends(require_admin)):
    from db.dynamo import _all_scheduled_posts
    now = _datetime.now(_timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    rows = _all_scheduled_posts()
    counts: dict = {}
    for r in rows:
        counts[r.get("status", "?")] = counts.get(r.get("status", "?"), 0) + 1
    overdue = [
        {"schedule_id": r["schedule_id"], "user_id": r.get("user_id"), "scheduled_time": r.get("scheduled_time"),
         "platforms": r.get("platforms"), "attempts": r.get("attempts", 0), "retry_after": r.get("retry_after", "")}
        for r in rows if r.get("status") == "pending" and r.get("scheduled_time", "") < now and not r.get("retry_after")
    ]
    return {"now": now, "total": len(rows), "by_status": counts, "overdue_pending": overdue[:50],
            "note": "overdue_pending should be empty; a post stays here only for the minute before the worker picks it up."}


@router.get(
    "/users/{user_id}/social-publish/{platform}/diagnose",
    summary="Why does this connection show 'Reconnect'? Shows the error that flagged it and what the platform says now",
)
async def admin_diagnose_connection(user_id: str, platform: str, admin_id: str = Depends(require_admin)):
    from services.social_publish.connection_health import diagnose
    if platform not in ("facebook", "instagram", "linkedin", "google_business", "youtube"):
        raise HTTPException(status_code=404, detail=f"Unknown platform: {platform}")
    return diagnose(user_id, platform)


@router.post(
    "/users/{user_id}/social-publish/{platform}/recheck",
    response_model=SocialPlatformStatus,
    summary="Check one of a customer's connections with the platform now (clears a false 'Reconnect')",
)
async def admin_recheck_for_user(user_id: str, platform: str, admin_id: str = Depends(require_admin)):
    from routers.social_publish_router import recheck_connection
    if platform not in ("facebook", "instagram", "linkedin", "google_business", "youtube"):
        raise HTTPException(status_code=404, detail=f"Unknown platform: {platform}")
    return recheck_connection(user_id, platform, include_error=True)


@router.get(
    "/users/{user_id}/social-publish/{group}/connect",
    summary="Start connecting a social account FOR a customer (the connection is saved on the customer, not the admin)",
)
async def admin_connect_for_user(user_id: str, group: str, admin_id: str = Depends(require_admin)):
    """The admin signs in to the customer's social account at the provider; whatever Page / location /
    channel they then pick is saved on `user_id`. The target is fixed here, in the server-side invite
    (or the signed-in state for Google), so nothing the browser sends afterwards can redirect it."""
    import secrets as _secrets
    from routers import social_publish_router as sp
    from db import save_page_invite as _save_invite
    if group not in ("meta", "linkedin", "google_business", "youtube"):
        raise HTTPException(status_code=404, detail=f"Unknown platform: {group}")
    if not user_id or user_id == admin_id:
        raise HTTPException(status_code=400, detail="Pick a customer first. This would connect your own account.")
    label = "Your account (connected by our team)"
    if group in ("meta", "linkedin"):
        token = _secrets.token_urlsafe(24)
        _save_invite(invite_token=token, platform=group, requested_by_user_id=user_id,
                     requested_by_label=label, return_to_app=True)
        build = sp.meta.build_authorize_url if group == "meta" else sp.li.build_authorize_url
        url = build(sp._invite_state(token))
    else:
        url = (sp.gbp if group == "google_business" else sp.yt).build_authorize_url(sp.new_user_state(user_id))
    logger.info(f"[admin] {admin_id} started a {group} connection for customer {user_id}")
    return {"authorize_url": url}


@router.post(
    "/users/{user_id}/social-publish/{platform}/disconnect",
    summary="Disconnect one of a customer's social accounts (e.g. one connected by mistake)",
)
async def admin_disconnect_for_user(user_id: str, platform: str, admin_id: str = Depends(require_admin)):
    from db import delete_social_connection as _delete_conn
    if platform not in ("facebook", "instagram", "linkedin", "google_business", "youtube"):
        raise HTTPException(status_code=404, detail=f"Unknown platform: {platform}")
    _delete_conn(user_id, platform)
    logger.info(f"[admin] {admin_id} disconnected {platform} for customer {user_id}")
    return {"disconnected": platform}


@router.post(
    "/users/{user_id}/social-publish/uploads",
    response_model=UploadMediaResponse,
    summary="Upload an image on behalf of a customer, to post/schedule to their connected accounts",
)
async def admin_upload_media(user_id: str, admin_id: str = Depends(require_admin), file: _UploadFile = _File(...)):
    contents = await file.read()
    if not contents:
        raise HTTPException(status_code=422, detail="Uploaded file is empty")
    try:
        url = _upload_image(contents, file.filename or "upload.jpg", user_id)
    except MediaUploadError as e:
        raise HTTPException(status_code=502, detail=str(e))
    activity.log(user_id, "upload", media="image")
    return UploadMediaResponse(image_url=url)


@router.post(
    "/users/{user_id}/social-publish/publish",
    response_model=SocialPublishResponse,
    summary="Post to a customer's connected Facebook/Instagram/LinkedIn/Google Business right now",
)
async def admin_publish(user_id: str, req: SocialPublishRequest, admin_id: str = Depends(require_admin)):
    image_url = req.video_url if req.video_url else _resolve_social_image_url(user_id, req.poster_id, req.image_url)
    results = _publish_to_platforms(user_id, req.platforms, image_url, req.caption, cta_url=req.cta_url,
                                    video_url=req.video_url, title=req.title)

    # Same persistence the customer-facing /publish endpoint has — without
    # this, an admin's "post now" on a customer's behalf left no history
    # trace at all, identical to the bug fixed for the customer-facing path.
    successes = sum(1 for r in results if r["success"])
    overall_status = "posted" if successes == len(results) else ("partial" if successes > 0 else "failed")
    schedule_id = str(_uuid.uuid4())
    now_iso = _datetime.now(_timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    _save_scheduled_post(
        schedule_id=schedule_id, user_id=user_id,
        day_date=req.day_date or _datetime.now(_timezone.utc).date().isoformat(), post_number=req.post_number,
        platforms=req.platforms, caption=req.caption, image_url=image_url, cta_url=req.cta_url or "",
        scheduled_time_iso=now_iso, status=overall_status, results=results, video_url=req.video_url or "", title=req.title or "",
    )
    if successes == len(results):
        from services.social_publish.scheduler import mark_calendar_published
        mark_calendar_published(user_id, req.post_key)
    activity.log_posts(user_id, results, caption=req.caption, is_reel=bool(req.video_url), title=req.title or "",
                       sched_id=schedule_id, post_key=req.post_key or "")
    logger.info(f"[admin] {admin_id} published to {req.platforms} on behalf of user {user_id}: {overall_status}")
    return SocialPublishResponse(results=results)


@router.post(
    "/users/{user_id}/social-publish/schedule",
    response_model=SocialScheduleResponse,
    summary="Schedule a post to a customer's Facebook/Instagram for a future time",
)
async def admin_schedule(user_id: str, req: SocialScheduleRequest, admin_id: str = Depends(require_admin)):
    try:
        scheduled_dt = _datetime.fromisoformat(req.scheduled_time.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(status_code=422, detail=f"Invalid scheduled_time: {req.scheduled_time!r} — use ISO 8601")
    if scheduled_dt <= _datetime.now(_timezone.utc):
        raise HTTPException(status_code=422, detail="scheduled_time must be in the future")

    # Scheduling for a customer only makes sense for channels the customer has connected (and that still work).
    conns = {c["platform"]: c for c in _list_social_connections(user_id)}
    names = {"facebook": "Facebook", "instagram": "Instagram", "linkedin": "LinkedIn", "google_business": "Google Business Profile", "youtube": "YouTube"}
    # A connection flagged "Reconnect" does not block scheduling: the post is kept and goes out once it is reconnected
    # (or at once, if the flag was a false alarm). Only a platform that was never connected is refused.
    missing = [names.get(p, p) for p in req.platforms if p not in conns]
    if missing:
        raise HTTPException(status_code=409, detail=f"This customer has not connected {', '.join(missing)}, so a post cannot be scheduled there yet.")

    image_url = req.video_url if req.video_url else _resolve_social_image_url(user_id, req.poster_id, req.image_url)
    schedule_id = str(_uuid.uuid4())
    scheduled_iso = scheduled_dt.astimezone(_timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")

    _save_scheduled_post(
        schedule_id=schedule_id, user_id=user_id, day_date=req.day_date, post_number=req.post_number, platforms=req.platforms,
        caption=req.caption, image_url=image_url, cta_url=req.cta_url or "", scheduled_time_iso=scheduled_iso,
        video_url=req.video_url or "", title=req.title or "", post_key=req.post_key or "", scheduled_by=admin_id,
    )
    from services.social_publish.scheduler import update_calendar_state
    update_calendar_state(user_id, req.post_key, {"approved": True, "published": False, "sched_id": schedule_id, "sched_at": scheduled_iso})
    activity.log(user_id, "scheduled", req.title or req.caption, platforms=req.platforms, media="reel" if req.video_url else "image",
                 post_key=req.post_key, sched_id=schedule_id, for_time=scheduled_iso)
    logger.info(f"[admin] {admin_id} scheduled a post for user {user_id} at {scheduled_iso}")
    return SocialScheduleResponse(schedule_id=schedule_id, scheduled_time=scheduled_iso, status="pending")


@router.get(
    "/users/{user_id}/social-publish/scheduled",
    response_model=ScheduledPostListResponse,
    summary="List a customer's scheduled posts",
)
async def admin_list_scheduled(user_id: str, admin_id: str = Depends(require_admin)):
    items = _list_scheduled_posts_for_user(user_id)
    return ScheduledPostListResponse(items=[
        ScheduledPostSummary(
            schedule_id=i["schedule_id"], day_date=i.get("day_date", ""), post_number=i.get("post_number"), platforms=i.get("platforms", []),
            caption=i.get("caption", ""), image_url=i.get("image_url", ""), scheduled_time=i.get("scheduled_time", ""),
            status=i.get("status", "pending"), results=i.get("results", []), video_url=i.get("video_url", ""), **_post_summary_fields(i),
        )
        for i in items
    ])


@router.delete(
    "/users/{user_id}/social-publish/scheduled/{schedule_id}",
    response_model=CancelScheduledPostResponse,
    summary="Cancel a customer's pending scheduled post",
)
async def admin_cancel_scheduled(user_id: str, schedule_id: str, replaced: bool = False, admin_id: str = Depends(require_admin)):
    from db import get_scheduled_post as _get_scheduled_post
    from services.social_publish.scheduler import update_calendar_state
    prior = _get_scheduled_post(schedule_id) or {}
    ok = _cancel_scheduled_post(schedule_id, user_id)
    if not ok:
        raise HTTPException(status_code=404, detail="No pending scheduled post found with that id for this customer")
    if prior.get("user_id") == user_id:
        update_calendar_state(user_id, prior.get("post_key"), {"approved": False, "sched_id": "", "sched_at": ""})
        if not replaced:
            _log_cancelled(prior)
    return CancelScheduledPostResponse(cancelled=True)


@router.post(
    "/users/{user_id}/social-publish/scheduled/{schedule_id}/retry",
    response_model=ScheduledPostSummary,
    summary="Retry a customer's failed, partially-failed or waiting post now",
)
async def admin_retry_scheduled(user_id: str, schedule_id: str, admin_id: str = Depends(require_admin)):
    from db import get_scheduled_post as _get_scheduled_post
    from routers.social_publish_router import retry_post
    post = _get_scheduled_post(schedule_id)
    if not post or post.get("user_id") != user_id:
        raise HTTPException(status_code=404, detail="No scheduled post found with that id for this customer")
    logger.info(f"[admin] {admin_id} is retrying post {schedule_id} for user {user_id}")
    return retry_post(post, user_id)


# ── Canva poster auto-generation (template rotation + AI image, on behalf of
# a customer, using THEIR connected Canva account) ──────────────────────────
from routers.canva_router import _auto_generate_poster as _canva_auto_generate_poster
from models.canva_models import AutoGeneratePosterRequest, PosterResponse as CanvaPosterResponse


@router.post(
    "/users/{user_id}/canva/posters/auto-generate",
    response_model=CanvaPosterResponse,
    summary="Auto-generate a poster (rotated template + AI-generated image) for a customer, saved under their account",
)
async def admin_auto_generate_poster(user_id: str, req: AutoGeneratePosterRequest, admin_id: str = Depends(require_admin)):
    result = await _canva_auto_generate_poster(user_id, req)
    logger.info(f"[admin] {admin_id} auto-generated a poster for user {user_id}, day={req.day_date} post={req.post_number}")
    return result


# ── Payments: clear out autopay-test records ─────────────────────────────────
@router.post("/payments/purge-test", summary="List or delete the test (autopay testing) payment records")
async def purge_test_payments_endpoint(dry_run: bool = True, admin_id: str = Depends(require_admin)):
    """Test payments = Starter charges at the test price (1.00) or records flagged `is_test`.
    Default is a dry run that only lists them; call with ?dry_run=false to delete. Real payments and every
    user's plan/entitlement are never touched."""
    from db import purge_test_payments
    found = purge_test_payments(dry_run=dry_run)
    logger.info("[admin] %s purge-test-payments by %s: %d record(s)", "dry-run" if dry_run else "DELETED", admin_id, len(found))
    return {"dry_run": dry_run, "count": len(found), "deleted": 0 if dry_run else len(found), "items": found}
