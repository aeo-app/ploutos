"""
services/openai_image_service.py — poster image generation via OpenAI
================================================================================
This is now the PRIMARY poster-generation mechanism, replacing the old
Canva Brand-Template + Autofill pipeline (see routers/canva_router.py's
_auto_generate_poster, left in place but no longer called from the new
"Create Poster" flow — see generate_poster in canva_router.py).

For a regular user, the image this generates IS the poster directly —
there is no Canva design, autofill, or template involved at all anymore.
Canva only re-enters the picture as a separate, admin-only step for
editing an already-generated image (see edit_poster_in_canva in
canva_router.py and services/canva_service.py's create_design_with_asset).

Deliberately mirrors services/image_generation_service.py's
generate_image_from_prompt(prompt, *, width=None, height=None) -> bytes
signature — same shape, different backend — so callers didn't need to
change their own calling convention when this replaced it for posters.
"""
from __future__ import annotations

import base64
import logging
import os
import re

import requests

from services.brand_overlay import logo_reference

logger = logging.getLogger(__name__)

OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "")
OPENAI_IMAGE_MODEL = os.getenv("OPENAI_IMAGE_MODEL", "")
OPENAI_IMAGES_URL = "https://api.openai.com/v1/images/generations"
_REQUEST_TIMEOUT = 120.0  # image generation is genuinely slow (a full portrait poster most of all); a short timeout would fail normal, successful calls


class OpenAIImageError(Exception):
    pass


# Every generated post image is a realistic, real-world photograph — never a
# cartoon, illustration, vector or 3D render. Applied centrally here so every
# caller (customer calendar, admin calendar, poster flow) gets the same look.
# Set IMAGE_STYLE_REALISTIC=0 to switch the wrapper off.
_PHOTO_STYLE = (
    "Style: a realistic, real-world photograph taken with a professional camera "
    "(natural lighting, true-to-life colours and textures, real people, places and objects, "
    "shallow depth of field, editorial / stock-photography quality). "
    "Avoid cartoon, comic, anime, illustration, vector art, clip-art, flat design, "
    "3D render, painting and AI-looking plastic skin."
)
REALISTIC_STYLE = f"{_PHOTO_STYLE} No text, captions, logos or watermarks in the image."

# Every scene is drawn on its own, so a company name left to the model comes out in a different made-up design each time.
_LOGO_RULE = (
    "The attached image is the company's official logo. It is a design reference, not a photograph to edit: take a completely new "
    "photograph of the scene described above.\n"
    "Branding: if something prominent in this scene would carry the company's branding in real life (whatever suits this line of "
    "business, such as a vehicle, packaging, a uniform or a sign), print this exact logo on it: same symbol, same lettering and "
    "spelling, same colours and proportions, large enough to read clearly, following the surface naturally. Use it on one or two "
    "large objects close to the camera at most. Anything small, distant or out of focus stays completely plain, including caps and the "
    "clothes of people in the background. If nothing in the scene would naturally carry branding, leave the logo out completely.\n"
    "Never write the company's name in any other style, never invent another logo, brand, name or slogan, and never add the logo as an "
    "overlay, sticker, watermark or floating graphic. No captions or other text."
)
_PLAIN_RULE = (
    "Branding: every object in the scene is plain and unbranded, including vehicles, packaging, uniforms, signs, screens and documents. "
    "Never write the company's name and never invent a logo, brand, name or slogan."
)


def realistic_prompt(prompt: str) -> str:
    """Appends the realism style directive to a scene description."""
    return f"{prompt.strip()}\n\n{REALISTIC_STYLE}"        # always: images are real-world photographs, never cartoons or illustrations


def _closest_supported_size(width: int | None, height: int | None) -> str:
    """gpt-image-1 only accepts a fixed set of sizes — maps an arbitrary
    requested width/height to the closest one rather than failing the
    whole request over an unsupported exact size. Defaults to square,
    the normal case for a social media poster."""
    if not width or not height:
        return "1024x1024"
    ratio = width / height
    if ratio > 1.2:
        return "1536x1024"  # landscape
    if ratio < 0.83:
        return "1024x1536"  # portrait
    return "1024x1024"  # square


def _takes_any_size(model: str) -> bool:
    # gpt-image-2 and later accept any WIDTHxHEIGHT in multiples of 16; earlier models only the three fixed sizes.
    found = re.match(r"gpt-image-(\d+(?:\.\d+)?)", model or "")
    return bool(found) and float(found.group(1)) >= 2


def _request_size(model: str, width: int | None, height: int | None, exact: bool) -> str:
    """`exact`: the image keeps the requested shape, so nothing has to be cut off later (a designed poster carries its own
    text right up to its edges)."""
    if exact and width and height and _takes_any_size(model):
        w = max(16, round(width / 16) * 16)
        return f"{w}x{max(16, round(w * height / width / 16) * 16)}"
    return _closest_supported_size(width, height)


def _edit_model() -> str:
    return os.getenv("OPENAI_IMAGE_EDIT_MODEL", OPENAI_IMAGE_MODEL)


def keeps_exact_shape(*, from_photos: bool) -> bool:
    return _takes_any_size(_edit_model() if from_photos else OPENAI_IMAGE_MODEL)


def _size_refused(resp, size: str, width: int | None, height: int | None) -> bool:
    return resp.status_code == 400 and "size" in resp.text.lower() and size != _closest_supported_size(width, height)


def generate_image_from_prompt(prompt: str, *, width: int | None = None, height: int | None = None, styled: bool = True,
                               exact: bool = False) -> bytes:
    """Generates one image from a text prompt (e.g. a calendar post's
    visual_suggestion — unchanged from before, this function's only job
    is to turn that same text into an image differently) and returns the
    raw image bytes.

    Raises OpenAIImageError on any failure (missing API key, request
    failure, unexpected response shape) — callers should catch this
    specifically, same pattern as ImageGenerationError from the Bedrock
    service this replaces for posters.
    """
    if not OPENAI_API_KEY:
        raise OpenAIImageError(
            "OPENAI_API_KEY is not configured — set it as an environment variable before generating posters."
        )

    size = _request_size(OPENAI_IMAGE_MODEL, width, height, exact)
    body = {
        "model": OPENAI_IMAGE_MODEL,
        # A designed poster carries its own text, so it must not get the "no text in the image" photo style.
        "prompt": realistic_prompt(prompt) if styled else prompt.strip(),
        "size": size,
        "n": 1,
    }
    if OPENAI_IMAGE_MODEL.startswith("gpt-image"):
        body["quality"] = os.getenv("OPENAI_IMAGE_QUALITY", "low")  # low | medium | high | auto
    headers = {"Authorization": f"Bearer {OPENAI_API_KEY}", "Content-Type": "application/json"}

    try:
        resp = requests.post(OPENAI_IMAGES_URL, json=body, headers=headers, timeout=_REQUEST_TIMEOUT)
        if _size_refused(resp, size, width, height):
            logger.warning(f"[image] {OPENAI_IMAGE_MODEL} refused size {size}, using a standard size: {resp.text[:200]}")
            body["size"] = _closest_supported_size(width, height)
            resp = requests.post(OPENAI_IMAGES_URL, json=body, headers=headers, timeout=_REQUEST_TIMEOUT)
    except requests.RequestException as e:
        raise OpenAIImageError(f"Could not reach OpenAI's image API: {e}")

    if resp.status_code != 200:
        detail = ""
        try:
            detail = resp.json().get("error", {}).get("message", "")
        except ValueError:
            detail = resp.text[:300]
        raise OpenAIImageError(f"OpenAI image generation failed (status {resp.status_code}): {detail}")

    return _image_bytes_from_response(resp)


def _image_bytes_from_response(resp) -> bytes:
    try:
        data = resp.json()["data"][0]
    except (KeyError, IndexError, ValueError) as e:
        raise OpenAIImageError(f"Unexpected response shape from OpenAI's image API: {e}")

    # gpt-image-1 returns base64-encoded image data directly (b64_json);
    # some other OpenAI image models instead return a temporary "url" to
    # download from — support both rather than assuming one.
    if "b64_json" in data and data["b64_json"]:
        try:
            return base64.b64decode(data["b64_json"])
        except Exception as e:
            raise OpenAIImageError(f"Could not decode OpenAI's base64 image data: {e}")

    if "url" in data and data["url"]:
        try:
            img_resp = requests.get(data["url"], timeout=_REQUEST_TIMEOUT)
            img_resp.raise_for_status()
            return img_resp.content
        except requests.RequestException as e:
            raise OpenAIImageError(f"Could not download the generated image from OpenAI: {e}")

    raise OpenAIImageError("OpenAI's image API response contained neither b64_json nor url data.")


OPENAI_IMAGE_EDITS_URL = "https://api.openai.com/v1/images/edits"
_EDIT_TIMEOUT = 150.0


def photo_edit_prompt(scene: str, *, heading_space: bool = False, space_hint: str = "") -> str:
    """Instruction for building an image FROM the customer's real photographs."""
    parts = [
        "The attached images are real photographs supplied by the business owner. Build ONE polished, realistic social media image from them.",
        "Keep the real people, products, vehicles, premises and surroundings exactly as they appear — do not replace them with invented ones, "
        "do not change faces, and do not add logos or text. You may crop, straighten, balance light and colour, and place them in a clean, attractive composition.",
        f"What the image should convey: {scene.strip()[:900]}",
        "Leave the bottom 15% of the frame uncluttered (a contact bar is added there)."
        + (f" Composition: {space_hint}" if space_hint else " Also leave the top 30% uncluttered (a headline is added there)." if heading_space else ""),
        "Style: a realistic photograph with natural lighting, true-to-life colour and editorial quality. Never a cartoon, illustration, drawing or 3D render. No text, captions, logos or watermarks.",
    ]
    return "\n".join(parts)


def generate_scene(scene: str, logo: bytes | None, *, width: int | None = None, height: int | None = None) -> bytes:
    """A photograph made by the AI in which the company's branding, where it shows at all, is the customer's own logo."""
    reference = logo_reference(logo)
    if reference:
        try:
            return edit_image_from_photos(f"{scene.strip()}\n\n{_LOGO_RULE}\n\n{_PHOTO_STYLE}", [reference],
                                          width=width, height=height, fidelity="high")
        except OpenAIImageError as e:
            logger.warning(f"[image] could not use the logo, making a plain scene instead: {e}")
    return generate_image_from_prompt(f"{scene.strip()}\n\n{_PLAIN_RULE}", width=width, height=height)


def edit_image_from_photos(prompt: str, photos: list[bytes], *, width: int | None = None, height: int | None = None,
                           fidelity: str | None = None, exact: bool = False) -> bytes:
    """Makes one image from the customer's own photographs (OpenAI image edits, several inputs allowed) and returns
    the raw image bytes. Raises OpenAIImageError on any failure."""
    if not OPENAI_API_KEY:
        raise OpenAIImageError("OPENAI_API_KEY is not configured — set it as an environment variable before generating images.")
    if not photos:
        raise OpenAIImageError("No photos were supplied.")
    model = _edit_model()
    size = _request_size(model, width, height, exact)
    data = {"model": model, "prompt": prompt, "size": size, "n": "1"}
    if model.startswith("gpt-image"):
        data["quality"] = os.getenv("OPENAI_IMAGE_QUALITY", "low")
        data["input_fidelity"] = fidelity or os.getenv("OPENAI_INPUT_FIDELITY", "low")   # keep the real subjects faithful
    headers = {"Authorization": f"Bearer {OPENAI_API_KEY}"}
    field = "image[]" if len(photos) > 1 or model.startswith("gpt-image") else "image"

    def attempt(payload: dict):
        files = [(field, (f"photo{i + 1}.jpg", raw, "image/jpeg")) for i, raw in enumerate(photos)]
        return requests.post(OPENAI_IMAGE_EDITS_URL, data=payload, files=files, headers=headers, timeout=_EDIT_TIMEOUT)

    try:
        resp = attempt(data)
        if resp.status_code == 400 and "input_fidelity" in resp.text and "input_fidelity" in data:
            data.pop("input_fidelity")          # an older image model that does not know the option
            resp = attempt(data)
        if _size_refused(resp, size, width, height):
            logger.warning(f"[image] {model} refused size {size} for photos, using a standard size: {resp.text[:200]}")
            data["size"] = _closest_supported_size(width, height)
            resp = attempt(data)
    except requests.RequestException as e:
        raise OpenAIImageError(f"Could not reach OpenAI's image API: {e}")
    if resp.status_code != 200:
        detail = ""
        try:
            detail = resp.json().get("error", {}).get("message", "")
        except ValueError:
            detail = resp.text[:300]
        raise OpenAIImageError(f"OpenAI image generation failed (status {resp.status_code}): {detail}")
    return _image_bytes_from_response(resp)
