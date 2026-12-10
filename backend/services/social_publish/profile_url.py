"""
services/social_publish/profile_url.py — the public address of a connected social account
=========================================================================================
Shown next to each connected channel so the customer can click it and see that it is the right page.

  facebook         https://www.facebook.com/<page id>
  instagram        https://www.instagram.com/<username>/        (username asked from Instagram once, then remembered)
  linkedin         https://www.linkedin.com/company/<organization id>
  youtube          https://www.youtube.com/channel/<channel id>
  google_business  the location's Google Maps page (asked from Google once); otherwise a Maps search for its name

Never raises: when an address cannot be worked out the answer is "" and the channel simply shows no link.
"""
from __future__ import annotations

import logging
import re
import time
from urllib.parse import quote

import requests

logger = logging.getLogger(__name__)

TIMEOUT = 4
_ok: dict[tuple, str] = {}          # remembered answers
_failed: dict[tuple, float] = {}    # when a lookup last failed, so a broken one is not retried on every page load
_RETRY_AFTER = 300


def _remember(key: tuple, fetch) -> str:
    if key in _ok:
        return _ok[key]
    if time.monotonic() - _failed.get(key, -1e9) < _RETRY_AFTER:
        return ""
    try:
        value = fetch() or ""
    except Exception as e:  # noqa: BLE001
        logger.info(f"[profile-url] lookup failed for {key[0]}: {e}")
        value = ""
    if value:
        _ok[key] = value
    else:
        _failed[key] = time.monotonic()
    return value


def _instagram(extra: dict, token: str) -> str:
    ig_id = extra.get("ig_user_id")
    if not ig_id or not token:
        return ""
    from services.social_publish import meta_service as meta

    def fetch() -> str:
        r = requests.get(f"{meta.GRAPH_BASE}/{ig_id}", params={"fields": "username", "access_token": token}, timeout=TIMEOUT)
        name = (r.json() or {}).get("username", "") if r.ok else ""
        return f"https://www.instagram.com/{quote(name)}/" if re.fullmatch(r"[A-Za-z0-9._]+", name or "") else ""
    return _remember(("instagram", ig_id), fetch)


def _google_business(extra: dict, token: str) -> str:
    loc = extra.get("location_id")
    label = extra.get("label") or ""
    url = ""
    if loc and token:
        from services.social_publish.google_business_service import BUSINESS_INFO_BASE

        def fetch() -> str:
            name = loc if str(loc).startswith("locations/") else f"locations/{loc}"
            r = requests.get(f"{BUSINESS_INFO_BASE}/{name}", params={"readMask": "metadata"},
                             headers={"Authorization": f"Bearer {token}"}, timeout=TIMEOUT)
            uri = (((r.json() or {}).get("metadata") or {}).get("mapsUri") or "") if r.ok else ""
            return uri if uri.startswith("https://") else ""
        url = _remember(("google_business", loc), fetch)
    if not url and label:
        url = f"https://www.google.com/maps/search/?api=1&query={quote(label)}"
    return url


def profile_url(platform: str, conn: dict | None) -> str:
    """The public address of the connected account, or "" when there is none or it cannot be worked out."""
    if not conn:
        return ""
    extra = conn.get("extra") or {}
    try:
        if platform == "facebook":
            return f"https://www.facebook.com/{quote(str(extra['page_id']))}" if extra.get("page_id") else ""
        if platform == "linkedin":
            m = re.search(r"organization:(\d+)$", str(extra.get("organization_urn") or ""))
            return f"https://www.linkedin.com/company/{m.group(1)}" if m else ""
        if platform == "youtube":
            return f"https://www.youtube.com/channel/{quote(str(extra['channel_id']))}" if extra.get("channel_id") else ""
        if platform == "instagram":
            return _instagram(extra, conn.get("access_token", ""))
        if platform == "google_business":
            return _google_business(extra, conn.get("access_token", ""))
    except Exception as e:  # noqa: BLE001
        logger.info(f"[profile-url] {platform}: {e}")
    return ""
