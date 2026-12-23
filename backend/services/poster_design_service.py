from __future__ import annotations

import io
import logging
import re

from PIL import Image, ImageFilter, ImageOps

from services.bedrock_service import TokenUsageTracker, _converse, _parse_json
from services.brand_overlay import designed_footer_height

logger = logging.getLogger(__name__)

# 4:5 portrait is the largest shape Instagram and Facebook show in the feed.
FEED_SIZE = (1080, 1350)
# When the image model can make this exact shape, it draws only the part above the contact bar, so none of its text can end up
# under the bar and nothing is cut off.
PICTURE_SIZE = (FEED_SIZE[0], FEED_SIZE[1] - designed_footer_height(*FEED_SIZE))

FORMATS = {
    "photo-panel": "a striking real photograph fills most of the poster; the text sits on a clean panel or on a calm area of the photo",
    "checklist": "a styled checklist, notepad or clipboard with tick boxes for the points, placed in a real-world scene",
    "info-card": "a neat card, sheet or menu that lists what is included, placed in a real-world scene",
    "split-screen": "two or three panels side by side, each showing one option, service or step",
    "tips": "numbered tips with simple icons arranged around a real photograph",
    "announcement": "a bold headline over a dramatic real photograph, very few words",
}

_SYSTEM = """You are a senior social media designer at a marketing agency. You plan posters that look like polished,
agency-made Instagram and Facebook posts, never like generic stock images. Respond with ONLY valid JSON: no markdown, no commentary."""


def _clean(value, limit: int) -> str:
    text = re.sub(r"\s+", " ", str(value or "")).strip().strip('"')
    if len(text) > limit:
        text = text[:limit].rsplit(" ", 1)[0].rstrip(",;:-")
    return text.strip()


def write_brief(*, company: str, industry: str, market: str, website: str, about: str, caption: str, cta: str,
                heading: str, subheading: str, visual: str, brand_colour: str, has_photos: bool, exact_shape: bool,
                usage_tracker: TokenUsageTracker | None = None, language: str = "") -> dict:
    """`exact_shape`: as for image_prompt."""
    formats = "\n".join(f'  - "{k}": {v}' for k, v in FORMATS.items())
    bar_note = "" if exact_shape else " The bottom fifth stays completely empty (a contact bar goes there), so the button sits above it."
    photos_note = ("The poster must be built around the business's own photographs (they are attached to the image request), "
                   "so describe how to frame and place them rather than inventing a new scene.\n") if has_photos else ""
    from core.languages import is_english, name_of
    lang_rule = (f"- Write every word on the poster (headline, subline, points and button) in {name_of(language)}, in its own script, spelled correctly and naturally, "
                 "the way a native speaker would write it on a real poster. The picture description below stays in English.") if not is_english(language) \
        else "- Write every word on the poster in the same language as the caption."
    prompt = f"""Business: {company or 'the business'}{f' ({industry})' if industry and industry != 'General' else ''}
Market: {market or 'not given'}   Website: {website or 'not given'}
What the business does: {about or 'not given'}
Brand colour (from its logo): {brand_colour}
Post caption: {caption[:900]}
Call to action: {cta or 'not given'}
Suggested heading: {heading or 'not given'}
Suggested subheading: {subheading or 'not given'}
Picture idea: {visual[:500]}
{photos_note}
Plan ONE finished portrait poster for this post, the way a skilled designer would build it in Canva.
{lang_rule}
- "format": the one that suits this message best:
{formats}
- "headline": at most 7 words, punchy, based on the suggested heading.
- "subline": at most 14 words.
- "points": 0 to 4 short points (at most 7 words each) that the caption actually supports; [] when the format needs none.
  A point never repeats the headline or the button.
- "button": a call to action of at most 5 words.
- "scene": 2 to 4 sentences describing the picture in detail: who is in it (people who fit this market), where (a real place
  that fits this market and business), what they are doing, objects that show this exact service, the camera angle and the light.
  Specific to this business, never generic stock.
- "layout": at most 2 short sentences on where the headline, picture, points and button sit.{bar_note}
- "style": one sentence on colours (the brand colour as the main accent), typography and mood.
- Never invent prices, discounts, numbers, client names, awards or reviews that are not in the caption.
- No phone numbers, emails, web addresses or logos anywhere: they are added separately.

Return {{"format": "...", "headline": "...", "subline": "...", "points": ["..."], "button": "...", "scene": "...", "layout": "...", "style": "..."}}"""
    data = _parse_json(_converse(_SYSTEM, prompt, max_tokens=900, usage_tracker=usage_tracker))
    if not isinstance(data, dict):
        raise ValueError("the poster brief was not a JSON object")
    points = data.get("points") if isinstance(data.get("points"), list) else []
    brief = {
        "format": data.get("format") if data.get("format") in FORMATS else "photo-panel",
        "headline": _clean(data.get("headline"), 80) or _clean(heading, 80),
        "subline": _clean(data.get("subline"), 140),
        "points": [p for p in (_clean(x, 70) for x in points[:4]) if p],
        "button": _clean(data.get("button"), 40),
        "scene": _clean(data.get("scene"), 900) or _clean(visual, 700),
        "layout": _clean(data.get("layout"), 600),
        "style": _clean(data.get("style"), 400),
    }
    if brief["button"]:
        brief["points"] = [p for p in brief["points"] if brief["button"].lower() not in p.lower()]
    if not brief["headline"] or not brief["scene"]:
        raise ValueError("the poster brief had no headline or scene")
    return brief


EDGE_RULES_EXACT = "- Keep a clear margin around all text: no word touches or runs past an edge of the canvas.\n"
EDGE_RULES_CROPPED = (
    "- The top 10% of the canvas will be cut off: fill it with background only.\n"
    "- The bottom 20% of the canvas will be cut off and covered by a contact bar: fill it with plain, simple background only. "
    "No text, button, icon or important object there.\n"
)


def image_prompt(brief: dict, *, company: str, has_photos: bool, exact_shape: bool) -> str:
    """`exact_shape`: the picture is made at PICTURE_SIZE and nothing is cut off or covered; otherwise to_feed_portrait trims
    its top and bottom and the contact bar covers its lower part."""
    text = [f'Headline: "{brief["headline"]}"']
    if brief["subline"]:
        text.append(f'Subline: "{brief["subline"]}"')
    if brief["points"]:
        text.append("Points, each on its own line with a tick or a small simple icon:")
        text += [f'- "{p}"' for p in brief["points"]]
    if brief["button"]:
        text.append(f'Button: "{brief["button"]}"')
    picture = (
        "Main picture: use the attached photographs. Keep the real people, products, vehicles and premises exactly as they appear: "
        "do not replace them and do not change faces. You may crop them, place them in frames or panels, and balance light and colour. "
        f"Scene notes: {brief['scene']}"
    ) if has_photos else f"Main picture: {brief['scene']}"
    parts = [
        f"Design a finished, professional social media poster for {company or 'a business'}, portrait format, ready to post on "
        "Instagram and Facebook. It must look like the work of a skilled graphic designer: a clear visual hierarchy, generous margins, "
        "modern typography and a real photograph as the main visual.",
        f"Poster type: {FORMATS[brief['format']]}.",
        picture,
    ]
    if brief["layout"]:
        parts.append(f"Layout: {brief['layout']}")
    if brief["style"]:
        parts.append(f"Style: {brief['style']}")
    parts.append("Print exactly this text and no other words. Spell every word exactly as written:\n" + "\n".join(text))
    parts.append(
        "Rules:\n"
        + (EDGE_RULES_EXACT if exact_shape else EDGE_RULES_CROPPED)
        + "- All text is large, sharp and easy to read on a phone.\n"
        "- Never add a logo, a company name, a phone number, an email address, a web address, a watermark or any other words.\n"
        "- People, places and objects look like a real photograph, never a cartoon, an illustration or a 3D render. Small flat icons "
        "and simple graphic shapes are fine."
    )
    return "\n\n".join(parts)


def _cover(img: Image.Image, size: tuple[int, int]) -> Image.Image:
    w, h = img.size
    target = size[0] / size[1]
    if w / h > target:
        nw = round(h * target)
        x = (w - nw) // 2
        img = img.crop((x, 0, x + nw, h))
    else:
        nh = round(w / target)
        y = (h - nh) // 2
        img = img.crop((0, y, w, y + nh))
    return img.resize(size, Image.LANCZOS)


def to_feed_portrait(image_bytes: bytes, *, above_bar: bool = False) -> bytes:
    """`above_bar`: the image is the PICTURE_SIZE part above the contact bar."""
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(image_bytes))).convert("RGB")
    if above_bar:
        picture = _cover(img, PICTURE_SIZE)
        bar = FEED_SIZE[1] - PICTURE_SIZE[1]
        img = Image.new("RGB", FEED_SIZE)
        img.paste(picture, (0, 0))
        # The strip under the bar shows faintly through it, and fully around the floating bar style: a blurred mirror of the
        # picture's lower edge reads as the scene fading out, with no readable text in it.
        edge = ImageOps.flip(picture.crop((0, PICTURE_SIZE[1] - bar, FEED_SIZE[0], PICTURE_SIZE[1])))
        img.paste(edge.filter(ImageFilter.GaussianBlur(bar // 4)), (0, PICTURE_SIZE[1]))
    else:
        img = _cover(img, FEED_SIZE)
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def colour_hex(rgb: tuple[int, int, int]) -> str:
    return "#{:02x}{:02x}{:02x}".format(*rgb)
