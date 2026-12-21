from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field


class ActivityEntry(BaseModel):
    id: str
    at: str
    kind: str
    title: str = ""
    platforms: list[str] = Field(default_factory=list)
    media: str = ""                 # image | reel
    again: bool = False             # made before and made once more: listed, not counted
    by_hand: bool = False           # posted outside the app, then marked as posted
    trial: bool = False
    reconnect: bool = False
    for_time: str = ""
    month: int = 0
    posters: int = 0
    reels: int = 0
    prompts: int = 0


class ActivityPlatform(BaseModel):
    platform: str
    images: int = 0
    reels: int = 0


class ActivityTotals(BaseModel):
    blogs: int = 0
    contents: int = 0
    posters: int = 0
    reels: int = 0
    pages: int = 0
    uploads: int = 0
    calendars: int = 0
    seo_strategies: int = 0
    analyses: int = 0
    posted: int = 0
    waiting: int = 0                # scheduled and not yet posted, failed or cancelled
    failed: int = 0                 # still not posted: a later post or a new time for the same post clears it
    platforms: list[ActivityPlatform] = Field(default_factory=list)


class ActivityResponse(BaseModel):
    first_at: Optional[str] = None      # when this domain's log begins, so only months that can have something are offered
    totals: ActivityTotals
    entries: list[ActivityEntry]


class PostedByHandRequest(BaseModel):
    platform: Literal["facebook", "instagram", "linkedin", "youtube", "google_business"]
    media: Literal["image", "reel"] = "reel"
    title: str = Field(default="", max_length=500)
    post_key: str = Field(default="", max_length=300)
