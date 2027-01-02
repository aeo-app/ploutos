"""
routers/aeo_router.py — endpoints behind the AEO dashboard
===========================================================
  POST /api/v1/aeo/prompts          Start the analysis: real answers from each AI tool (runs in the background)
  GET  /api/v1/aeo/prompts/job/{id} Progress, then the result: prompts, per-engine results, competitors
  GET  /api/v1/aeo/answers          The real AI answers behind one prompt
  POST /api/v1/aeo/strategy         Plan + blog topics for ONE prompt          (free: trimmed preview)
  POST /api/v1/aeo/blog-draft       Draft one blog topic                        (paid)
  POST /api/v1/aeo/social-posts     4 posts x 5 channels for ONE prompt         (free: 1 per channel)
  POST /api/v1/aeo/site-checks      Real checks of the customer's own website
  GET  /api/v1/aeo/state            Saved custom prompts/competitors, selection, links, approvals
  PUT  /api/v1/aeo/state            Replace any of those fields
  PUT/DELETE /api/v1/aeo/social-links   Manually linked social channels

Handlers are plain `def` (not `async def`) on purpose: they block on Bedrock or
on HTTP fetches, and FastAPI runs plain `def` handlers in its thread pool
instead of stalling the event loop.
"""
from __future__ import annotations

import base64
import json
import logging
import os
import threading
from datetime import date, datetime, timedelta, timezone
from typing import Callable, Optional

from pydantic import BaseModel, Field
from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Query, Response, UploadFile

from core.security import get_current_user_id, get_real_user_id, require_paid_access
from core.workspaces import owner_of
from core.plan_limits import blog_allowance, competitor_limit, content_allowance, plan_layout, weekly_limits
from core.paywall import paywall_guard, payment_required, raise_if_lapsed, subscription_state
from core import starter_pass
from services.aeo_service import _drop_vendor
from db import (
    AeoStateTooLargeError,
    DomainMismatchError,
    check_and_lock_domain,
    get_aeo_content,
    get_aeo_state,
    list_aeo_content,
    get_user_domain_lock,
    list_analyses,
    is_user_paid,
    save_aeo_content,
    save_aeo_state,
)
from db.dynamo import normalize_domain
from models.aeo_models import (
    AeoPillarAssetRequest, AeoPillarAsset, SiteStyleRequest, SiteStyleResponse,
    AeoPromptContent, AeoPromptContentList, AeoPromptContentRequest, AeoPromptContentResult, ContentAllowance, BlogAllowance,
    CALENDAR_PROMPT,
    BlogTopicIdea,
    AeoBlogDraftRequest,
    AeoBlogDraftResponse,
    AeoContentStatus,
    AeoMentionsResponse,
    AeoPromptsRequest,
    AeoSocialRequest,
    AeoSocialResponse,
    AeoState,
    AeoStatePatch,
    AeoStrategyRequest,
    AeoSeoContentRequest,
    AeoSeoPageRequest,
    AeoSeoContentResponse,
    AeoSeoStrategyRequest,
    AeoSeoStrategyResponse,
    AeoStrategyResponse,
    SiteChecksRequest,
    SiteChecksResponse,
    SocialLinkRequest,
)
from services.aeo_service import (
    generate_prompt_content,
    generate_aeo_blog_draft,
    generate_aeo_social,
    social_shape_ok,
    generate_aeo_strategy,
    generate_seo_keyword_strategy,
    generate_seo_content,
    normalise_social_link,
    run_site_checks,
)
from services.bedrock_service import TokenUsageTracker
from services import activity_service as activity
from services import brand_service as brand_svc
from db.dynamo import get_registered_user
from services import seo_data_service
from services.aeo_service import _safe_get, clean_keywords, suggest_site_keywords
from services.brand_overlay import normalise_logo, validate_logo
from services.media_upload_service import MediaUploadError, signed_view_url, upload_image
from services.site_contact_service import analyse_site
from services.site_style_service import detect_site_style, detect_site_profile
from services import analysis_jobs, mentions_service, short_jobs
from services.media_upload_service import upload_video
from services.shorts_service import ShortError, check_uploaded_short, to_mp4

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/aeo", tags=["AEO Dashboard"])


def _enforce_domain(user_id: str, url: str, company_name: str) -> None:
    """Same one-user-one-domain rule as every other analysis endpoint."""
    try:
        check_and_lock_domain(user_id, url, company_name)
    except DomainMismatchError as e:
        raise HTTPException(status_code=403, detail=str(e))
    try:        # the owner's own description of the business (Brand kit) guides everything written for this site
        from services.aeo_service import set_site_about
        set_site_about(url, brand_svc.get_brand(user_id).get("about", ""))
    except Exception as e:  # noqa: BLE001
        logger.info(f"[aeo] could not apply the business description for {user_id}: {e}")


def _cached_or_generate(
    user_id: str, kind: str, key: str, refresh: bool, response_cls, generate: Callable[[TokenUsageTracker], object],
    valid: Optional[Callable[[dict], bool]] = None, log_as: Optional[tuple[str, str]] = None,
):
    """Generated assets are stored per (kind, prompt/title) so a page reload — or
    a second click — returns the saved copy instead of paying for Bedrock again."""
    saved = get_aeo_content(user_id, kind, key)
    # Work our team has edited is never overwritten by a regeneration.
    if saved and saved.get("team"):
        refresh = False
    if saved and valid and not saved.get("team") and not valid(saved):
        saved = None                       # an older shape (e.g. the old 4-posts-per-channel calendar) — build the new one
    if not refresh:
        if saved:
            try:
                return response_cls(**{**saved, "cached": True})
            except Exception:  # stale shape from an older version — regenerate
                logger.warning(f"[aeo] cached {kind} for user={user_id} no longer matches the schema; regenerating")
    try:
        tracker = TokenUsageTracker()
        result = generate(tracker)
    except Exception as e:
        logger.error(f"[aeo] {kind} generation failed: {e}", exc_info=True)
        raise HTTPException(status_code=502, detail=f"Could not generate this right now: {e}")
    if saved and kind in ("social", "blog", "strategy", "seo"):
        # Nothing already made is ever lost: before a saved item is replaced, its previous version is kept under its own kind.
        try:
            save_aeo_content(user_id, f"{kind}_backup", f"{key}|{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S')}", saved)
        except Exception as e:  # noqa: BLE001 — a failed backup must not block the customer
            logger.warning(f"[aeo] could not keep the previous {kind} for user={user_id}: {e}")
    try:
        save_aeo_content(user_id, kind, key, json.loads(result.model_dump_json()))
    except Exception as e:  # never lose a paid-for generation because the cache write failed
        logger.error(f"[aeo] saving {kind} failed: {e}", exc_info=True)
    if log_as:
        activity.log(user_id, *log_as, again=bool(saved))
    return result


# ── Prompt visibility ─────────────────────────────────────────────────────────
# Every account, free or paid, can run one analysis per ANALYSIS_INTERVAL_DAYS (default 30). Set 0 to switch the gap off.
# An admin acting as a customer is not limited.
# An admin running it for a customer is never limited (they are doing the customer's setup).
FREE_ANALYSIS_INTERVAL_DAYS = int(os.getenv("ANALYSIS_INTERVAL_DAYS", os.getenv("FREE_ANALYSIS_INTERVAL_DAYS", "30")))


def _parse_ts(v):
    try:
        d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None


def _analysis_quota(user_id: str, acting_admin: bool = False) -> dict:
    paid = starter_pass.full_access(user_id)
    last = None
    try:
        items = (list_analyses(user_id, analysis_type="aeo_prompts", limit=1) or {}).get("items") or []
        last = _parse_ts(items[0].get("created_at")) if items else None
        # Upgrading earns one fresh analysis (so the previously locked rows can be seen): a run made before
        # the account became paid does not count toward the 30-day gap.
        if last and paid:
            from db.payments_dynamo import get_user_entitlement
            since = _parse_ts(get_user_entitlement(user_id).get("paid_since") or starter_pass.get_pass(user_id).get("paid_at"))
            if since and last < since:
                last = None
    except Exception as e:      # never block someone because the history lookup failed
        logger.warning(f"[aeo] analysis quota lookup failed: {e}")
    nxt = (last + timedelta(days=FREE_ANALYSIS_INTERVAL_DAYS)) if last else None
    limited = FREE_ANALYSIS_INTERVAL_DAYS > 0 and not acting_admin
    can_run = (not limited) or nxt is None or datetime.now(timezone.utc) >= nxt
    lapsed = False
    if not paid and not acting_admin:
        lapsed = subscription_state(user_id)["lapsed"]
    if lapsed:
        can_run = True      # the button stays usable; pressing it shows the plans (the server refuses the run itself)
    return {"paid": paid, "lapsed": lapsed, "can_run": can_run, "interval_days": FREE_ANALYSIS_INTERVAL_DAYS,
            "last_run": last.isoformat() if last else None,
            "next_available": nxt.isoformat() if (limited and nxt and not can_run) else None}


def _acting_admin(real: str = Depends(get_real_user_id), current: str = Depends(get_current_user_id)) -> bool:
    return owner_of(current) != real        # the account only differs for a verified admin acting as a customer (a domain workspace is still the same account)


@router.get("/poster-status", summary="Can this account create posters now? When does the next poster generation open?")
def poster_status(week: Optional[int] = None, user_id: str = Depends(get_current_user_id), acting: bool = Depends(_acting_admin)):
    from services import poster_weeks
    out = poster_weeks.status(user_id, week)
    if acting:
        out.update(can_generate=True, can_generate_reels=True, needs_payment=False, reason="")
    return out


@router.get("/analysis-quota", summary="Can this account run an analysis now? (free: once every 30 days)")
def analysis_quota(user_id: str = Depends(get_current_user_id), acting: bool = Depends(_acting_admin)):
    return _analysis_quota(user_id, acting)


@router.post("/prompts", dependencies=[Depends(paywall_guard)],
             summary="Start the analysis (real answers from each AI tool); poll GET /prompts/job/{job_id}")
def prompts(req: AeoPromptsRequest, background: BackgroundTasks, user_id: str = Depends(get_current_user_id),
            acting: bool = Depends(_acting_admin)):
    _enforce_domain(user_id, req.url, req.company_name)
    q = _analysis_quota(user_id, acting)
    if not q["can_run"]:
        when = _parse_ts(q["next_available"]).strftime("%d %b %Y")
        raise HTTPException(status_code=429, detail=f"An analysis can be run once every {FREE_ANALYSIS_INTERVAL_DAYS} days. Your next analysis is available on {when}.")
    job_id, is_new = analysis_jobs.start_job(user_id)
    if is_new:
        req.max_competitors = competitor_limit(user_id) or 0      # the plan covers 2 / 3 / 5 competitors (a free account: no cap)
        background.add_task(analysis_jobs.run_job, user_id, job_id, req, starter_pass.full_access(user_id))
    return {"job_id": job_id, "status": "running"}


@router.get("/prompts/job/{job_id}", summary="Progress of the analysis, then its result")
def prompts_job(job_id: str, user_id: str = Depends(get_current_user_id)):
    if not job_id.isalnum() or len(job_id) > 64:
        raise HTTPException(status_code=422, detail="Bad job id")
    return analysis_jobs.job_status(user_id, job_id)


@router.get("/answers", summary="The real answers each AI tool gave to one prompt in the latest analysis")
def prompt_answers(prompt: str = Query(..., min_length=1, max_length=300), user_id: str = Depends(get_current_user_id)):
    return analysis_jobs.answers_for(user_id, prompt)


@router.get("/mentions", response_model=AeoMentionsResponse,
            summary="Web pages AI used for the customer's questions, with who they name (links only, nothing is posted)")
def mentions(user_id: str = Depends(get_current_user_id), acting: bool = Depends(_acting_admin)):
    return mentions_service.mentions_for(user_id, full=acting or starter_pass.full_access(user_id))


# ── Per-prompt content (free = trimmed preview; blog drafts are paid) ─────────────────────────────────────────────────
def _with_team_blogs(user_id: str, prompt: str, result):
    """Blogs our team wrote for this prompt always appear in its topic list."""
    try:
        have = {t.title.strip().lower() for t in result.blog_topics}
        extra = []
        for c in list_aeo_content(user_id):
            d = c["data"]
            title = str(d.get("title", "")).strip()
            if c["kind"] == "blog" and d.get("prompt") == prompt and d.get("team") and title and title.lower() not in have:
                extra.append(BlogTopicIdea(type=str(d.get("type") or "Blog")[:40], title=title, words=1000))
                have.add(title.lower())
        if extra:
            return result.model_copy(update={"blog_topics": [*result.blog_topics, *extra]})
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[aeo] merging team blogs failed: {e}")
    return result


def _pass_only(user_id: str) -> bool:
    """True for an account whose access is the one-time Starter Pass (no subscription): it cannot refresh saved content for free."""
    return bool(starter_pass.active_pass(user_id))


def _check_rewrite(user_id: str, refresh: bool, acting: bool) -> None:
    """An account that moved to the free plan keeps its saved work, but writing it again is a paid action."""
    if refresh and not acting and subscription_state(user_id)["moved_to_free"] and not _pass_only(user_id):
        raise payment_required(user_id, "Rewriting your saved work is part of a paid plan.")


def _paid_or_pass(user_id: str, kind: str, message: str):
    """Allow a new generation for a subscriber, or for a Starter Pass with a unit left (returns the unit to spend once it is made)."""
    if is_user_paid(user_id):
        return None
    if starter_pass.can_use(user_id, kind):
        return kind
    rec = starter_pass.active_pass(user_id)
    if rec:
        names = {"page": "content strategy page", "blog": "blog"}
        raise payment_required(user_id, f"Your Starter Pass includes 1 {names.get(kind, kind)} and it is already used. Choose a plan to create more.")
    raise payment_required(user_id, message)


def _strategy_limited(user_id: str, prompt: str) -> bool:
    """Free preview vs full strategy. A Starter Pass unlocks the full strategy for the (up to 5) prompts the customer selected."""
    if is_user_paid(user_id):
        return False
    if starter_pass.active_pass(user_id):
        try:
            if prompt in list(get_aeo_state(user_id).get("selected_prompts") or [])[:starter_pass.PASS_LIMITS["prompts"]]:
                return False
        except Exception as e:      # noqa: BLE001
            logger.warning(f"[aeo] could not read selected prompts for {user_id}: {e}")
    return True


def _kept_from_plan(user_id: str, kind: str, key: str) -> bool:
    """Full content made on a plan stays open once the account has moved to the free plan."""
    return subscription_state(user_id)["moved_to_free"] and bool(get_aeo_content(user_id, kind, key))


@router.post("/strategy", response_model=AeoStrategyResponse, summary="Strategy and blog topics for one prompt")
def strategy(req: AeoStrategyRequest, user_id: str = Depends(get_current_user_id), acting: bool = Depends(_acting_admin)):
    # Free accounts get a trimmed preview (cheaper to generate); paid accounts get everything.
    _enforce_domain(user_id, req.url, req.company_name)
    limited = _strategy_limited(user_id, req.prompt)
    if limited and not acting and not req.refresh and _kept_from_plan(user_id, "strategy", req.prompt):
        limited = False
    if limited and not acting:
        # Someone who paid before and has lapsed can still open what a free account would see, but a new
        # generation (or a refresh) is a paid action.
        if req.refresh or not get_aeo_content(user_id, "strategy", req.prompt + "|free"):
            raise_if_lapsed(user_id)
    result = _cached_or_generate(
        user_id, "strategy", req.prompt + ("|free" if limited else ""), req.refresh, AeoStrategyResponse,
        lambda t: generate_aeo_strategy(req, usage_tracker=t, limited=limited),
    )
    # Exactly 2 blog topics per prompt. Strategies saved before this rule held more: only the first 2 are shown.
    if len(result.blog_topics) > 2:
        result = result.model_copy(update={"blog_topics": list(result.blog_topics)[:2]})
    return _with_team_blogs(user_id, req.prompt, result)


@router.post("/seo-strategy", response_model=AeoSeoStrategyResponse, summary="Google SEO strategy for one selected keyword")
def seo_strategy(req: AeoSeoStrategyRequest, user_id: str = Depends(get_current_user_id), acting: bool = Depends(_acting_admin)):
    """Search intent, topics, the content to publish and a 4-week plan to rank the website on Google for one keyword the
    customer selected. Same access rules as the content strategy: a free account gets a short preview, paid gets everything,
    and a lapsed account can open what it already has but cannot start a new one."""
    _enforce_domain(user_id, req.url, req.company_name)
    limited = not starter_pass.full_access(user_id)
    key = req.keyword.strip().lower()
    if limited and not acting and not req.refresh and _kept_from_plan(user_id, "seo", key):
        limited = False
    if limited and not acting:
        if req.refresh or not get_aeo_content(user_id, "seo", key + "|free"):
            raise_if_lapsed(user_id)
    return _cached_or_generate(
        user_id, "seo", key + ("|free" if limited else ""), req.refresh, AeoSeoStrategyResponse,
        lambda t: generate_seo_keyword_strategy(
            req, usage_tracker=t, limited=limited,
            # Real Google figures for this keyword (DataForSEO). Only fetched when a new strategy is made, never for a saved one.
            market_data=seo_data_service.gather(req.keyword, req.market, req.url, related=not limited),
        ),
        log_as=("seo_strategy", req.keyword),
    )


@router.get("/seo-strategy", summary="The saved Google SEO strategy for a keyword, if one was already made (never generates)")
def seo_strategy_saved(keyword: str = Query(..., min_length=2, max_length=120), user_id: str = Depends(get_current_user_id)):
    key = keyword.strip().lower()
    for k in (key, key + "|free"):
        saved = get_aeo_content(user_id, "seo", k)
        if saved:
            try:
                return {"found": True, "data": AeoSeoStrategyResponse(**{**saved, "cached": True})}
            except Exception:  # noqa: BLE001 — an older shape: treat as not made yet
                break
    return {"found": False}


@router.post("/seo-content", response_model=AeoSeoContentResponse, summary="Write one keyword-focused page or article from the SEO strategy")
def seo_content(req: AeoSeoContentRequest, user_id: str = Depends(get_current_user_id), acting: bool = Depends(_acting_admin)):
    _enforce_domain(user_id, req.url, req.company_name)
    _check_rewrite(user_id, req.refresh, acting)
    key = f"{req.keyword.strip().lower()}|{req.title.strip()}"
    # Reading a page that was already written is free; writing a new one is a paid action (same as blog drafts).
    spend = None if get_aeo_content(user_id, "seocontent", key) else _paid_or_pass(user_id, "page", "Writing the full page is part of a paid plan.")
    out = _cached_or_generate(
        user_id, "seocontent", key, req.refresh and not _pass_only(user_id), AeoSeoContentResponse,
        lambda t: generate_seo_content(req, usage_tracker=t), log_as=("page", req.title),
    )
    if spend:
        starter_pass.consume(user_id, spend)
    return out


@router.post("/seo-page", summary="Write a keyword-focused SEO page as a designed website page")
def seo_page(req: AeoSeoPageRequest, user_id: str = Depends(get_current_user_id), acting: bool = Depends(_acting_admin)):
    from services.aeo_service import generate_seo_page_asset, seo_page_template, seo_page_cache_key
    _enforce_domain(user_id, req.url, req.company_name)
    _check_rewrite(user_id, req.refresh, acting)
    tid = seo_page_template(req.template, req.format)
    key = seo_page_cache_key(req.keyword, tid, req.title)
    # Reading a page that was already written is free; writing a new one is a paid action.
    spend = None if get_aeo_content(user_id, "seopage", key) else _paid_or_pass(user_id, "page", "Writing the full page is part of a paid plan.")
    req = req.model_copy(update={"template": tid, "refresh": req.refresh and not _pass_only(user_id)})
    out = _cached_or_generate(
        user_id, "seopage", key, req.refresh, AeoPillarAsset,
        lambda t: generate_seo_page_asset(req, usage_tracker=t), log_as=("page", req.title or req.keyword),
    )
    if spend:
        starter_pass.consume(user_id, spend)
    return out


@router.get("/seo-pages", summary="Designed SEO pages already written for one keyword (so they are still there after a reload)")
def seo_pages(keyword: str = Query(..., min_length=2, max_length=120), user_id: str = Depends(get_current_user_id)):
    out = []
    for c in list_aeo_content(user_id):
        d = c.get("data") or {}
        if c.get("kind") != "seopage" or str(d.get("prompt", "")).strip().lower() != keyword.strip().lower() or not d.get("template"):
            continue
        try:
            out.append((c.get("updated_at", ""), AeoPillarAsset(**{**d, "cached": True})))
        except Exception:
            logger.warning(f"[aeo] skipped a saved SEO page for user={user_id} that no longer matches the schema")
    out.sort(key=lambda x: x[0], reverse=True)
    return {"pages": [a for _, a in out]}


def _blog_allowance(user_id: str, acting: bool = False) -> Optional[BlogAllowance]:
    blogs = [(d.get("prompt", ""), d.get("created_at", "")) for c in list_aeo_content(user_id)
             if c.get("kind") == "blog" and not (d := c.get("data") or {}).get("by_team")]
    a = blog_allowance(user_id, blogs)
    if a is None:
        return None
    return BlogAllowance(**a, can_write_new=acting or a["left"] > 0)


def _blog_limit_error(a: BlogAllowance) -> HTTPException:
    when = datetime.fromisoformat(a.resets_on).strftime("%d %b %Y") if a.resets_on else f"next {a.period}"
    if a.plan == "starter":
        return HTTPException(status_code=402, detail=f"Your Starter plan includes {a.limit} blogs a month and they are all written. Upgrade to Growth for 2 a week, or write more from {when}.")
    return HTTPException(status_code=429, detail=f"You have written the {a.limit} blogs your plan includes this {a.period}. You can write more from {when}.")


@router.get("/blog-allowance", response_model=Optional[BlogAllowance], summary="Blogs a subscriber can still write this week/month (null without a subscription)")
def blog_allowance_view(user_id: str = Depends(get_current_user_id), acting: bool = Depends(_acting_admin)):
    return _blog_allowance(user_id, acting)


@router.post("/blog-draft", response_model=AeoBlogDraftResponse, summary="Draft one blog topic")
def blog_draft(req: AeoBlogDraftRequest, user_id: str = Depends(get_current_user_id), acting: bool = Depends(_acting_admin)):
    _enforce_domain(user_id, req.url, req.company_name)
    _check_rewrite(user_id, req.refresh, acting)
    key = f"{req.prompt}|{req.title}"
    saved = get_aeo_content(user_id, "blog", key)
    if req.only_saved and not saved:
        raise HTTPException(status_code=404, detail="This blog has not been written yet.")
    refresh = req.refresh and not _pass_only(user_id)

    def write(t, made_at):
        return generate_aeo_blog_draft(req, usage_tracker=t).model_copy(update={"created_at": made_at, "by_team": acting})

    if saved and not refresh:
        # Reading an existing draft (including one written by our team) is free.
        return _cached_or_generate(user_id, "blog", key, False, AeoBlogDraftResponse, lambda t: write(t, saved.get("created_at", "")))
    with _content_lock(user_id):
        saved = get_aeo_content(user_id, "blog", key)
        spend = None
        if not saved:
            spend = _paid_or_pass(user_id, "blog", "Blog drafts are part of a paid plan.")
            a = None if acting else _blog_allowance(user_id)
            if a and not a.can_write_new:
                raise _blog_limit_error(a)
        made_at = (saved or {}).get("created_at") or datetime.now(timezone.utc).isoformat(timespec="seconds")
        out = _cached_or_generate(user_id, "blog", key, refresh, AeoBlogDraftResponse, lambda t: write(t, made_at), log_as=("blog", req.title))
        if spend:
            starter_pass.consume(user_id, spend)
        return out


@router.post("/strategy/page", summary="Write a full website page from the template the customer picked")
def strategy_page(req: AeoPillarAssetRequest, user_id: str = Depends(get_current_user_id), acting: bool = Depends(_acting_admin)):
    from services.aeo_service import generate_aeo_pillar_asset, resolve_template, page_cache_key, PAGE_TEMPLATES
    _enforce_domain(user_id, req.url, req.company_name)
    _check_rewrite(user_id, req.refresh, acting)
    tid = resolve_template(req.template) or resolve_template(req.pillar_type)
    if not tid:
        raise HTTPException(status_code=422, detail=f"Choose one of the page templates: {', '.join(PAGE_TEMPLATES)}.")
    key = page_cache_key(req.prompt, tid, req.title)
    # Reading a page that was already written is free; writing a new one is a paid action.
    spend = None if get_aeo_content(user_id, "pillar", key) else _paid_or_pass(user_id, "page", "Writing the full page is part of a paid plan.")
    req = req.model_copy(update={"template": tid, "refresh": req.refresh and not _pass_only(user_id)})
    out = _cached_or_generate(
        user_id, "pillar", key, req.refresh, AeoPillarAsset,
        lambda t: AeoPillarAsset.model_validate(_drop_vendor(generate_aeo_pillar_asset(req, usage_tracker=t).model_dump())),
        log_as=("page", req.title or req.prompt),
    )
    if spend:
        starter_pass.consume(user_id, spend)
    return out


@router.post("/site-style", response_model=SiteStyleResponse, summary="Read the customer's website CSS for its brand colours and fonts")
def site_style(req: SiteStyleRequest, user_id: str = Depends(get_current_user_id)):
    _enforce_domain(user_id, req.url, req.company_name or "Company")
    out = dict(detect_site_style(req.url))
    try:
        kit = brand_svc.get_brand(user_id)
        out.update(detect_site_profile(req.url, kit))
        # The Brand kit is global: the logo saved there wins over the one found on the website.
        raw = brand_svc.load_logo(user_id, kit) if kit.get("logo_url") else None
        if raw and len(raw) <= 400_000:
            mime = "image/png" if raw[:4] == b"\x89PNG" else "image/webp" if raw[:4] == b"RIFF" else "image/jpeg"
            out["logo"] = f"data:{mime};base64,{base64.b64encode(raw).decode()}"
    except Exception as e:  # noqa: BLE001 — the style alone is still useful
        logger.info(f"[site-style] profile skipped: {e}")
    return SiteStyleResponse(**out)


@router.get("/strategy/pages", summary="Pages already written for one question (so they are still there after a reload)")
def strategy_pages(prompt: str = Query(..., min_length=3, max_length=300), user_id: str = Depends(get_current_user_id)):
    out = []
    for c in list_aeo_content(user_id):
        d = c.get("data") or {}
        if c.get("kind") != "pillar" or d.get("prompt") != prompt or not d.get("template"):
            continue            # pages written before templates existed have no template and are not listed
        try:
            out.append((c.get("updated_at", ""), AeoPillarAsset(**{**d, "cached": True})))
        except Exception:
            logger.warning(f"[aeo] skipped a saved page for user={user_id} that no longer matches the schema")
    out.sort(key=lambda x: x[0], reverse=True)
    return {"pages": [a for _, a in out]}


# ── Content Strategy: one piece of ready-to-use content per prompt ───────────────────────────────────────────────────
CONTENT_KIND = "prompt_content"
_content_locks: dict[str, threading.Lock] = {}
_content_locks_guard = threading.Lock()


def _content_lock(user_id: str) -> threading.Lock:
    # One generation at a time per account, so two quick clicks cannot go over the plan's limit.
    with _content_locks_guard:
        return _content_locks.setdefault(user_id, threading.Lock())


def _saved_contents(user_id: str) -> dict[str, dict]:
    """Content made here, keyed by the lower-cased prompt. Content from the old Content Strategy flow is not shown:
    customers generate it again in the new format."""
    made: dict[str, dict] = {}
    for c in list_aeo_content(user_id):
        d = c.get("data") or {}
        prompt = str(d.get("prompt", "")).strip()
        if prompt and c.get("kind") == CONTENT_KIND:
            made[prompt.lower()] = d
    return made


def _content_allowance(user_id: str, made: dict[str, dict], acting: bool) -> ContentAllowance:
    a = ContentAllowance(**content_allowance(user_id, [d.get("created_at", "") for d in made.values() if not d.get("by_team")]))
    if acting:
        a.can_generate = True        # our team can write content for a customer whatever their plan
    return a


def _content_limit_error(user_id: str, a: ContentAllowance) -> HTTPException:
    if a.plan == "free":
        return payment_required(user_id, "Your free plan includes content for 1 prompt. Choose a plan to create content for more prompts.")
    if a.plan == "starter_pass":
        return payment_required(user_id, f"Your Starter Pass includes content for {a.limit} prompts and they are all used. Choose a plan to create more.")
    when = datetime.fromisoformat(a.resets_on).strftime("%d %b %Y") if a.resets_on else "next month"
    if a.plan == "starter":
        return HTTPException(status_code=402, detail=f"Your Starter plan includes content for {a.limit} prompts a month. Upgrade to Growth for 15 a month, or create more from {when}.")
    return HTTPException(status_code=429, detail=f"You have used this month's content for {a.limit} prompts. You can create more from {when}.")


def _as_content(d: dict) -> Optional[AeoPromptContent]:
    try:
        return AeoPromptContent(**{**d, "cached": True})
    except Exception:  # noqa: BLE001 — an unreadable older record is skipped, not shown broken
        logger.warning(f"[aeo] skipped saved content for prompt={d.get('prompt')!r} that no longer matches the schema")
        return None


@router.get("/content", response_model=AeoPromptContentList, summary="Content already made for each prompt, and how many more this plan allows")
def prompt_contents(user_id: str = Depends(get_current_user_id), acting: bool = Depends(_acting_admin)):
    made = _saved_contents(user_id)
    items = [_as_content(d) for d in made.values()]
    return AeoPromptContentList(contents=[c for c in items if c], allowance=_content_allowance(user_id, made, acting))


@router.post("/content", response_model=AeoPromptContentResult, summary="Write the content for one prompt (once per prompt)")
def prompt_content(req: AeoPromptContentRequest, user_id: str = Depends(get_current_user_id), acting: bool = Depends(_acting_admin)):
    _enforce_domain(user_id, req.url, req.company_name)
    key = req.prompt.strip().lower()
    with _content_lock(user_id):
        made = _saved_contents(user_id)
        existing = _as_content(made[key]) if key in made else None
        if existing:
            return AeoPromptContentResult(content=existing, allowance=_content_allowance(user_id, made, acting))
        allowance = _content_allowance(user_id, made, acting)
        if not acting:
            if allowance.plan == "free":
                raise_if_lapsed(user_id)
            if not allowance.can_generate:
                raise _content_limit_error(user_id, allowance)
        try:
            content = generate_prompt_content(req, usage_tracker=TokenUsageTracker())
        except Exception as e:
            logger.error(f"[aeo] content generation failed: {e}", exc_info=True)
            raise HTTPException(status_code=502, detail="We could not write this content right now. Please try again in a minute.")
        data = {**content.model_dump(), "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "by_team": acting}
        try:
            save_aeo_content(user_id, CONTENT_KIND, req.prompt.strip(), data)
        except Exception as e:  # noqa: BLE001 — never lose a paid-for generation because the save failed
            logger.error(f"[aeo] saving content failed: {e}", exc_info=True)
        activity.log(user_id, "content", req.prompt)
        made[key] = data
        return AeoPromptContentResult(content=AeoPromptContent(**data), allowance=_content_allowance(user_id, made, acting))


class BlogDraftEdit(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=300)
    title: str = Field(..., min_length=1, max_length=300)       # identifies the draft; the title itself isn't changed
    intro: str = Field(default="", max_length=6000)
    sections: list[dict] = Field(default_factory=list, max_length=40)


@router.put("/blog-draft", summary="Save the customer's edits to one of their blog drafts")
def edit_blog_draft(req: BlogDraftEdit, user_id: str = Depends(get_current_user_id)):
    key = f"{req.prompt}|{req.title}"
    doc = get_aeo_content(user_id, "blog", key)
    if not doc:
        raise HTTPException(status_code=404, detail="Generate this blog first, then you can edit it.")
    sections = []
    for sec in req.sections:
        h = str((sec or {}).get("h") or "").strip()[:200]
        p = str((sec or {}).get("p") or "").strip()[:8000]
        if h or p:
            sections.append({"h": h, "p": p})
    intro = req.intro.strip()
    if not intro and not sections:
        raise HTTPException(status_code=422, detail="The blog can't be empty.")
    doc["intro"] = intro
    doc["sections"] = sections
    doc["edited_by_customer"] = True
    doc.pop("cached", None)
    save_aeo_content(user_id, "blog", key, doc)
    return {"ok": True, "data": doc}


def _social_key(prompt: str, limited: bool, cycle: int = 0) -> str:
    """Month 1 keeps the original key (so the team's edits stay attached); later months get their own."""
    return prompt + ("|free" if limited else "") + (f"|m{cycle}" if cycle else "")


def _adopt_team_calendar(user_id: str, key: str, limited: bool) -> None:
    """The calendar used to be one per AI prompt. If our team already edited one in the new weekly format, carry the newest into the keyword calendar."""
    try:
        docs = [c for c in list_aeo_content(user_id)
                if c["kind"] == "social" and c["data"].get("team") and bool(c["data"].get("limited")) == limited and social_shape_ok(c["data"], limited)]
        if docs:
            best = max(docs, key=lambda c: c.get("updated_at", ""))
            doc = {**best["data"], "prompt": CALENDAR_PROMPT}
            doc.pop("cached", None)
            save_aeo_content(user_id, "social", key, doc)
    except Exception as e:  # noqa: BLE001 — never block the calendar over this
        logger.info(f"[aeo] could not carry over the team's calendar: {e}")


def _calendar_locked_until(user_id: str, saved: dict, cycle: int):
    """The date a saved calendar may be created again, or None when it may be now. A calendar covers one month (4 weeks from the day the
    customer's calendar began); calendars made before this rule carry no creation date and are not locked."""
    gen = _parse_ts(saved.get("generated_at"))
    if not gen:
        return None
    try:
        start0 = datetime.strptime(str(get_aeo_state(user_id).get("calendar_start") or ""), "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError:
        start0 = None
    if start0:
        end = start0 + timedelta(days=28 * (cycle + 1))
    else:   # no start day recorded yet: the end of the calendar month it was created in
        end = (gen.replace(day=1) + timedelta(days=32)).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return end if datetime.now(timezone.utc) < end else None


@router.post("/social-posts", response_model=AeoSocialResponse, summary="A month of posters and reels for each channel, for one prompt")
def social_posts(req: AeoSocialRequest, user_id: str = Depends(get_current_user_id), acting: bool = Depends(_acting_admin)):
    _enforce_domain(user_id, req.url, req.company_name)
    limited = not is_user_paid(user_id)
    if req.cycle and not acting:    # a later month opens on its first day, not before
        try:
            opens = datetime.strptime(str(get_aeo_state(user_id).get("calendar_start") or ""), "%Y-%m-%d").replace(tzinfo=timezone.utc) + timedelta(days=28 * req.cycle)
        except ValueError:
            opens = None
        if opens and datetime.now(timezone.utc) < opens:
            raise HTTPException(status_code=409, detail=f"Month {req.cycle + 1} of your calendar can be created from {opens.strftime('%d %b %Y')}.")
    if limited and not acting and not req.refresh:
        # Whatever was created while the plan was paid stays: once the plan has lapsed (payment not made) the saved paid calendar
        # is still shown, with all its posters and reels. Nothing is removed; only making NEW content is paused.
        kept = get_aeo_content(user_id, "social", _social_key(req.prompt, False, req.cycle))
        if kept:
            try:
                return AeoSocialResponse(**{**kept, "cached": True})
            except Exception as e:  # noqa: BLE001
                logger.warning(f"[aeo] saved calendar for user={user_id} does not fit the schema: {e}")
    if limited and req.cycle:
        raise payment_required(user_id, "Later months are part of the paid plans.")
    key = _social_key(req.prompt, limited, req.cycle)
    if limited and not acting and (req.refresh or not get_aeo_content(user_id, "social", key)):
        raise_if_lapsed(user_id)        # a lapsed subscriber cannot generate a new calendar or refresh one
    if req.prompt == CALENDAR_PROMPT and not req.cycle and not get_aeo_content(user_id, "social", key):
        _adopt_team_calendar(user_id, key, limited)
    saved_cal = get_aeo_content(user_id, "social", key)
    will_build = not saved_cal or req.refresh or not social_shape_ok(saved_cal, limited)
    if will_build and not acting:
        # The calendar is built from the keywords the customer ranked (Rank Me High), so it cannot be made without them.
        if not clean_keywords(req.keywords):
            raise HTTPException(status_code=422, detail="Rank at least one keyword first. Choose the prompts you want to rank on and select Rank Me High, then create your calendar.")
        # One calendar per month: once made, it cannot be rebuilt until its month ends.
        if saved_cal and not saved_cal.get("team"):
            until = _calendar_locked_until(user_id, saved_cal, req.cycle)
            if until:
                raise HTTPException(status_code=409, detail=f"Your calendar for this month is already created. You can create a new one after {until.strftime('%d %b %Y')}.")
    res = _cached_or_generate(
        user_id, "social", key, req.refresh, AeoSocialResponse,
        lambda t: generate_aeo_social(req, usage_tracker=t, limited=limited, posters=plan_layout(user_id) if not limited else 3),
        valid=lambda d: social_shape_ok(d, limited),
    )
    # The calendar is built around keywords — the user's own, or the top 10 taken from their website
    # when they gave none. Remember them so the user can see and edit them.
    try:
        kws = clean_keywords(getattr(res, "keywords", []))
        if kws:
            st = get_aeo_state(user_id)
            if not getattr(res, "cached", False) or not (st.get("calendar_keywords") or []):
                st["calendar_keywords"] = kws
                save_aeo_state(user_id, AeoState(**st).model_dump())
    except Exception as e:  # noqa: BLE001 — never fail a generation over this
        logger.info(f"[aeo] could not remember calendar keywords: {e}")
    # A calendar that was really generated just now (not one read back from storage): tell the customer and the admins.
    if will_build and not getattr(res, "cached", False):
        try:
            from services.email_service import notify_calendar_generated
            posts = [p for items in (res.channels or {}).values() for p in items]
            def _count(kind_is_reel: bool) -> int:      # the same core item on several channels is one poster / reel
                sel = [p for p in posts if (getattr(p, "kind", "poster") == "reel") == kind_is_reel]
                cores = {getattr(p, "core", None) for p in sel if getattr(p, "core", None) is not None}
                return len(cores) if cores else len(sel)
            activity.log(user_id, "calendar", month=req.cycle + 1, posters=_count(False), reels=_count(True), again=bool(saved_cal))
            notify_calendar_generated(
                user_id=user_id, cycle=int(getattr(res, "cycle", req.cycle) or 0), keywords=clean_keywords(getattr(res, "keywords", [])),
                posters=_count(False), reels=_count(True), channels=list((res.channels or {}).keys()),
                company_name=req.company_name, domain=req.url)
        except Exception as e:  # noqa: BLE001
            logger.warning(f"[aeo] could not queue the calendar email: {e}")
    return res


class KeywordSuggestRequest(BaseModel):
    company_name: str = Field(..., min_length=1, max_length=200)
    url: str = Field(..., min_length=3, max_length=300)
    market: str = "Global"
    industry: str = "General"


@router.post("/keywords/suggest", dependencies=[Depends(paywall_guard)], summary="Top 10 keywords for this business, taken from its own website")
def keywords_suggest(req: KeywordSuggestRequest, user_id: str = Depends(get_current_user_id)):
    _enforce_domain(user_id, req.url, req.company_name)
    kws = suggest_site_keywords(req.company_name, req.url, req.market, req.industry, usage_tracker=TokenUsageTracker())
    if not kws:
        raise HTTPException(status_code=502, detail="We could not read enough from your website yet. Add your own keywords instead.")
    return {"keywords": kws}


@router.post("/keywords/site", summary="The keywords taken from the customer's own website (saved after the first read)")
def keywords_from_site(req: KeywordSuggestRequest, user_id: str = Depends(get_current_user_id)):
    """Shown on the Keywords page. Read once from the website and saved, so opening the page again is instant and free.
    Any account can read them; someone whose plan has lapsed can open saved keywords but not start a new read."""
    _enforce_domain(user_id, req.url, req.company_name)
    key = normalize_domain(req.url) or "site"
    saved = get_aeo_content(user_id, "sitekw", key)
    if saved and saved.get("keywords"):
        return {"keywords": saved["keywords"], "checked_at": saved.get("checked_at", ""), "cached": True}
    raise_if_lapsed(user_id)
    kws = suggest_site_keywords(req.company_name, req.url, req.market, req.industry, n=20, usage_tracker=TokenUsageTracker())
    if not kws:
        raise HTTPException(status_code=502, detail="We could not read enough from your website yet. Please try again in a few minutes.")
    checked = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    try:
        save_aeo_content(user_id, "sitekw", key, {"keywords": kws, "checked_at": checked})
    except Exception as e:  # noqa: BLE001 — still show them
        logger.error(f"[aeo] saving site keywords failed: {e}", exc_info=True)
    return {"keywords": kws, "checked_at": checked, "cached": False}


# ── Brand kit: logo + contact details printed on every generated image / Short ────────────────
def _login_email(user_id: str) -> str:
    """The email the person signs in with ("" if unknown). Used when the website shows no email address."""
    try:
        return brand_svc.clean_email((get_registered_user(user_id) or {}).get("email", ""))
    except Exception as e:  # noqa: BLE001 - a missing/odd address must never break the brand kit
        logger.info(f"[aeo] login email unavailable for {user_id}: {e}")
        return ""


def _brand_view(user_id: str) -> dict:
    b = brand_svc.get_brand(user_id)
    if not str(b.get("email") or "").strip():
        mail = _login_email(user_id)       # no email on the kit (or on the website): show, and keep, the logged-in one
        if mail:
            b = brand_svc.save_brand(user_id, email=mail) or {**b, "email": mail}
    missing = brand_svc.missing_fields(b)
    view = {k: b.get(k, "") for k in ("phone", "email", "website", "address", "about")}
    view.update(logo_url=b.get("logo_url", ""), business=b.get("business") or {}, socials=b.get("socials") or {}, detected=bool(b.get("detected_at")))
    view["logo_view_url"] = (signed_view_url(b["logo_url"], user_id) if b.get("logo_url") else "") or ""
    return {"brand": view, "missing": missing, "complete": not missing}


@router.get("/brand", summary="The saved logo + contact details, and what is still missing")
def get_brand_kit(user_id: str = Depends(get_current_user_id)):
    return _brand_view(user_id)


class BrandUpdate(BaseModel):
    phone: str = Field(default="", max_length=40)              # optional; an empty one removes the saved number
    email: str = Field(default="", max_length=120)
    website: str = Field(default="", max_length=140)
    address: str = Field(default="", max_length=200)
    about: str | None = Field(default=None, max_length=600)     # what the business does, in the owner's words (None = leave as is)


@router.put("/brand", summary="Save the contact details printed on every generated image")
def put_brand_kit(req: BrandUpdate, user_id: str = Depends(get_current_user_id)):
    try:
        fields = dict(
            phone=brand_svc.clean_phone(req.phone) if req.phone.strip() else "", email=brand_svc.clean_email(req.email),
            website=brand_svc.clean_website(req.website), address=" ".join(req.address.split())[:200],
        )
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    if req.about is not None:
        fields["about"] = " ".join(req.about.split())[:600]
    brand_svc.save_brand(user_id, **fields)
    return _brand_view(user_id)


def _store_logo(user_id: str, data: bytes) -> None:
    ok, msg, _ = validate_logo(data)
    if not ok:
        raise HTTPException(status_code=422, detail=msg)
    try:
        url = upload_image(normalise_logo(data), "logo.png", user_id)
    except MediaUploadError as e:
        raise HTTPException(status_code=502, detail=str(e))
    brand_svc.save_brand(user_id, logo_url=url)


@router.post("/brand/logo", summary="Upload the company logo")
async def upload_brand_logo(file: UploadFile = File(...), user_id: str = Depends(get_current_user_id)):
    data = await file.read()
    if not data or len(data) > 8_000_000:
        raise HTTPException(status_code=422, detail="Choose a logo image under 8 MB (PNG, JPG or WebP).")
    _store_logo(user_id, data)
    return _brand_view(user_id)


class BrandDetectRequest(BaseModel):
    url: str = Field(..., min_length=3, max_length=300)
    company_name: str = Field(default="", max_length=200)


@router.post("/brand/detect", summary="Read the company website for phone, email, address, social links and a logo")
def detect_brand(req: BrandDetectRequest, user_id: str = Depends(get_current_user_id)):
    _enforce_domain(user_id, req.url, req.company_name or "Company")
    found = analyse_site(req.url)
    cur = brand_svc.get_brand(user_id)
    fill: dict = {}
    # Fill in only what the customer has not already entered themselves.
    if not str(cur.get("phone") or "").strip() and found["phones"]:
        try:
            fill["phone"] = brand_svc.clean_phone(found["phones"][0])
        except ValueError:
            pass
    if not str(cur.get("email") or "").strip():
        mail = found["emails"][0] if found["emails"] else _login_email(user_id)    # the website's, else the logged-in email
        if mail:
            fill["email"] = mail
    if not str(cur.get("website") or "").strip():
        try:
            fill["website"] = brand_svc.clean_website(req.url)
        except ValueError:
            pass
    if not str(cur.get("address") or "").strip() and found["address"]:
        fill["address"] = found["address"][:200]
    brand_svc.save_brand(
        user_id, business={"title": found["title"], "description": found["description"]}, socials=found["socials"],
        detected_at=datetime.now(timezone.utc).isoformat(timespec="seconds"), **fill,
    )
    # Link the channels we found on the website, unless the customer already linked that channel themselves.
    st = get_aeo_state(user_id)
    links = dict(st.get("social_links") or {})
    added = []
    for found_key, ch_id in (("facebook", "fb"), ("instagram", "ig"), ("linkedin", "li"), ("youtube", "yt"), ("google_business", "gbp")):
        if found.get("socials", {}).get(found_key) and not links.get(ch_id):
            try:
                links[ch_id] = normalise_social_link(ch_id, found["socials"][found_key])
                added.append(ch_id)
            except ValueError:
                pass
    if added:
        st["social_links"] = links
        save_aeo_state(user_id, AeoState(**st).model_dump())
    # Use the logo found on the website straight away (first candidate that downloads and is a usable image), unless one is already saved.
    logo_taken = False
    usable: list[tuple[str, bytes]] = []
    for cand in found.get("logo_candidates") or []:     # keep only images that are big enough to use (not 16px favicons)
        try:
            r = _safe_get(cand, timeout=8.0)
            if r.ok and r.headers.get("content-type", "").lower().startswith("image/") and r.content and validate_logo(r.content)[0]:
                usable.append((cand, r.content))
        except Exception as e:  # noqa: BLE001 - skip this candidate
            logger.info(f"[aeo] site logo candidate skipped ({cand}): {e}")
    found["logo_candidates"] = [c for c, _ in usable]
    if usable and not str(cur.get("logo_url") or "").strip():
        try:
            _store_logo(user_id, usable[0][1])
            logo_taken = True
        except HTTPException as e:
            logger.info(f"[aeo] site logo could not be saved: {e.detail}")
    out = _brand_view(user_id)
    out["logo_from_site"] = logo_taken
    out["found"] = {k: found[k] for k in ("phones", "emails", "address", "socials", "logo_candidates", "pages_read")}
    out["filled"] = sorted(fill)
    out["social_links"] = links
    return out


class BrandLogoFromSite(BaseModel):
    image_url: str = Field(..., min_length=8, max_length=600)


@router.post("/brand/logo-from-site", summary="Use a logo found on the company website")
def logo_from_site(req: BrandLogoFromSite, user_id: str = Depends(get_current_user_id)):
    try:
        r = _safe_get(req.image_url, timeout=8.0)
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=422, detail="We could not download that logo. Upload it instead.")
    if not r.ok or not (r.headers.get("content-type", "").lower().startswith("image/")):
        raise HTTPException(status_code=422, detail="That link is not an image. Upload your logo instead.")
    _store_logo(user_id, r.content)
    return _brand_view(user_id)


class SocialPostEdit(BaseModel):
    prompt: str = Field(..., min_length=3, max_length=300)
    channel: str = Field(..., pattern=r"^(fb|ig|li|yt|gbp)$")
    index: int = Field(..., ge=0)       # no upper cap: Scale calendars hold 40 posts per channel; a missing index gets a 404 below
    cycle: int = Field(default=0, ge=0, le=23)
    post: dict


class TranslatePostRequest(BaseModel):
    language: str = Field(..., min_length=2, max_length=40)
    fields: dict[str, str] = Field(..., description="The post's text, cta, tags, title, heading, subheading (any of them)")


@router.get("/languages", summary="The languages posters, reels, captions and blogs can be made in")
def content_languages(user_id: str = Depends(get_current_user_id)):
    from core.languages import options
    return {"languages": options()}


@router.post("/translate-post", dependencies=[Depends(paywall_guard)], summary="The wording of one post in another language (the saved calendar is not changed)")
def translate_post(req: TranslatePostRequest, user_id: str = Depends(get_current_user_id)):
    """Used when a customer picks a language for posters and reels: the caption, call to action, hashtags and the words that go on the
    poster or reel are written in that language first, so the poster, the reel and the text that is posted with them all match.
    Nothing is saved to the calendar here: the customer's original wording stays as it was."""
    import json as _json
    from core.languages import is_english, name_of
    from services.bedrock_service import _converse, _parse_json
    src = {k: v.strip()[:3000] for k, v in req.fields.items() if k in ("text", "cta", "tags", "title", "heading", "subheading") and v and v.strip()}
    if not src or is_english(req.language):
        return {"fields": src, "language": "en" if is_english(req.language) else req.language}
    prompt = f"""Rewrite this social media post in {name_of(req.language)}. Write it the way a native speaker would post it, not word for word.
Keep the company name, brand names, web addresses, phone numbers, emails and numbers exactly as they are. Keep the meaning, the offer and the call to action.
"tags" are hashtags: keep them as hashtags separated by spaces (no spaces inside one), written in {name_of(req.language)} where that is natural. Do not add anything that is not in the original.
Return ONE JSON object with exactly the same keys and nothing else.

{_json.dumps(src, ensure_ascii=False)}"""
    try:
        data = _parse_json(_converse("You translate marketing posts for small businesses. Reply with valid JSON only.", prompt, max_tokens=1800))
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[aeo] translate-post failed for user={user_id}: {e}")
        raise HTTPException(status_code=502, detail="Could not write this post in that language right now. Please try again.")
    out = {k: str(data.get(k) or "").strip() for k in src}
    if not all(out.get(k) for k in src):
        raise HTTPException(status_code=502, detail="Could not write this post in that language right now. Please try again.")
    return {"fields": out, "language": req.language}


@router.put("/social-post", summary="Customer edits one post (caption, hashtags, call to action, image brief…)")
def edit_social_post(req: SocialPostEdit, user_id: str = Depends(get_current_user_id)):
    key = _social_key(req.prompt, not is_user_paid(user_id), req.cycle)
    doc = get_aeo_content(user_id, "social", key)
    if not doc and not is_user_paid(user_id):       # a lapsed account still owns the calendar made while it was paid
        key = _social_key(req.prompt, False, req.cycle)
        doc = get_aeo_content(user_id, "social", key)
    if not doc:
        raise HTTPException(status_code=404, detail="Create the calendar for this prompt first.")
    posts = (doc.get("channels") or {}).get(req.channel) or []
    if req.index >= len(posts):
        raise HTTPException(status_code=404, detail="That post no longer exists.")
    cur = dict(posts[req.index])
    for k, n in (("text", 3000), ("cta", 200), ("tags", 400), ("visual", 800), ("title", 200), ("duration", 20)):
        if k in req.post:
            cur[k] = str(req.post.get(k) or "")[:n]
    if not str(cur.get("text", "")).strip():
        raise HTTPException(status_code=422, detail="The post text can't be empty.")
    posts[req.index] = cur
    doc["channels"][req.channel] = posts
    doc.pop("cached", None)
    save_aeo_content(user_id, "social", key, doc)
    return {"ok": True, "post": cur}


# ── YouTube Shorts: generate a vertical video, or upload your own ───────────────────────────
class ShortRequest(BaseModel):
    title: str = Field(default="", max_length=200)
    text: str = Field(default="", max_length=3000)
    visual: str = Field(default="", max_length=900)
    company_name: str = Field(default="", max_length=200)
    industry: str = Field(default="", max_length=120)
    keywords: list[str] = Field(default_factory=list, max_length=20)
    # Optional: up to 5 of the customer's own photos (links from POST /aeo/photos) become the scenes. None = scenes are generated.
    photo_urls: list[str] = Field(default_factory=list, max_length=5)
    # Optional text shown on every scene of the video (drawn by the server, spelled exactly as typed).
    heading: str = Field(default="", max_length=80)
    subheading: str = Field(default="", max_length=160)
    day_date: str = Field(default="", max_length=60)        # the calendar day this reel is for ("aeo-YYYY-MM-DD-yt"): reels are limited per week by plan
    voice: str = Field(default="", max_length=60)
    music: bool = True
    language: str = Field(default="", max_length=40)       # the language of the voiceover and subtitles (code or name); empty = English


@router.get("/reel-options", summary="Whether reels get a voiceover, and the voices to choose from")
def reel_options(user_id: str = Depends(get_current_user_id)):
    from services import reels_engine
    return {
        "voiceover": reels_engine.configured(),
        "voices": [{"id": vid, "label": label} for vid, label in reels_engine.VOICES.items()],
        "default_voice": reels_engine.DEFAULT_VOICE,
    }


@router.post("/photos", summary="Upload one of your own photos to build an image or a reel from (JPG, PNG or WebP)")
async def upload_photo(file: UploadFile = File(...), user_id: str = Depends(get_current_user_id)):
    from services.photo_service import MAX_PHOTO_BYTES, PhotoError, store_photo
    data = await file.read(MAX_PHOTO_BYTES + 1)
    try:
        return store_photo(data, user_id)
    except PhotoError as e:
        raise HTTPException(status_code=422, detail=str(e))


@router.post("/short-video", dependencies=[Depends(paywall_guard)], summary="Start creating a YouTube Short (vertical video) for a post; poll GET /short-video/{job_id}")
def start_short(req: ShortRequest, background: BackgroundTasks, user_id: str = Depends(get_current_user_id), acting: bool = Depends(_acting_admin)):
    from services import poster_weeks
    calendar_reel = str(req.day_date).startswith("aeo-")
    if calendar_reel:
        poster_weeks.check_reel(user_id, req.day_date, acting)      # the plan's reels per week (Starter 2 a month, Growth 2, Scale 3 a week)
    params = req.model_dump()
    params["keywords"] = clean_keywords(params.get("keywords"))
    # Check the photos belong to this customer now, so a bad link fails straight away instead of inside the background job.
    from services.photo_service import PhotoError, load_photos
    try:
        load_photos(params.get("photo_urls"), user_id)
    except PhotoError as e:
        raise HTTPException(status_code=422, detail=str(e))
    job_id = short_jobs.start_job(user_id, params)          # 422 when the logo is missing
    on_done = (lambda _done: poster_weeks.record_reel(user_id, req.day_date, acting)) if calendar_reel else None
    background.add_task(short_jobs.run_job, user_id, job_id, params, on_done)
    return {"job_id": job_id, "status": "running"}


@router.get("/short-video/{job_id}", summary="Progress of a Short being created")
def short_status(job_id: str, user_id: str = Depends(get_current_user_id)):
    if not job_id.isalnum() or len(job_id) > 64:
        raise HTTPException(status_code=422, detail="Bad job id")
    return short_jobs.job_status(user_id, job_id)


@router.post("/short-upload", summary="Upload your own YouTube Short (vertical or square video, up to 3 minutes)")
async def upload_short(file: UploadFile = File(...), user_id: str = Depends(get_current_user_id)):
    data = await file.read()
    try:
        info = check_uploaded_short(data)
        video = to_mp4(data)
        video_url = upload_video(video, user_id)
        thumb_url = upload_image(info["thumbnail"], "short-thumb.jpg", user_id)
    except ShortError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except MediaUploadError as e:
        raise HTTPException(status_code=502, detail=str(e))
    activity.log(user_id, "upload", media="reel")
    return {
        "video_url": video_url, "thumb_url": thumb_url, "duration": round(info["duration"], 1),
        "video_view_url": signed_view_url(video_url, user_id) or video_url,
        "thumb_view_url": signed_view_url(thumb_url, user_id) or thumb_url,
    }


# ── Website checks ───────────────────────────────────────────────────────────
@router.post("/site-checks", response_model=SiteChecksResponse, summary="Real checks of your own website")
def site_checks(req: SiteChecksRequest, user_id: str = Depends(get_current_user_id)):
    # Only the user's own (locked) domain can be checked — this endpoint fetches
    # a URL on the server's behalf, so it must not work as a general-purpose fetcher.
    lock = get_user_domain_lock(user_id)
    wanted = normalize_domain(req.url)
    if lock and wanted and lock.get("domain") != wanted:
        raise HTTPException(status_code=403, detail=f"You can only check your own website ({lock.get('domain')}).")
    if not lock:
        raise HTTPException(status_code=409, detail="Run an analysis for your website first, then checks become available.")
    return run_site_checks(req.url)


# ── Saved dashboard state ────────────────────────────────────────────────────
def _clean_str_list(values: list[str], limit: int, max_len: int = 300) -> list[str]:
    out, seen = [], set()
    for v in values:
        v = (v or "").strip()[:max_len]
        if v and v.lower() not in seen:
            seen.add(v.lower())
            out.append(v)
    return out[:limit]


@router.get("/whoami", summary="Whose data the server will use for this request (lets an admin's customer view prove it is acting as the customer)")
def whoami(real: str = Depends(get_real_user_id), current: str = Depends(get_current_user_id)):
    return {"signed_in_as": real, "working_on": current, "acting": owner_of(current) != real}


@router.get("/state", response_model=AeoState, summary="Saved custom prompts/competitors, selection, links and approvals")
def read_state(user_id: str = Depends(get_current_user_id)):
    return AeoState(**get_aeo_state(user_id))


@router.put("/state", response_model=AeoState, summary="Replace any subset of the saved dashboard state")
def write_state(patch: AeoStatePatch, user_id: str = Depends(get_current_user_id)):
    state = get_aeo_state(user_id)
    changes = patch.model_dump(exclude_none=True)
    if "custom_prompts" in changes:
        changes["custom_prompts"] = _clean_str_list(changes["custom_prompts"], 50, 200)
    if "selected_prompts" in changes:
        changes["selected_prompts"] = _clean_str_list(changes["selected_prompts"], starter_pass.PASS_LIMITS["prompts"] if starter_pass.active_pass(user_id) else 20)
    if "custom_competitors" in changes:
        comps = []
        for c in changes["custom_competitors"]:
            name = str((c or {}).get("name", "")).strip()[:120]
            if name:
                comps.append({"name": name, "domain": str((c or {}).get("domain", "")).strip()[:120]})
        # The plan limits how many can be ADDED. Ones already saved are never dropped, even after a plan change.
        changes["custom_competitors"] = comps[:max(competitor_limit(user_id) or 25, len(state.get("custom_competitors") or []))]
    if "calendar_keywords" in changes:
        changes["calendar_keywords"] = clean_keywords(changes["calendar_keywords"], 20)
    if "custom_blog_topics" in changes:
        seen, topics = set(), []
        for t in changes["custom_blog_topics"]:
            prompt = str((t or {}).get("prompt", "")).strip()[:300]
            title = " ".join(str((t or {}).get("title", "")).split())[:200]
            if not prompt or len(title) < 3 or (prompt.lower(), title.lower()) in seen:
                continue
            seen.add((prompt.lower(), title.lower()))
            topics.append({"prompt": prompt, "title": title, "type": str((t or {}).get("type") or "Blog").strip()[:30] or "Blog"})
        changes["custom_blog_topics"] = topics[:100]
    if "company_photos" in changes:
        seen, photos = set(), []
        for ph in changes["company_photos"] or []:
            url = str((ph or {}).get("url", "")).strip()[:600]
            if url and url not in seen:
                seen.add(url)
                photos.append({"url": url, "name": str((ph or {}).get("name", "")).strip()[:80]})
        changes["company_photos"] = photos[:12]
    if "calendar_start" in changes:
        cs = str(changes["calendar_start"] or "").strip()
        try:
            date.fromisoformat(cs)
        except ValueError:
            cs = ""
        # Once month 1 has started the date is fixed — later months are counted from it.
        changes["calendar_start"] = state.get("calendar_start") or cs
    if "hidden_prompts" in changes:
        changes["hidden_prompts"] = _clean_str_list(changes["hidden_prompts"], 80, 200)
    if "hidden_competitors" in changes:
        changes["hidden_competitors"] = _clean_str_list(changes["hidden_competitors"], 60, 120)
    for key in ("blog_state", "post_state"):
        if key in changes:
            # Only the few fields the UI uses, with bounded sizes — this is user-writable storage.
            allowed = {"drafted": bool, "approved": bool, "pending": bool, "words": int, "img": str, "v": int, "published": bool, "pub_at": str, "vid": str, "vthumb": str,
                       # Scheduling details of a calendar post: kept, so the date and time chosen with "Schedule post" are not wiped on the next save.
                       "sched_id": str, "sched_at": str, "needs_reconnect": bool, "conn_warning": str,
                       "tr": dict}      # tr: the post's wording in the language chosen for posters and reels (the calendar's own text is never replaced)
            cleaned = {}
            for k, v in list(changes[key].items())[:2000]:
                if isinstance(v, dict):
                    cleaned[str(k)[:420]] = {f: v[f] for f, t in allowed.items() if f in v and isinstance(v[f], t) and (f not in ("img", "vid", "vthumb") or len(v[f]) <= 600) and (f not in ("pub_at", "sched_at", "sched_id") or len(v[f]) <= 64) and (f != "conn_warning" or len(v[f]) <= 300)}
            for k, v in cleaned.items():
                if "tr" in v:
                    t = v["tr"]
                    fl = t.get("fields") if isinstance(t, dict) else None
                    if isinstance(fl, dict) and isinstance(t.get("lang"), str) and t["lang"] and len(t["lang"]) <= 40:
                        v["tr"] = {"lang": t["lang"], "fields": {f: str(x)[:3000] for f, x in fl.items()
                                                                  if f in ("text", "cta", "tags", "title", "heading", "subheading") and isinstance(x, str)}}
                    else:
                        v.pop("tr")
            # A picture or video that is new or changed must live in THIS account's own upload folder: another customer's file is refused
            # (a screen that kept running for a different customer must not be able to hand its pictures to this one). Ones already saved
            # are left alone. An Agency's extra domains use ids like <main id>::ws2, so the check is on the main id.
            existing = state.get(key) or {}
            owner = user_id.split("::")[0]
            for k, v in cleaned.items():
                before = existing.get(k) or {}
                for f in ("img", "vid", "vthumb"):
                    url = v.get(f) or ""
                    if url and url != before.get(f) and "/uploads/" in url:
                        folder = url.split("/uploads/", 1)[1].split("/", 1)[0]
                        if not folder.startswith(owner):
                            v.pop(f)
            # Fields owned by our team can't be set (or wiped) from the user's side.
            for k, v in existing.items():
                if not isinstance(v, dict):
                    continue
                if v.get("team") or v.get("by") or v.get("cd"):
                    cleaned.setdefault(k, {})
                    for f in ("team", "by", "at", "cd", "cu", "cv"):
                        if f in v:
                            cleaned[k][f] = v[f]
                # A screen that was open before our team changed an image must not put the old one back.
                if isinstance(v.get("v"), int) and k in cleaned and int(cleaned[k].get("v") or 0) < v["v"]:
                    cleaned[k]["v"] = v["v"]
                    for f in ("img", "vid", "vthumb"):
                        if f in v:
                            cleaned[k][f] = v[f]
                        else:
                            cleaned[k].pop(f, None)
            changes[key] = cleaned
    state.update(changes)
    try:
        return AeoState(**save_aeo_state(user_id, AeoState(**state).model_dump()))
    except AeoStateTooLargeError as e:
        raise HTTPException(status_code=413, detail=str(e))


@router.put("/social-links", response_model=AeoState, summary="Manually link a social channel")
def link_social(req: SocialLinkRequest, user_id: str = Depends(get_current_user_id)):
    try:
        link = normalise_social_link(req.platform, req.url)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    state = get_aeo_state(user_id)
    state["social_links"] = {**state.get("social_links", {}), req.platform: link}
    return AeoState(**save_aeo_state(user_id, state))


@router.delete("/social-links/{platform}", response_model=AeoState, summary="Remove a manually linked social channel")
def unlink_social(platform: str, user_id: str = Depends(get_current_user_id)):
    state = get_aeo_state(user_id)
    state["social_links"] = {k: v for k, v in state.get("social_links", {}).items() if k != platform}
    return AeoState(**save_aeo_state(user_id, state))


@router.post("/image-url", summary="Signed, viewable link for an image this user uploaded or generated")
async def image_url(body: dict, user_id: str = Depends(get_current_user_id)):
    from services.media_upload_service import signed_view_url
    url = str((body or {}).get("url") or "")[:600]
    signed = signed_view_url(url, user_id)
    if not signed:
        raise HTTPException(status_code=404, detail="Image not found")
    return {"url": signed}


@router.post("/image-download", summary="Download an image this user uploaded or generated")
def image_download(body: dict, user_id: str = Depends(get_current_user_id)):
    from services.media_upload_service import read_user_image
    url = str((body or {}).get("url") or "")[:600]
    try:
        got = read_user_image(url, user_id)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Could not read the image: {e}")
    if not got:
        raise HTTPException(status_code=404, detail="Image not found")
    data, ctype, name = got
    return Response(content=data, media_type=ctype, headers={"Content-Disposition": f'attachment; filename="{name}"'})


_PROXY_MAX_BYTES = 15 * 1024 * 1024


def _public_https_url(url: str) -> bool:
    """True only for an https URL whose host resolves to public addresses (blocks internal/metadata endpoints)."""
    import ipaddress
    import socket
    from urllib.parse import urlparse
    try:
        u = urlparse(url)
        if u.scheme != "https" or not u.hostname or (u.port not in (None, 443)):
            return False
        infos = socket.getaddrinfo(u.hostname, 443, proto=socket.IPPROTO_TCP)
        return bool(infos) and all(ipaddress.ip_address(i[4][0]).is_global for i in infos)
    except Exception:  # noqa: BLE001
        return False


@router.post("/image-proxy", summary="Fetch a public image (e.g. a poster hosted elsewhere) so the browser can put it in an export")
def image_proxy(body: dict, user_id: str = Depends(get_current_user_id)):
    import requests
    url = str((body or {}).get("url") or "").strip()[:2000]
    for _ in range(4):                                   # follow a few redirects, checking every hop
        if not _public_https_url(url):
            raise HTTPException(status_code=400, detail="That image address cannot be fetched.")
        try:
            r = requests.get(url, timeout=15, stream=True, allow_redirects=False, headers={"User-Agent": "AEO-APP image fetch"})
        except requests.RequestException as e:
            raise HTTPException(status_code=502, detail=f"Could not fetch the image: {e.__class__.__name__}")
        if r.is_redirect and r.headers.get("Location"):
            from urllib.parse import urljoin
            url = urljoin(url, r.headers["Location"]); r.close(); continue
        break
    else:
        raise HTTPException(status_code=502, detail="Too many redirects.")
    if r.status_code != 200:
        r.close(); raise HTTPException(status_code=404, detail="Image not found")
    ctype = (r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
    if not ctype.startswith("image/"):
        r.close(); raise HTTPException(status_code=415, detail="That address is not an image.")
    data = b""
    for chunk in r.iter_content(65536):
        data += chunk
        if len(data) > _PROXY_MAX_BYTES:
            r.close(); raise HTTPException(status_code=413, detail="The image is too large.")
    return Response(content=data, media_type=ctype)


@router.get("/team-index", summary="Which prompts have content our team created or edited for this customer")
def team_index(user_id: str = Depends(get_current_user_id)):
    out = {"blogs": [], "social": [], "strategy": []}
    for c in list_aeo_content(user_id):
        d = c["data"]
        if not d.get("team") and not (c["kind"] == "strategy" and d.get("team")):
            continue
        if c["kind"] == "blog":
            out["blogs"].append({"prompt": d.get("prompt", ""), "title": d.get("title", ""), "type": d.get("type", "Blog"), "team": d.get("team", "")})
        elif c["kind"] in ("social", "strategy"):
            out[c["kind"]].append(d.get("prompt", ""))
    return out


def _uniq(items: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for t in items:
        t = str(t or "").strip()
        if t and t.lower() not in seen:
            seen.add(t.lower())
            out.append(t)
    return out


@router.get("/content-status", response_model=AeoContentStatus,
            summary="What has already been generated for this customer (content plans, blogs, pages, calendars). Never generates.")
def content_status(user_id: str = Depends(get_current_user_id)):
    """Read-only. Worked out from the content already saved, so customers who made content before this
    existed are counted too, and nothing is written."""
    plans, previews, calendars, seo = [], [], [], []
    blogs = pages = 0
    for c in list_aeo_content(user_id):
        d, kind = c.get("data") or {}, c.get("kind", "")
        prompt = str(d.get("prompt", "")).strip()
        # "Content ready" must match the Content Strategy tab, which shows only content made in the new format
        if kind == "strategy" and prompt and d.get("limited"):
            previews.append(prompt)
        elif kind == CONTENT_KIND and prompt:
            plans.append(prompt)
        elif kind == "social" and prompt and not d.get("limited"):
            calendars.append(prompt)
        elif kind == "blog":
            blogs += 1
        elif kind in ("pillar", "seopage", "seocontent"):
            pages += 1
        elif kind == "seo":
            seo.append(str(d.get("keyword", "")).strip())
    plans = _uniq(plans)
    have = {p.lower() for p in plans}
    return AeoContentStatus(
        content_plans=plans,
        content_plan_previews=[p for p in _uniq(previews) if p.lower() not in have],
        social_calendars=_uniq(calendars),
        blogs=blogs,
        pages=pages,
        seo_keywords=_uniq(seo),
    )
