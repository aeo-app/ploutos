from __future__ import annotations

import asyncio
import base64
import importlib.util
import io
import json
import logging
import math
import os
import random
import re
import secrets
import socket
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import requests
from PIL import Image

from core import languages
from db import dynamo
from services import canva_service as canva
from services import reels_engine
from services.bedrock_service import _converse

logger = logging.getLogger(__name__)

# Brand templates the reels are made from, as "ID:seconds:most characters in a point:logo frame width/height";
# only the ID is needed.
DEFAULT_TEMPLATES = "EAHengi6AOQ:32.9,EAHe_JoMImY:30,EAHe_dabFZI:25.6::3,EAHe_neoosI:30"
DEFAULT_SECONDS = 33.0
DEFAULT_FOLDER = "AEO customer reels"
COMPANY_STATE_TAG = "company-"
MAKER_SWITCH = "REELS_MAKER"

POINT_CHARS, COMPANY_CHARS, CLOSING_CHARS, HOOK_CHARS, HEADLINE_CHARS = 24, 26, 38, 42, 60
MAX_POINTS = 8
# The voice starts 0.4 s in and the sound fades out over the last second.
VOICE_END_GAP_SECONDS = 1.4
# Edge voices read 2 to 2.3 words a second, so 65 to 75 words fill a 33 s template.
WORDS_PER_SECOND_LOW, WORDS_PER_SECOND_HIGH = 1.97, 2.27
SHORT_VOICE_SHARE, MIN_VOICE_PER_SECOND = 0.85, 0.9
# edge-tts speaks 48 kbit/s mono MP3, so its length can be read from its size.
VOICE_BYTES_PER_SECOND = 6000
MAX_SPEEDUP_PERCENT = 30
# Words a cut-down point must not end on ("SAFE MOVES FOR" reads broken).
DANGLING = {"a", "an", "and", "at", "by", "for", "from", "in", "into", "of", "on", "or", "the", "to", "with", "your", "&"}

REFRESH_EARLY_SECONDS = 600
REFRESH_HOLD_SECONDS = 30
REFRESH_WAIT_SECONDS = 25
FIELDS_CACHE_SECONDS = 600
AUTOFILL_SECONDS = 120
# Kept well under short_jobs.STALE_AFTER_SECONDS so a stuck Canva job still leaves time for the backup maker.
EXPORT_SECONDS = 240
UPLOAD_SECONDS = 90
RETRY_STATUSES = {429, 500, 502, 503, 504}
LOGO_TILE_WIDTH = 600
LOGO_MARGIN = 0.06

_HOLDER = f"{socket.gethostname()}-{os.getpid()}"
_token_lock = threading.Lock()
_folder_lock = threading.Lock()
_fields_cache: dict[str, tuple[float, dict | None, str]] = {}
_last_template: dict[str, str] = {}

_WORDS_SYSTEM = "You write short, clear words for business social media reels. Reply with JSON only."


class CanvaReelError(Exception):
    def __init__(self, message: str, status_code: int | None = None):
        super().__init__(message)
        self.status_code = status_code


@dataclass(frozen=True)
class Template:
    id: str
    seconds: float = DEFAULT_SECONDS
    point_chars: int = POINT_CHARS
    logo_aspect: float = 1.0

    @property
    def voice_words(self) -> tuple[int, int]:
        return round(self.seconds * WORDS_PER_SECOND_LOW), round(self.seconds * WORDS_PER_SECOND_HIGH)

    @property
    def voice_room(self) -> float:
        return self.seconds - VOICE_END_GAP_SECONDS


def _parse_templates(raw: str) -> list[Template]:
    found: dict[str, Template] = {}
    for item in raw.split(","):
        parts = [p.strip() for p in item.split(":")]
        if not parts[0] or parts[0] in found:
            continue
        try:
            seconds = float(parts[1]) if len(parts) > 1 and parts[1] else DEFAULT_SECONDS
            chars = int(parts[2]) if len(parts) > 2 and parts[2] else POINT_CHARS
            logo_aspect = float(parts[3]) if len(parts) > 3 and parts[3] else 1.0
        except ValueError:
            logger.warning(f"[canva-reels] ignoring a bad template setting: {item!r}")
            continue
        if seconds > 5 and chars > 5 and 0.1 <= logo_aspect <= 10:
            found[parts[0]] = Template(parts[0], seconds, chars, logo_aspect)
        else:
            logger.warning(f"[canva-reels] ignoring a bad template setting: {item!r}")
    return list(found.values())


def templates() -> list[Template]:
    # CANVA_REEL_TEMPLATE_ID is the older single-template setting.
    raw = os.getenv("CANVA_REEL_TEMPLATES", "").strip() or os.getenv("CANVA_REEL_TEMPLATE_ID", "").strip()
    return _parse_templates(raw) or _parse_templates(DEFAULT_TEMPLATES)


def folder_name() -> str:
    return os.getenv("CANVA_REELS_FOLDER", "").strip() or DEFAULT_FOLDER


def scopes() -> str:
    extra = os.getenv("CANVA_REELS_EXTRA_SCOPES", "folder:read folder:write").strip()
    return f"{canva.SCOPES} {extra}".strip()


def switched_off() -> bool:
    return os.getenv(MAKER_SWITCH, "canva").strip().lower() in ("mpt", "backup", "off")


def voice_tool_installed() -> bool:
    return importlib.util.find_spec("edge_tts") is not None


def songs() -> list[Path]:
    folder = os.getenv("REELS_MUSIC_DIR", "").strip()
    return sorted(Path(folder).glob("*.mp3")) if folder and Path(folder).is_dir() else []


def _connection() -> dict | None:
    try:
        return dynamo.get_company_canva()
    except Exception as e:  # noqa: BLE001
        logger.error(f"[canva-reels] could not read the company Canva connection: {type(e).__name__}: {e}")
        return None


def _backup_reason(conn: dict | None) -> str:
    if switched_off():
        return f"Switched to the backup reel maker on the server ({MAKER_SWITCH}=mpt)."
    if not conn:
        return "Canva is not connected."
    if conn.get("problem"):
        return str(conn["problem"])
    if not voice_tool_installed():
        return "The voice tool (edge-tts) is not installed on the server."
    return ""


def ready(language: str = "") -> bool:
    return languages.is_english(language) and not _backup_reason(_connection())


def status() -> dict:
    conn = _connection()
    reason = _backup_reason(conn)
    return {
        "connected": bool(conn),
        "connected_by_email": (conn or {}).get("connected_by_email") or "",
        "connected_at": (conn or {}).get("connected_at") or "",
        "problem": (conn or {}).get("problem") or "",
        "maker": "backup" if reason else "canva",
        "backup_reason": reason,
        "templates": [t.id for t in templates()],
        "folder": folder_name(),
        "music_tracks": len(songs()),
    }


def start_connect(admin_user_id: str, admin_email: str = "") -> str:
    verifier, challenge = canva.generate_pkce_pair()
    state = f"{admin_user_id}:{COMPANY_STATE_TAG}{secrets.token_urlsafe(24)}"
    dynamo.save_canva_pkce(admin_user_id, state, verifier, purpose="company", email=admin_email)
    return canva.build_authorize_url(state, challenge, scopes=scopes())


def is_company_state(state: str | None) -> bool:
    return (state or "").partition(":")[2].startswith(COMPANY_STATE_TAG)


def finish_connect(tokens: dict, admin_user_id: str, admin_email: str = "") -> None:
    canva_user_id = ""
    try:
        canva_user_id = str((canva._request(tokens["access_token"], "GET", "/users/me").get("team_user") or {}).get("user_id") or "")
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[canva-reels] could not read the Canva user id: {type(e).__name__}: {e}")
    dynamo.save_company_canva(
        access_token=tokens["access_token"], refresh_token=tokens["refresh_token"],
        expires_at=int(time.time()) + int(tokens.get("expires_in") or 4 * 3600),
        canva_user_id=canva_user_id, connected_by=admin_user_id, connected_by_email=admin_email,
    )


def disconnect() -> None:
    # Not revoked at Canva: revoking also withdraws the Canva account's consent for the whole app, which would cut
    # any admin's own Canva connection made with the same Canva login.
    dynamo.delete_company_canva()


def _fresh(conn: dict) -> bool:
    return int(conn.get("expires_at") or 0) - time.time() > REFRESH_EARLY_SECONDS


def _company() -> dict:
    conn = dynamo.get_company_canva()
    if not conn:
        raise CanvaReelError("Canva is not connected.")
    if conn.get("problem"):
        raise CanvaReelError(str(conn["problem"]))
    if _fresh(conn):
        return conn
    with _token_lock:
        return _refreshed()


def _refreshed() -> dict:
    deadline = time.time() + REFRESH_WAIT_SECONDS
    while True:
        conn = dynamo.get_company_canva()
        if not conn:
            raise CanvaReelError("Canva is not connected.")
        if conn.get("problem"):
            raise CanvaReelError(str(conn["problem"]))
        if _fresh(conn):
            return conn
        if dynamo.claim_company_canva_refresh(_HOLDER, int(time.time()), REFRESH_HOLD_SECONDS):
            break
        if time.time() > deadline:
            raise CanvaReelError("Timed out waiting for the Canva sign-in to be refreshed.")
        time.sleep(1)
    old_refresh_token = conn["refresh_token"]
    try:
        tokens = canva.refresh_access_token(old_refresh_token)
    except canva.CanvaError as e:
        rejected = e.status_code in (400, 401)
        dynamo.release_company_canva_refresh("The Canva sign-in has expired. Please connect Canva again." if rejected else "")
        raise CanvaReelError(f"Could not refresh the Canva sign-in ({e.status_code}).")
    except Exception:
        dynamo.release_company_canva_refresh()
        raise
    conn = {**conn, "access_token": tokens["access_token"], "refresh_token": tokens.get("refresh_token") or old_refresh_token,
            "expires_at": int(time.time()) + int(tokens.get("expires_in") or 4 * 3600)}
    if not dynamo.save_company_canva_tokens(old_refresh_token=old_refresh_token, access_token=conn["access_token"],
                                            refresh_token=conn["refresh_token"], expires_at=conn["expires_at"]):
        logger.warning("[canva-reels] the Canva connection changed while its sign-in was being refreshed")
    return conn


def _call(token: str, method: str, path: str, tries: int = 5, **kwargs) -> dict:
    for attempt in range(tries):
        try:
            return canva._request(token, method, path, **kwargs)
        except canva.CanvaError as e:
            if e.status_code not in RETRY_STATUSES or attempt == tries - 1:
                raise CanvaReelError(f"Canva {method} {path} failed ({e.status_code}).", e.status_code)
        except requests.RequestException as e:
            if attempt == tries - 1:
                raise CanvaReelError(f"Canva {method} {path} failed: {type(e).__name__}.")
        time.sleep(min(2 ** attempt, 16) + random.random())
    raise CanvaReelError(f"Canva {method} {path} failed.")


def _wait(token: str, path: str, seconds: int, every: float, what: str) -> dict:
    deadline = time.time() + seconds
    while time.time() < deadline:
        time.sleep(every)
        job = _call(token, "GET", path).get("job") or {}
        if job.get("status") == "success":
            return job
        if job.get("status") == "failed":
            raise CanvaReelError(f"Canva {what} failed: {job.get('error')}")
    raise CanvaReelError(f"Canva {what} took too long.")


def _upload(token: str, data: bytes, name: str) -> str:
    meta = json.dumps({"name_base64": base64.b64encode(name[:50].encode("utf-8")).decode("ascii")})
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/octet-stream", "Asset-Upload-Metadata": meta}
    for attempt in range(6):
        try:
            resp = requests.post(f"{canva.API_BASE}/asset-uploads", headers=headers, data=data, timeout=60)
        except requests.RequestException as e:
            if attempt == 5:
                raise CanvaReelError(f"Uploading a picture to Canva failed: {type(e).__name__}.")
        else:
            if resp.ok:
                break
            if resp.status_code not in RETRY_STATUSES or attempt == 5:
                raise CanvaReelError(f"Uploading a picture to Canva failed ({resp.status_code}).")
        time.sleep(min(2 ** attempt, 16) + random.random())
    job = resp.json().get("job") or {}
    if job.get("status") != "success":
        job = _wait(token, f"/asset-uploads/{job.get('id')}", UPLOAD_SECONDS, 1.5, "picture upload")
    return str(job["asset"]["id"])


def _is(fields: dict, key: str, kind: str) -> bool:
    return (fields.get(key) or {}).get("type") == kind


def point_count(fields: dict) -> int:
    n = 0
    while n < MAX_POINTS and _is(fields, f"POINT_{n + 1}", "text"):
        n += 1
    return n


def scene_count(fields: dict) -> int:
    return sum(1 for k, f in fields.items() if re.fullmatch(r"SCENE_\d+", k) and f.get("type") == "image")


def _fields_problem(fields: dict) -> str:
    if not point_count(fields):
        return "has no POINT_1 text field"
    if not _is(fields, "SCENE_1", "image"):
        return "has no SCENE_1 picture field"
    return ""


def _template_fields(token: str, template: Template) -> dict:
    cached = _fields_cache.get(template.id)
    if cached and time.time() - cached[0] < FIELDS_CACHE_SECONDS:
        if cached[1] is None:
            raise CanvaReelError(cached[2])
        return cached[1]
    try:
        fields = _call(token, "GET", f"/brand-templates/{template.id}/dataset").get("dataset") or {}
    except CanvaReelError as e:
        if e.status_code == 404:
            _fields_cache[template.id] = (time.time(), None, f"The Canva reel template {template.id} was not found.")
        raise
    problem = _fields_problem(fields)
    if problem:
        _fields_cache[template.id] = (time.time(), None, f"The Canva reel template {template.id} {problem}.")
        raise CanvaReelError(_fields_cache[template.id][2])
    _fields_cache[template.id] = (time.time(), fields, "")
    return fields


def choose_template(token: str, user_id: str) -> tuple[Template, dict]:
    options = templates()
    fresh = [t for t in options if t.id != _last_template.get(user_id)] or options
    order = random.sample(fresh, len(fresh)) + [t for t in options if t not in fresh]
    error: CanvaReelError | None = None
    for template in order:
        try:
            fields = _template_fields(token, template)
        except CanvaReelError as e:
            logger.warning(f"[canva-reels] skipping template {template.id}: {e}")
            error = e
            continue
        _last_template[user_id] = template.id
        return template, fields
    raise error or CanvaReelError("No Canva reel template is set up.")


def fit(text: str, limit: int) -> str:
    text = " ".join(str(text or "").replace("\n", " ").split()).strip(" .")
    if len(text) <= limit:
        return text
    words = text[:limit + 1].split(" ")
    words = words[:-1] if len(words) > 1 else [text[:limit]]
    while len(words) > 1 and words[-1].lower().strip(",;:-") in DANGLING:
        words.pop()
    return " ".join(words).rstrip(" ,;:-&")


def display_website(url: str) -> str:
    s = re.sub(r"^https?://", "", (url or "").strip(), flags=re.IGNORECASE)
    s = re.sub(r"^www\.", "", s, flags=re.IGNORECASE)
    return re.split(r"[/?#]", s, maxsplit=1)[0].lower()


def _clean_voiceover(raw: str) -> str:
    text = re.sub(r"\S+@\S+\.\S+", " ", str(raw or ""))
    text = re.sub(r"\+?\d[\d\s().-]{6,}\d", " ", text)
    return reels_engine._clean_script(text)


def _words_prompt(company: str, industry: str, website: str, title: str, text: str, keywords: list[str],
                  heading: str, subheading: str, template: Template, points: int, scenes: int) -> str:
    chosen = ""
    if heading or subheading:
        chosen = f"\nOn-screen heading the customer chose: {heading}{f' / {subheading}' if subheading else ''}"
    low, high = template.voice_words
    point_words = max(4, template.point_chars // 6)
    scenes = max(scenes, 1)
    return f"""Write the words for a {round(template.seconds)} second vertical reel made from a video template.

Business: {company or "unknown, use the website"}{f" ({industry})" if industry else ""}{f", website {website}" if website else ""}
Topic: {title}{chosen}
Post it goes with: {text[:1500]}
Keywords: {", ".join(keywords[:8])}

The template has {scenes} scene{"s" if scenes > 1 else ""} of about {template.seconds / scenes:.0f} seconds each. On screen it shows:
- a short hook line while the voiceover opens,
- {points} short point{"s" if points > 1 else ""}, one at a time, shown big,
- at the end a closing line, the company name and the website.

Return JSON only, with these keys:
"hook": the opening line, 6 words or fewer and {HOOK_CHARS} characters or fewer.
"company": the business name as customers know it, {COMPANY_CHARS} characters or fewer.
"points": exactly {points} on-screen point{"s" if points > 1 else ""}. Each one 2 to {point_words} words and {template.point_chars} characters or fewer counting spaces. No numbering, colons or full stops.
"closing": one short question or invitation for the end, {CLOSING_CHARS} characters or fewer.
"voiceover": {low} to {high} words of plain spoken English, about {round(template.voice_room - 1.5)} seconds read aloud. Open with the hook, then one or two short sentences for each point in the same order, then invite the viewer to contact the business. Every sentence 14 words or fewer. Do not read out the website, phone number or email address: they are on screen. No hashtags, emojis or links.

Only use facts from the post. Do not invent prices, numbers, awards or guarantees."""


def _parse_words(raw: str, point_chars: int, points: int) -> dict:
    words = json.loads(raw[raw.find("{"):raw.rfind("}") + 1])
    raw_points = [" ".join(str(p or "").split()).strip(" .") for p in (words.get("points") or [])]
    fitted = [fit(p, point_chars) for p in raw_points]
    return {
        "too_long": [p for p in raw_points if len(p) > point_chars],
        "hook": fit(words.get("hook"), HOOK_CHARS),
        "company": fit(words.get("company"), COMPANY_CHARS),
        "points": [p for p in fitted if p][:points],
        "closing": fit(words.get("closing"), CLOSING_CHARS),
        "voiceover": _clean_voiceover(words.get("voiceover")),
    }


def write_words(company: str, industry: str, website: str, title: str, text: str, keywords: list[str],
                heading: str = "", subheading: str = "", template: Template | None = None, points: int = 5,
                scenes: int = 6) -> dict:
    template = template or templates()[0]
    low, high = template.voice_words
    prompt = _words_prompt(company, industry, website, title, text, keywords, heading, subheading, template, points, scenes)
    best, problem, note = None, "no reply", ""
    for _ in range(2):
        try:
            words = _parse_words(_converse(_WORDS_SYSTEM, prompt + note, max_tokens=900), template.point_chars, points)
        except Exception as e:  # noqa: BLE001
            problem = f"{type(e).__name__}: {e}"
            continue
        if len(words["points"]) < points or not words["closing"]:
            problem = f"the reply had {len(words['points'])} usable points"
            continue
        best = words
        count = len(words["voiceover"].split())
        too_long = words.pop("too_long")
        if count >= low * SHORT_VOICE_SHARE and not too_long:
            return words
        problem = f"the voiceover had {count} words, {len(too_long)} points were too long"
        note = "\n\nYour last answer broke the rules:"
        if count < low * SHORT_VOICE_SHARE:
            note += f" the voiceover had only {count} words (write {low} to {high})."
        if too_long:
            note += f" These points are over {template.point_chars} characters: {'; '.join(too_long)}. Use shorter words."
    if best and len(best["voiceover"].split()) >= template.seconds * MIN_VOICE_PER_SECOND:
        return best
    raise CanvaReelError(f"Could not write the reel words ({problem}).")


def _edge_voice(voice: str) -> str:
    key = voice if voice in reels_engine.VOICES else reels_engine.DEFAULT_VOICE
    return key.rsplit("-", 1)[0]


def speak(text: str, voice: str, max_seconds: float = DEFAULT_SECONDS - VOICE_END_GAP_SECONDS) -> bytes:
    """Voices differ a lot in pace; one that would run past the video is read again a little faster."""
    audio = _speak(text, voice, 0)
    seconds = len(audio) / VOICE_BYTES_PER_SECOND
    if max_seconds and seconds > max_seconds:
        audio = _speak(text, voice, min(math.ceil((seconds / max_seconds - 1) * 100) + 3, MAX_SPEEDUP_PERCENT))
    return audio


def _speak(text: str, voice: str, faster_percent: int) -> bytes:
    import edge_tts

    async def run() -> bytes:
        audio = bytearray()
        async for chunk in edge_tts.Communicate(text, _edge_voice(voice), rate=f"+{faster_percent}%").stream():
            if chunk.get("type") == "audio":
                audio += chunk["data"]
        return bytes(audio)

    error = None
    for attempt in range(3):
        try:
            # A thread of its own: asyncio.run() fails in a thread that already runs an event loop.
            with ThreadPoolExecutor(max_workers=1) as pool:
                audio = pool.submit(asyncio.run, run()).result(timeout=90)
            if audio:
                return audio
            error = "no audio"
        except Exception as e:  # noqa: BLE001
            error = f"{type(e).__name__}: {e}"
        time.sleep(1 + attempt)
    raise CanvaReelError(f"Could not record the voiceover ({error}).")


def _png(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _clear_tile(aspect: float) -> Image.Image:
    return Image.new("RGBA", (LOGO_TILE_WIDTH, max(1, round(LOGO_TILE_WIDTH / aspect))), (0, 0, 0, 0))


def logo_tile(logo: bytes, aspect: float = 1.0) -> bytes:
    img = Image.open(io.BytesIO(logo)).convert("RGBA")
    box = img.getbbox()
    if box:
        img = img.crop(box)
    # Canva fills the frame and crops what sticks out, so the logo goes on a clear tile of the frame's shape.
    tile = _clear_tile(aspect)
    w, h = tile.size
    room_w, room_h = w * (1 - 2 * LOGO_MARGIN), h * (1 - 2 * LOGO_MARGIN)
    scale = min(room_w / img.width, room_h / img.height)
    img = img.resize((max(1, round(img.width * scale)), max(1, round(img.height * scale))), Image.LANCZOS)
    tile.alpha_composite(img, ((w - img.width) // 2, (h - img.height) // 2))
    return _png(tile)


def _fill_data(fields: dict, words: dict, website: str, headline: str, asset_ids: list[str], logo_id: str) -> dict:
    texts = {f"POINT_{i + 1}": p for i, p in enumerate(words["points"])}
    texts.update(CLOSING=words["closing"], COMPANY=words["company"], WEBSITE=website, HEADLINE=headline)
    data = {k: {"type": "text", "text": v} for k, v in texts.items() if v and (fields.get(k) or {}).get("type") == "text"}
    scenes = sorted((k for k, f in fields.items() if re.fullmatch(r"SCENE_\d+", k) and f.get("type") == "image"), key=lambda k: int(k[6:]))
    for k in scenes:
        data[k] = {"type": "image", "asset_id": asset_ids[(int(k[6:]) - 1) % len(asset_ids)]}
    if logo_id and (fields.get("LOGO") or {}).get("type") == "image":
        data["LOGO"] = {"type": "image", "asset_id": logo_id}
    return data


def _autofill(token: str, template_id: str, data: dict, title: str) -> str:
    job = _call(token, "POST", "/autofills", json={"brand_template_id": template_id, "title": title[:255], "data": data}).get("job") or {}
    if job.get("status") != "success":
        job = _wait(token, f"/autofills/{job.get('id')}", AUTOFILL_SECONDS, 2, "template fill-in")
    return str(job["result"]["design"]["id"])


def _export(token: str, design_id: str) -> bytes:
    job = _call(token, "POST", "/exports", json={"design_id": design_id, "format": {"type": "mp4", "quality": "vertical_1080p"}}).get("job") or {}
    if job.get("status") != "success":
        job = _wait(token, f"/exports/{job.get('id')}", EXPORT_SECONDS, 4, "video export")
    urls = job.get("urls") or []
    if not urls:
        raise CanvaReelError("Canva returned no video.")
    try:
        resp = requests.get(urls[0], timeout=120)
    except requests.RequestException as e:
        raise CanvaReelError(f"Downloading the Canva video failed: {type(e).__name__}.")
    if not resp.ok or not resp.content:
        raise CanvaReelError(f"Downloading the Canva video failed ({resp.status_code}).")
    return resp.content


def _create_folder(token: str, name: str, parent: str) -> str:
    return str(_call(token, "POST", "/folders", json={"name": name[:255], "parent_folder_id": parent})["folder"]["id"])


def _customer_folder(token: str, canva_user: str, user_id: str, name: str, fresh: bool = False) -> str:
    with _folder_lock:
        rec = None if fresh else dynamo.get_company_canva_folder(user_id)
        if rec and rec.get("canva_user_id") == canva_user:
            return str(rec["folder_id"])
        root = dynamo.get_company_canva_folder("ROOT")
        root_id = str(root["folder_id"]) if root and root.get("canva_user_id") == canva_user else ""
        if root_id:
            try:
                folder_id = _create_folder(token, name, root_id)
            except CanvaReelError as e:
                if e.status_code != 404:
                    raise
                root_id = ""        # the main folder was deleted in Canva
        if not root_id:
            root_id = _create_folder(token, folder_name(), "root")
            dynamo.save_company_canva_folder("ROOT", root_id, folder_name(), canva_user)
            folder_id = _create_folder(token, name, root_id)
        dynamo.save_company_canva_folder(user_id, folder_id, name, canva_user)
        return folder_id


def _file_away(token: str, canva_user: str, user_id: str, name: str, item_ids: list[str]) -> None:
    try:
        for fresh in (False, True):
            folder_id = _customer_folder(token, canva_user, user_id, name, fresh=fresh)
            try:
                for item_id in item_ids:
                    _call(token, "POST", "/folders/move", tries=3, json={"to_folder_id": folder_id, "item_id": item_id})
                return
            except CanvaReelError as e:
                if e.status_code != 404 or fresh:
                    raise
                # The customer's folder was deleted in Canva: make it again.
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[canva-reels] could not file the reel in its Canva folder (user={user_id}): {type(e).__name__}: {e}")


def _song(music: bool) -> str:
    tracks = songs() if music else []
    return str(random.choice(tracks)) if tracks else ""


def make(*, user_id: str, company: str, industry: str, brand: dict, logo: bytes | None, title: str, text: str,
         keywords: list[str], scenes: list[bytes], heading: str = "", subheading: str = "", voice: str = "",
         music: bool = True) -> dict:
    # The end card and music are added afterwards, in shorts_service.
    started = time.time()
    if not scenes:
        raise CanvaReelError("No pictures for the reel.")
    conn = _company()
    token = conn["access_token"]
    website = display_website(brand.get("website") or "") or str(brand.get("phone") or brand.get("email") or "")
    template, fields = choose_template(token, user_id)
    tag = f"{re.sub(r'[^a-z0-9]+', '-', (company or website or 'reel').lower()).strip('-')[:24]}-{secrets.token_hex(3)}"
    tile = None
    if _is(fields, "LOGO", "image"):
        try:
            tile = logo_tile(logo, template.logo_aspect) if logo else None
        except Exception as e:  # noqa: BLE001
            logger.warning(f"[canva-reels] could not prepare the logo for user={user_id}: {type(e).__name__}: {e}")
        # An unfilled spot would show the template's own sample logo.
        tile = tile or _png(_clear_tile(template.logo_aspect))
    with ThreadPoolExecutor(max_workers=7) as pool:
        words_job = pool.submit(write_words, company, industry, website, title, text, keywords, heading, subheading,
                                template, point_count(fields), scene_count(fields))
        uploads = [pool.submit(_upload, token, jpg, f"aeo-{tag}-{i + 1}.jpg") for i, jpg in enumerate(scenes[:5])]
        logo_job = pool.submit(_upload, token, tile, f"aeo-{tag}-logo.png") if tile else None
        words = words_job.result()
        if company and len(company) <= COMPANY_CHARS:
            words["company"] = company
        words["company"] = words["company"] or fit(company or website, COMPANY_CHARS)
        voice_job = pool.submit(speak, words["voiceover"], voice, template.voice_room)
        asset_ids = [u.result() for u in uploads]
        logo_id = logo_job.result() if logo_job else ""
        # Empty text leaves the template's sample words on screen, so every text spot gets something.
        headline = fit(heading, HEADLINE_CHARS) or words["hook"] or fit(title, HEADLINE_CHARS) or words["company"]
        name = f"{company or words['company']}{f' ({website})' if website and '@' not in website else ''}"
        design_id = _autofill(token, template.id,
                              _fill_data(fields, words, website or words["company"], headline, asset_ids, logo_id),
                              f"{name} - {fit(title or heading or 'Reel', 80)} - {time.strftime('%d %b %Y')}")
        filing = pool.submit(_file_away, token, str(conn.get("canva_user_id") or ""), user_id, name,
                             [design_id, *asset_ids, *([logo_id] if logo_id else [])])
        video = _export(token, design_id)
        voice_mp3 = voice_job.result()
        filing.result()
    logger.info(f"[canva-reels] design {design_id} from template {template.id} for user={user_id}: {len(scenes)} pictures, "
                f"{len(words['voiceover'].split())} spoken words in {time.time() - started:.0f}s")
    return {"video": video, "voice": voice_mp3, "song": _song(music), "company": words["company"], "design_id": design_id,
            "template_id": template.id, "words": words}
