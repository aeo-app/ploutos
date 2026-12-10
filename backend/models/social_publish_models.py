"""
models/social_publish_models.py — Direct posting to Facebook, Instagram,
LinkedIn, and Google Business Profile, including scheduled posts and
user-uploaded (non-Canva) images.
"""
from pydantic import BaseModel, Field, model_validator
from typing import Optional


class SocialPlatformStatus(BaseModel):
    platform: str  # facebook | instagram | linkedin | google_business
    connected: bool
    account_label: str = ""  # Page/org/location name, for display
    profile_url: str = ""  # public address of the connected page/profile/channel, so the customer can open it and check
    needs_reconnect: bool = False  # set only after the platform itself confirmed the
    # token is invalid — connected stays True (there IS a stored connection)
    # but it can't actually be used until reconnected
    state: str = "not_connected"  # not_connected | connected | warning | reconnect
    warning: str = ""  # short, customer-facing explanation when state is warning/reconnect
    expires_at: str = ""  # when access ends for good (only for tokens that cannot be refreshed)
    last_checked_at: str = ""
    last_error: str = ""  # the platform's own message behind a warning/reconnect (admin views only)


class SocialConnectionsStatusResponse(BaseModel):
    platforms: list[SocialPlatformStatus]


class ConnectResponse(BaseModel):
    authorize_url: str


class UploadMediaResponse(BaseModel):
    image_url: str


class _ImageSourceMixin(BaseModel):
    """Every publish/schedule request needs exactly one image source:
    either an existing Canva poster (its current export is fetched fresh),
    or a directly-uploaded image's URL (see POST /social-publish/uploads).
    Never both, never neither."""
    poster_id: Optional[str] = Field(None, description="An existing Canva poster (see routers/canva_router.py)")
    image_url: Optional[str] = Field(None, description="A URL from POST /social-publish/uploads, for a user's own image instead of a Canva poster")

    @model_validator(mode="after")
    def _exactly_one_image_source(self):
        if bool(self.poster_id) == bool(self.image_url):
            raise ValueError("Provide exactly one of poster_id or image_url, not both and not neither.")
        return self


class PublishRequest(_ImageSourceMixin):
    caption: str = Field(..., min_length=1)
    platforms: list[str] = Field(..., min_length=1, example=["facebook", "instagram", "linkedin", "google_business", "youtube"])
    cta_url: Optional[str] = Field(None, description="Used for Google Business Profile's 'Learn more' button, if provided")
    day_date: Optional[str] = Field(None, description="Which calendar day this belongs to, if posting from a specific day's card — defaults to today if not given")
    post_number: Optional[int] = Field(None, description="Which of that day's posts (1 or 2) this is, if posting from a specific post card — lets the calendar UI match this history record back to the exact post it came from")
    video_url: Optional[str] = Field(None, description="A reel / YouTube Short (a vertical video the user generated or uploaded) — YouTube, Facebook or Instagram; use INSTEAD of poster_id/image_url")
    title: Optional[str] = Field(None, max_length=100, description="YouTube video title (defaults to the caption's first line)")
    post_key: Optional[str] = Field(None, max_length=300, description="The calendar post this is, so the calendar can show it as published")

    @model_validator(mode="after")
    def _exactly_one_image_source(self):  # replaces the base rule: a video is a third kind of source
        if sum([bool(self.poster_id), bool(self.image_url), bool(self.video_url)]) != 1:
            raise ValueError("Provide exactly one of poster_id, image_url or video_url.")
        if self.video_url and [p for p in self.platforms if p not in ("youtube", "facebook", "instagram")]:
            raise ValueError("A video can only be published to YouTube, Facebook or Instagram.")
        return self


class PlatformPublishResult(BaseModel):
    platform: str
    success: bool
    post_id: Optional[str] = None
    error: Optional[str] = None
    needs_reconnect: bool = False
    retryable: bool = False  # a temporary problem: it will be tried again, nothing was lost


class PublishResponse(BaseModel):
    results: list[PlatformPublishResult]


# ── Scheduling (Facebook + Instagram only — see services/social_publish/
# scheduler.py for why LinkedIn/Google Business aren't included yet) ────────
SCHEDULABLE_PLATFORMS = {"facebook", "instagram", "linkedin", "google_business", "youtube"}


class ScheduleRequest(_ImageSourceMixin):
    day_date: str = Field(..., example="2026-09-03", description="Which calendar day this post belongs to")
    post_number: Optional[int] = Field(None, description="Which of that day's posts (1 or 2) this is — lets the calendar UI match this history record back to the exact post it came from")
    caption: str = Field(..., min_length=1)
    platforms: list[str] = Field(..., min_length=1, example=["facebook", "instagram"])
    scheduled_time: str = Field(..., description="ISO 8601 datetime, must be in the future (e.g. 2026-09-03T09:00:00Z)")
    cta_url: Optional[str] = None
    video_url: Optional[str] = Field(None, description="A reel / YouTube Short to schedule (YouTube, Facebook or Instagram) — use INSTEAD of poster_id/image_url")
    title: Optional[str] = Field(None, max_length=100, description="YouTube video title")
    post_key: Optional[str] = Field(None, max_length=300, description="The calendar post this belongs to, so the calendar can show it as published once it goes out")

    @model_validator(mode="after")
    def _exactly_one_image_source(self):  # replaces the base rule: a video is a third kind of source
        if sum([bool(self.poster_id), bool(self.image_url), bool(self.video_url)]) != 1:
            raise ValueError("Provide exactly one of poster_id, image_url or video_url.")
        if self.video_url and [p for p in self.platforms if p not in ("youtube", "facebook", "instagram")]:
            raise ValueError("A video can only be scheduled to YouTube, Facebook or Instagram.")
        return self

    @model_validator(mode="after")
    def _only_schedulable_platforms(self):
        bad = set(self.platforms) - SCHEDULABLE_PLATFORMS
        if bad:
            raise ValueError(f"Scheduling isn't supported for: {', '.join(sorted(bad))}. Only {', '.join(sorted(SCHEDULABLE_PLATFORMS))} can be scheduled — post to other platforms immediately instead.")
        return self


class ScheduleResponse(BaseModel):
    schedule_id: str
    scheduled_time: str
    status: str


class ScheduledPostSummary(BaseModel):
    schedule_id: str
    day_date: str
    post_number: Optional[int] = None
    platforms: list[str]
    caption: str
    image_url: str
    scheduled_time: str
    status: str  # pending | processing | posted | partial | failed | needs_reconnect | cancelled
    results: list[PlatformPublishResult] = []
    video_url: str = ""
    waiting_platforms: list[str] = []  # platforms still to be posted (waiting for a reconnect, or for a retry)
    attempts: int = 0
    note: str = ""  # e.g. "Waiting for Instagram to be reconnected. Your post is saved."


class ScheduledPostListResponse(BaseModel):
    items: list[ScheduledPostSummary]


class CancelScheduledPostResponse(BaseModel):
    cancelled: bool


# ── Page connection invitations ─────────────────────────────────────────────
# See db/dynamo.py's page-invite section for the full architectural
# rationale — the person approving one of these may have no account on
# this platform at all.
INVITABLE_CONNECT_GROUPS = {"meta", "linkedin", "google_business", "youtube"}


class CreateInviteRequest(BaseModel):
    connect_group: str = Field(..., example="meta", description="One of: meta (covers Facebook+Instagram), linkedin, google_business")
    label: str = Field("", max_length=200, description="Optional note for the page admin, e.g. 'For our September relocation campaign'")


class CreateInviteResponse(BaseModel):
    invite_token: str
    invite_url: str
    platform: str
    status: str
    expires_at: str


class PageInviteListItem(BaseModel):
    invite_token: str
    platform: str
    status: str
    created_at: str
    expires_at: str
    approved_at: Optional[str] = None
    selected_page_label: str = ""


class PageInviteListResponse(BaseModel):
    items: list[PageInviteListItem]


class InvitePublicStatusResponse(BaseModel):
    """What the approving page admin sees BEFORE authorizing — deliberately
    minimal, no internal ids or other accounts' data leaked to someone who
    isn't authenticated on this platform at all."""
    platform: str
    requested_by_label: str
    status: str
    expires_at: str


class InviteConnectResponse(BaseModel):
    authorize_url: str


class AvailablePageOption(BaseModel):
    id: str
    label: str
    thumbnail_url: str = ""


class InvitePagesReadyResponse(BaseModel):
    """After the admin authorizes but before they've picked a specific
    page — what the frontend's page-picker step renders."""
    platform: str
    requested_by_label: str
    available_pages: list[AvailablePageOption]


class SelectInvitePageRequest(BaseModel):
    page_id: str


class SelectInvitePageResponse(BaseModel):
    approved: bool
    selected_page_label: str
    instagram_connected: bool = False
