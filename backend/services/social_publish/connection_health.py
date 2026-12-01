"""
services/social_publish/connection_health.py — decides whether a social connection is REALLY broken.
================================================================================
Why this exists: a connection used to flip to "Reconnect" after one failed call whose text merely looked like an
auth error (any Meta "OAuthException", any LinkedIn 401, a Google 401 after a failed refresh). Many of those are
temporary or unrelated to the token (a permission on one post, a media error, a network blip, a rate limit), so
customers saw "Reconnect" on accounts that were fine.

Rules now:
  * A failure is first CLASSIFIED (auth / temporary / other) with strict signatures.
  * A suspected auth failure is VALIDATED against the provider (Meta debug_token, Google refresh/tokeninfo,
    LinkedIn organization lookup). Only a "the provider says this token is invalid" answer sets needs_reconnect.
  * If the check itself cannot finish (network, 5xx, rate limit), nothing is flagged; a warning is recorded.
  * Tokens are refreshed before they expire (Google / YouTube, and LinkedIn when a refresh token exists), with a
    partial update that never rewrites the rest of the record.
  * Each platform's record is independent: nothing here reads or writes another platform's record.
"""
from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timedelta, timezone

import requests

from db import (
    get_social_connection,
    list_all_social_connections,
    mark_connection_needs_reconnect,
    record_connection_issue,
    record_connection_ok,
    update_social_token,
)
from services.social_publish import google_business_service as gbp
from services.social_publish import linkedin_service as li
from services.social_publish import meta_service as meta
from services.social_publish import youtube_service as yt

logger = logging.getLogger(__name__)

VALID, INVALID, UNKNOWN = "valid", "invalid", "unknown"
REFRESH_MARGIN = timedelta(minutes=10)         # refresh a Google access token this long before it expires
EXPIRY_WARNING = timedelta(days=7)             # warn this long before a token with no refresh path expires
TIMEOUT = 15

# Meta error codes that really mean "this token is no longer usable" (everything else, including other
# OAuthException codes such as 10/100/200/368/9004, is NOT a reason to ask for a reconnect).
_META_DEAD_CODES = {190, 102}
_META_DEAD_SUBCODES = {458, 459, 460, 463, 467}


# ── time helpers ────────────────────────────────────────────────────────────
def _now() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime) -> str:
    return dt.isoformat(timespec="seconds").replace("+00:00", "Z")


def parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


def expiry_from_seconds(expires_in) -> str:
    """ISO expiry from an OAuth `expires_in` (seconds), or "" if the provider did not say."""
    try:
        return iso(_now() + timedelta(seconds=int(expires_in)))
    except (TypeError, ValueError):
        return ""


# ── classifying a failed call ───────────────────────────────────────────────
def _meta_error(text: str) -> dict:
    m = re.search(r"\{.*\}", text, re.S)
    if m:
        try:
            return (json.loads(m.group(0)).get("error") or {})
        except ValueError:
            pass
    return {}


def is_auth_failure(platform: str, exc: Exception) -> bool:
    """True only when the error says the TOKEN is rejected. A True here is a suspicion that gets validated, not a verdict."""
    text = str(exc)
    status = getattr(exc, "status_code", None)
    if platform in ("facebook", "instagram"):
        err = _meta_error(text)
        if err:
            return err.get("code") in _META_DEAD_CODES or err.get("error_subcode") in _META_DEAD_SUBCODES
        return '"code":190' in text.replace(" ", "") or "Error validating access token" in text
    if platform == "linkedin":
        return status == 401
    if platform in ("google_business", "youtube"):
        return status == 401 or "invalid_grant" in text.lower()
    return False


def is_temporary_failure(exc: Exception) -> bool:
    """Network trouble, timeouts, rate limits and provider 5xx: worth retrying later, never a reconnect."""
    if isinstance(exc, (requests.ConnectionError, requests.Timeout)):
        return True
    status = getattr(exc, "status_code", None)
    if status in (408, 425, 429) or (isinstance(status, int) and status >= 500):
        return True
    text = str(exc).lower()
    if any(k in text for k in ("timed out", "temporarily unavailable", "rate limit", "too many calls", "try again later", "service unavailable")):
        return True
    err = _meta_error(str(exc))
    return bool(err.get("is_transient")) or err.get("code") in (1, 2, 4, 17, 32, 341, 613)


# ── validating the stored token with the provider ───────────────────────────
def _validate_meta(conn: dict) -> str:
    token = conn.get("access_token", "")
    if not token:
        return INVALID
    try:
        if meta.META_CLIENT_ID and meta.META_CLIENT_SECRET:
            r = requests.get(f"{meta.GRAPH_BASE}/debug_token", params={
                "input_token": token, "access_token": f"{meta.META_CLIENT_ID}|{meta.META_CLIENT_SECRET}"}, timeout=TIMEOUT)
            if r.ok:
                data = (r.json() or {}).get("data") or {}
                if data.get("is_valid") is False:
                    return INVALID
                exp = data.get("expires_at") or data.get("data_access_expires_at")
                if data.get("is_valid") is True:
                    # A Page's own id must still be reachable with this token (catches a removed Page role).
                    page_id = (conn.get("extra") or {}).get("page_id")
                    if page_id:
                        p = requests.get(f"{meta.GRAPH_BASE}/{page_id}", params={"fields": "id", "access_token": token}, timeout=TIMEOUT)
                        if p.ok:
                            return VALID
                        err = _meta_error(p.text)
                        return INVALID if (err.get("code") in _META_DEAD_CODES or err.get("error_subcode") in _META_DEAD_SUBCODES) else UNKNOWN
                    return VALID
                return UNKNOWN
            return UNKNOWN  # could not ask Meta: not proof of anything
        r = requests.get(f"{meta.GRAPH_BASE}/me", params={"fields": "id", "access_token": token}, timeout=TIMEOUT)
        if r.ok:
            return VALID
        err = _meta_error(r.text)
        return INVALID if (err.get("code") in _META_DEAD_CODES or err.get("error_subcode") in _META_DEAD_SUBCODES) else UNKNOWN
    except requests.RequestException:
        return UNKNOWN


def _refresher(platform: str):
    return gbp.refresh_access_token if platform == "google_business" else yt.refresh_access_token


def _validate_google(user_id: str, platform: str, conn: dict) -> str:
    if conn.get("refresh_token"):
        try:
            ensure_fresh_token(user_id, platform, conn, force=True)
            return VALID
        except _RefreshRejected:
            return INVALID
        except Exception:  # noqa: BLE001 — could not reach Google / 5xx: unknown, not invalid
            return UNKNOWN
    try:  # no refresh token: all we can do is ask about the access token itself
        r = requests.get("https://oauth2.googleapis.com/tokeninfo", params={"access_token": conn.get("access_token", "")}, timeout=TIMEOUT)
        if r.ok:
            return VALID
        return INVALID if r.status_code == 400 else UNKNOWN
    except requests.RequestException:
        return UNKNOWN


def _validate_linkedin(user_id: str, conn: dict) -> str:
    if conn.get("refresh_token"):
        try:
            ensure_fresh_token(user_id, "linkedin", conn, force=True)
            return VALID
        except _RefreshRejected:
            return INVALID
        except Exception:  # noqa: BLE001
            pass
    try:
        r = requests.get(li.ORGANIZATION_ACLS_URL, params={"q": "roleAssignee", "role": "ADMINISTRATOR", "state": "APPROVED"},
                         headers=li._headers(conn.get("access_token", "")), timeout=TIMEOUT)
        if r.ok:
            return VALID
        return INVALID if r.status_code == 401 else UNKNOWN   # 403 = a permission question, not a dead token
    except requests.RequestException:
        return UNKNOWN


def validate_connection(user_id: str, platform: str, conn: dict | None = None) -> str:
    """VALID / INVALID / UNKNOWN. INVALID means the provider itself rejects the credentials."""
    conn = conn or get_social_connection(user_id, platform)
    if not conn:
        return UNKNOWN
    try:
        if platform in ("facebook", "instagram"):
            return _validate_meta(conn)
        if platform in ("google_business", "youtube"):
            return _validate_google(user_id, platform, conn)
        if platform == "linkedin":
            return _validate_linkedin(user_id, conn)
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[connection-health] validation of {platform} for {user_id} could not complete: {e}")
    return UNKNOWN


# ── refreshing tokens ───────────────────────────────────────────────────────
class _RefreshRejected(Exception):
    """The provider rejected the refresh token itself (revoked / expired / invalid_grant)."""


def _needs_refresh(conn: dict) -> bool:
    exp = parse_iso(conn.get("expires_at"))
    return exp is None or exp - _now() <= REFRESH_MARGIN


def ensure_fresh_token(user_id: str, platform: str, conn: dict, force: bool = False) -> str:
    """Returns an access token that is good to use. Refreshes (Google, YouTube; LinkedIn if a refresh token exists)
    when it is missing an expiry, near expiry, or `force`. Saved with a partial update so the rest of the record
    (connected_at, Page/location/channel ids) is preserved. Raises _RefreshRejected only when the provider says
    the refresh token is dead; any other failure falls back to the stored token (the caller then finds out for real)."""
    token = conn.get("access_token", "")
    refresh = conn.get("refresh_token", "")
    if platform not in ("google_business", "youtube", "linkedin") or not refresh:
        return token
    if not force and not _needs_refresh(conn):
        return token
    try:
        fn = li.refresh_access_token if platform == "linkedin" else _refresher(platform)
        data = fn(refresh)
    except Exception as e:  # noqa: BLE001
        status = getattr(e, "status_code", None)
        text = str(e).lower()
        if "invalid_grant" in text or (platform == "linkedin" and status in (400, 401) and "invalid" in text):
            raise _RefreshRejected(str(e)) from e
        if force:
            raise
        logger.warning(f"[connection-health] {platform} refresh failed for {user_id} (will use the stored token): {e}")
        return token
    new_token = data.get("access_token") or token
    update_social_token(
        user_id, platform, new_token, expires_at=expiry_from_seconds(data.get("expires_in")),
        refresh_token=data.get("refresh_token") or None, only_if_refresh_token=refresh,
    )
    conn.update({"access_token": new_token, "expires_at": expiry_from_seconds(data.get("expires_in"))})
    return new_token


# ── what to do after a failed call ──────────────────────────────────────────
def handle_failure(user_id: str, platform: str, exc: Exception) -> dict:
    """Returns {"needs_reconnect": bool, "retryable": bool, "message": str}. Flags the connection only when the
    provider confirms the token is invalid."""
    if is_auth_failure(platform, exc):
        verdict = validate_connection(user_id, platform)
        if verdict == INVALID:
            mark_connection_needs_reconnect(user_id, platform, str(exc))
            return {"needs_reconnect": True, "retryable": False, "message": "connection expired or revoked"}
        record_connection_issue(user_id, platform, str(exc))
        if verdict == VALID:
            # The token is fine, so the rejection was something else (this post, a permission, a glitch).
            return {"needs_reconnect": False, "retryable": True, "message": "temporarily rejected by the platform; the connection itself is valid"}
        return {"needs_reconnect": False, "retryable": True, "message": "could not confirm the connection right now; it will be retried"}
    record_connection_issue(user_id, platform, str(exc))
    return {"needs_reconnect": False, "retryable": is_temporary_failure(exc), "message": ""}


# ── what the UI shows ───────────────────────────────────────────────────────
def hard_expiry(conn: dict) -> datetime | None:
    """When the connection stops working for good unless reconnected: only for tokens that cannot be refreshed."""
    if conn.get("platform") in ("facebook", "instagram"):
        return None
    if conn.get("refresh_token"):
        return None
    return parse_iso(conn.get("expires_at"))


def describe(conn: dict | None) -> dict:
    """state: not_connected | connected | warning | reconnect, plus a short message."""
    if not conn:
        return {"state": "not_connected", "warning": "", "expires_at": ""}
    exp = hard_expiry(conn)
    if conn.get("needs_reconnect"):
        return {"state": "reconnect", "warning": "This connection was rejected by the platform. Reconnect it to resume posting; scheduled posts are kept.",
                "expires_at": iso(exp) if exp else ""}
    if exp is not None:
        left = exp - _now()
        if left <= timedelta(0):
            return {"state": "warning", "warning": "This connection's access has expired. It is being checked; reconnect if posting fails.", "expires_at": iso(exp)}
        if left <= EXPIRY_WARNING:
            return {"state": "warning", "warning": f"Access expires in {max(1, left.days)} day(s). Reconnect before then so scheduled posts keep going out.", "expires_at": iso(exp)}
    if int(conn.get("failure_count") or 0) >= 3 and conn.get("last_error"):
        return {"state": "warning", "warning": "Recent posts hit a temporary problem on this connection. It is still connected and will be retried.",
                "expires_at": iso(exp) if exp else ""}
    return {"state": "connected", "warning": "", "expires_at": iso(exp) if exp else ""}


# ── background job: refresh + re-check ──────────────────────────────────────
def run_connection_maintenance() -> dict:
    """Run periodically. For every stored connection: refresh tokens that are about to expire, and re-validate any
    connection that is flagged or has recent failures, clearing false "Reconnect" flags. Never flags a connection
    unless the provider says the token is invalid. Never raises."""
    stats = {"checked": 0, "refreshed": 0, "cleared": 0, "flagged": 0, "unknown": 0}
    try:
        conns = list_all_social_connections()
    except Exception as e:  # noqa: BLE001
        logger.error(f"[connection-health] could not list connections: {e}")
        return stats
    for conn in conns:
        user_id, platform = conn.get("user_id"), conn.get("platform")
        if not user_id or not platform:
            continue
        try:
            stats["checked"] += 1
            if platform in ("google_business", "youtube", "linkedin") and conn.get("refresh_token") and _needs_refresh(conn):
                try:
                    ensure_fresh_token(user_id, platform, conn, force=True)
                    stats["refreshed"] += 1
                    if conn.get("needs_reconnect"):
                        stats["cleared"] += 1
                except _RefreshRejected as e:
                    mark_connection_needs_reconnect(user_id, platform, str(e))
                    stats["flagged"] += 1
                except Exception as e:  # noqa: BLE001
                    record_connection_issue(user_id, platform, str(e))
                    stats["unknown"] += 1
                continue
            if conn.get("needs_reconnect") or int(conn.get("failure_count") or 0) > 0:
                verdict = validate_connection(user_id, platform, conn)
                if verdict == VALID:
                    record_connection_ok(user_id, platform)
                    stats["cleared"] += 1
                elif verdict == INVALID:
                    mark_connection_needs_reconnect(user_id, platform, "validated invalid by the provider")
                    stats["flagged"] += 1
                else:
                    stats["unknown"] += 1
        except Exception as e:  # noqa: BLE001
            logger.warning(f"[connection-health] {platform} for {user_id}: {e}")
    if stats["cleared"] or stats["flagged"] or stats["refreshed"]:
        logger.info(f"[connection-health] {stats}")
    return stats


# ── diagnosis (admin) ───────────────────────────────────────────────────────
def diagnose(user_id: str, platform: str) -> dict:
    """Everything needed to see WHY a connection shows "Reconnect": the exact error that flagged it, and what the
    platform says about the stored token right now. Never returns the token itself."""
    conn = get_social_connection(user_id, platform)
    if not conn:
        return {"platform": platform, "connected": False}
    out = {
        "platform": platform, "needs_reconnect": bool(conn.get("needs_reconnect")),
        "flagged_because": conn.get("last_error") or "(no reason stored — it was flagged by an earlier version of the code, before reasons were kept)",
        "flagged_at": conn.get("last_error_at", ""), "connected_at": conn.get("connected_at", ""),
        "last_validated_at": conn.get("last_validated_at", ""), "failure_count": int(conn.get("failure_count") or 0),
        "has_refresh_token": bool(conn.get("refresh_token")), "stored_expires_at": conn.get("expires_at", ""),
        "account": (conn.get("extra") or {}),
    }
    token = conn.get("access_token", "")
    try:
        if platform in ("facebook", "instagram"):
            if meta.META_CLIENT_ID and meta.META_CLIENT_SECRET:
                r = requests.get(f"{meta.GRAPH_BASE}/debug_token", params={
                    "input_token": token, "access_token": f"{meta.META_CLIENT_ID}|{meta.META_CLIENT_SECRET}"}, timeout=TIMEOUT)
                out["meta_debug_token"] = r.json() if r.headers.get("content-type", "").startswith("application/json") else r.text[:300]
            page_id = (conn.get("extra") or {}).get("page_id")
            if page_id:
                p = requests.get(f"{meta.GRAPH_BASE}/{page_id}", params={"fields": "id,name", "access_token": token}, timeout=TIMEOUT)
                out["meta_page_check"] = {"status": p.status_code, "body": p.json() if p.ok else p.text[:300]}
    except requests.RequestException as e:
        out["check_error"] = str(e)
    out["verdict_now"] = validate_connection(user_id, platform, conn)
    return out
