"""
main.py — APAC SEO Intelligence API v4
AWS Bedrock + Cognito + DynamoDB
"""
import os
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from dotenv import load_dotenv

load_dotenv(dotenv_path=Path(__file__).with_name(".env"))

print("CURRENT DIR:", os.getcwd())

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO"),
    format="%(asctime)s  %(levelname)-8s  %(name)s  %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Warn about missing Cognito config
    for var in ("COGNITO_USER_POOL_ID", "COGNITO_CLIENT_ID"):
        if not os.getenv(var):
            logger.warning(f"[startup] {var} not set — auth endpoints will fail")

    # Warn about missing AWS config — single MOVERSLY AWS account for every
    # service now (Bedrock, Cognito, DynamoDB, S3), no more per-service
    # cross-account STS hop.
    if not os.getenv("MOVERSLY_AWS_ACCESS_KEY_ID") and not os.getenv("DYNAMODB_ENDPOINT_URL"):
        logger.warning(
            "[startup] MOVERSLY_AWS_ACCESS_KEY_ID / MOVERSLY_AWS_SECRET_ACCESS_KEY not set — "
            "relying on IAM role (correct for EC2/ECS/Lambda; set creds for local dev)"
        )

    from services.email_service import log_startup_status as _log_mail_status
    _log_mail_status()

    # Payments: without this secret every Airwallex webhook is rejected (401) — card-saved / consent events never land.
    if not os.getenv("AIRWALLEX_WEBHOOK_SECRET"):
        logger.error("[startup] AIRWALLEX_WEBHOOK_SECRET is not set — every Airwallex webhook will be rejected. "
                     "Copy the secret of the LIVE webhook for /api/v1/payment/webhook from the Airwallex dashboard.")

    # Insights page: website speed tests use Google PageSpeed Insights (free, needs a key).
    if not os.getenv("PAGESPEED_API_KEY"):
        logger.warning("[startup] PAGESPEED_API_KEY not set — website speed tests on the Insights page will fail")
    if not os.getenv("GOOGLE_MAPS_API_KEY"):
        logger.warning("[startup] GOOGLE_MAPS_API_KEY not set — the country search on sign-up will fail")

    # Auto-create DynamoDB tables in local dev mode — analyses table AND
    # the separate payments table (db/payments_dynamo.py).
    if os.getenv("DYNAMODB_ENDPOINT_URL"):
        logger.info(f"[startup] Local DynamoDB at {os.getenv('DYNAMODB_ENDPOINT_URL')}")
        from db import create_table_if_not_exists, create_payments_table_if_not_exists
        create_table_if_not_exists()
        create_payments_table_if_not_exists()

    # Log active model and architecture
    model = os.getenv("BEDROCK_MODEL_ID", "us.amazon.nova-pro-v1:0")
    logger.info(f"[startup] Bedrock model: {model}")
    # Background job for scheduled social posts (Facebook + Instagram — see
    # services/social_publish/scheduler.py for why this exists at all:
    # Instagram's API has no native "post later" parameter, so something
    # has to hold the post and trigger it at the right time. Runs
    # in-process via APScheduler rather than requiring separate cron/
    # EventBridge infrastructure — fine as long as this app runs as a
    # persistent process (not a per-request serverless invocation, which
    # would spin up a fresh scheduler on every request and never let a job
    # actually fire between requests).
    from apscheduler.schedulers.asyncio import AsyncIOScheduler
    from services.social_publish.scheduler import process_due_scheduled_posts

    async def _run_due_posts_job():
        # Posting makes slow network calls; run it in a worker thread so the API stays responsive while it works.
        import asyncio
        try:
            count = await asyncio.to_thread(process_due_scheduled_posts)
            if count:
                logger.info(f"[scheduler] processed {count} due scheduled post(s)")
        except Exception as e:
            logger.error(f"[scheduler] job run failed: {e}", exc_info=True)

    scheduler = AsyncIOScheduler()
    poll_seconds = int(os.getenv("SCHEDULED_POSTS_POLL_SECONDS", "60"))
    scheduler.add_job(_run_due_posts_job, "interval", seconds=poll_seconds, id="process_due_scheduled_posts", max_instances=1, coalesce=True)

    # Keeps social connections healthy: refreshes tokens that are about to expire, and re-checks any connection that
    # is flagged "Reconnect" or has recent failures — clearing flags that were false alarms. Only the platform itself
    # saying a token is invalid can flag a connection. First run shortly after start-up, then periodically.
    from datetime import datetime as _dt, timedelta as _td, timezone as _tz
    from services.social_publish.connection_health import run_connection_maintenance

    async def _run_connection_maintenance_job():
        import asyncio
        try:
            await asyncio.to_thread(run_connection_maintenance)
        except Exception as e:
            logger.error(f"[connection-health] job run failed: {e}", exc_info=True)

    scheduler.add_job(
        _run_connection_maintenance_job, "interval", minutes=int(os.getenv("CONNECTION_MAINTENANCE_MINUTES", "180")),
        id="social_connection_maintenance", max_instances=1, coalesce=True,
        next_run_time=_dt.now(_tz.utc) + _td(seconds=60),
    )

    # Automatic subscription renewal — see services/subscription_renewal_scheduler.py
    # for the full mechanism (Airwallex merchant-initiated charges against
    # a saved, verified PaymentConsent, using the Product Catalog for
    # pricing). Runs far less often than the social-posts job above on
    # purpose: charging a card is a much higher-stakes operation than
    # posting a scheduled photo, and the actual renewal window this checks
    # against is 24 hours wide, so polling every minute would just be
    # redundant load for no benefit.
    from services.subscription_renewal_scheduler import process_due_renewals

    def _run_renewals_job():
        try:
            count = process_due_renewals()
            if count:
                logger.info(f"[scheduler] processed {count} subscription renewal(s)")
        except Exception as e:
            logger.error(f"[scheduler] renewal job run failed: {e}", exc_info=True)

    renewal_poll_seconds = int(os.getenv("RENEWAL_POLL_SECONDS", str(60 * 60)))  # hourly by default
    scheduler.add_job(_run_renewals_job, "interval", seconds=renewal_poll_seconds, id="process_due_renewals")

    scheduler.start()
    logger.info(f"[startup] Scheduled-posts background job running every {poll_seconds}s")
    logger.info(f"[startup] Subscription renewal background job running every {renewal_poll_seconds}s")

    logger.info("[startup] Anti-hallucination: knowledge-declaration pipeline (no external search APIs)")
    logger.info("[startup] APAC SEO Intelligence API v4 ready")
    yield
    scheduler.shutdown(wait=False)
    logger.info("[shutdown] Goodbye")


app = FastAPI(
    title="APAC SEO Intelligence API",
    description="""
AI-powered SEO competitive intelligence — **AWS Bedrock · Cognito · DynamoDB**.

## Authentication
All SEO and history endpoints require a valid Cognito access token.

```
1. POST /api/v1/auth/signup      → register, get OTP by email
2. POST /api/v1/auth/verify      → confirm OTP → account activated
3. POST /api/v1/auth/login       → returns access_token + refresh_token
4. Use: Authorization: Bearer <access_token> on all other requests
5. POST /api/v1/auth/refresh     → renew access_token without password
```

## SEO Analysis (requires auth — free-preview partial results for unpaid users)
```
POST /api/v1/seo/competitors
POST /api/v1/seo/keywords
POST /api/v1/seo/profile
POST /api/v1/seo/domain-authority
POST /api/v1/seo/full-report
POST /api/v1/seo/content-strategy   — keyword → competitor → content strategy generator
POST /api/v1/seo/content-strategy/stream — same, streamed via SSE
```
None of these require payment to call. Unpaid users get a real but partial
result — a couple of real rows per table (or, for content-strategy, one
fully-generated keyword), with the rest returned as zero-Bedrock-cost locked
placeholder rows/items (`locked: true`) padded back up to the normal display
count. Paid users get every row/item unlocked. See services/bedrock_service.py's
free-preview row limits and services/social_service.py's day limits.

## Social Media Content (requires auth — same free-preview behaviour)
```
POST /api/v1/social/relocation-calendar         — relocation content calendar for a date range (blocking)
POST /api/v1/social/relocation-calendar/stream  — same, streamed via SSE (day-by-day)
```

## Payments (Airwallex) — triggered contextually, never as a blanket gate
```
GET  /api/v1/payment/plans          — the plan catalog (Starter/Growth/Scale)
POST /api/v1/payment/create-intent  — {"plan_id": ...} creates a PaymentIntent
GET  /api/v1/payment/status         — current entitlement (+ optional live poll)
GET  /api/v1/payment/history        — past transactions
POST /api/v1/payment/webhook        — no auth; verified via Airwallex HMAC signature instead
```
No endpoint in this API requires payment to be *called* — payment is only
ever triggered by the frontend explicitly (a locked row's "Unlock" button),
never by the backend blocking a request outright. This also means signing
up, logging in, and browsing the app never forces a payment screen.

## History (requires auth only)
```
GET    /api/v1/history            — your analyses (paginated)
GET    /api/v1/history/stats      — counts by type
GET    /api/v1/history/{id}       — full result payload
DELETE /api/v1/history/{id}       — delete record
```

## Data quality — Knowledge Declaration Architecture
No external search APIs required. Uses a two-call anti-hallucination pipeline:
1. **Call 1** — Bedrock audits its own knowledge, assigning `confirmed / approximate / unknown` to every fact.
2. **Call 2** — Structures output from confirmed facts only. Unknown facts → `null`.

`null` numeric fields = Bedrock could not confirm this value from training data.
`"not found"` string fields = not in Bedrock's confirmed knowledge.
`current_da = 0` = DA score not confirmed — check Moz/Ahrefs directly.
""",
    version="4.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "https://api.aeo-app.ai",
        "https://aeo-app.ai",
        "https://aeo-app.com"
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

from fastapi.responses import JSONResponse
from core.paywall import SubscriptionRequired


@app.exception_handler(SubscriptionRequired)
async def _subscription_required(request, exc: SubscriptionRequired):
    """A customer who paid before and whose access has ended: tell the app to show the plans (code is what it keys on)."""
    return JSONResponse(
        status_code=402,
        content={"detail": exc.detail, "code": "subscription_required", "reason": exc.reason, "feature": exc.feature},
    )


@app.middleware("http")
async def _no_shared_caching(request, call_next):
    """Signed-in responses are per person (and, for an admin acting as a customer, per customer): never let a
    browser, CDN or proxy reuse one for someone else."""
    response = await call_next(request)
    if request.headers.get("authorization") and "cache-control" not in response.headers:
        response.headers["Cache-Control"] = "private, no-store"
        existing = response.headers.get("vary")
        response.headers["Vary"] = (existing + ", " if existing else "") + "Authorization, X-Act-As-User, X-User-ID, X-Workspace-ID"
    return response


from routers.auth_router import router as auth_router
from routers.seo_router  import router as seo_router
from routers.social_router import router as social_router
from routers.payment_router import router as payment_router
from routers.canva_router import router as canva_router
from routers.admin_router import router as admin_router
from routers.blog_router import router as blog_router
from routers.social_publish_router import router as social_publish_router
from routers.article_router import router as article_router
from routers.aeo_router import router as aeo_router
from routers.admin_aeo_router import router as admin_aeo_router
from routers.admin_canva_router import router as admin_canva_router
from routers.trial_router import router as trial_router
from routers.insights_router import router as insights_router
from routers.activity_router import router as activity_router
from routers.places_router import router as places_router
from routers.workspace_router import router as workspace_router
from routers.team_router import router as team_router

app.include_router(auth_router)
app.include_router(seo_router)
app.include_router(social_router)
app.include_router(payment_router)
app.include_router(canva_router)
app.include_router(admin_router)
app.include_router(blog_router)
app.include_router(social_publish_router)
app.include_router(article_router)
app.include_router(aeo_router)
app.include_router(admin_aeo_router)
app.include_router(admin_canva_router)
app.include_router(trial_router)
app.include_router(insights_router)
app.include_router(activity_router)
app.include_router(places_router)
app.include_router(workspace_router)
app.include_router(team_router)


@app.get("/", tags=["Health"])
async def root():
    return {
        "service":  "APAC SEO Intelligence API",
        "version":  "4.1.0",
        "ai":       os.getenv("BEDROCK_MODEL_ID", "us.amazon.nova-pro-v1:0"),
        "auth":     "AWS Cognito",
        "db":       f"DynamoDB / {os.getenv('APAC_SEO_TABLE', 'apac_seo_analyses')}",
        "region":   os.getenv("AWS_REGION", "ap-southeast-1"),
    }


@app.get("/health", tags=["Health"])
async def health():
    return {"status": "ok", "version": "4.1.0"}
