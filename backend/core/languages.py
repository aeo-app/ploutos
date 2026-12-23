"""core/languages.py — the languages a customer can pick for posters, reels, captions and blogs.

`latin`: the server's own fonts (contact bar, heading boxes, subtitles) can draw the script. For other scripts the reel keeps its
voiceover but leaves out the text the server itself would draw (a heading box in a font without those letters shows empty squares);
a font that does cover the script can be installed on the reel engine and named in REELS_FONT_<CODE> (e.g. REELS_FONT_HI=NotoSansDevanagari-Bold.ttf).
"""
from __future__ import annotations

import os

# code: (name, Azure neural voice for the reel, video_language, latin script)
LANGUAGES: dict[str, tuple[str, str, str, bool]] = {
    "en": ("English", "", "en-US", True),
    "hi": ("Hindi", "hi-IN-SwaraNeural-Female", "hi-IN", False),
    "ml": ("Malayalam", "ml-IN-SobhanaNeural-Female", "ml-IN", False),
    "ta": ("Tamil", "ta-IN-PallaviNeural-Female", "ta-IN", False),
    "te": ("Telugu", "te-IN-ShrutiNeural-Female", "te-IN", False),
    "kn": ("Kannada", "kn-IN-SapnaNeural-Female", "kn-IN", False),
    "mr": ("Marathi", "mr-IN-AarohiNeural-Female", "mr-IN", False),
    "bn": ("Bengali", "bn-IN-TanishaaNeural-Female", "bn-IN", False),
    "gu": ("Gujarati", "gu-IN-DhwaniNeural-Female", "gu-IN", False),
    "ar": ("Arabic", "ar-SA-ZariyahNeural-Female", "ar-SA", False),
    "es": ("Spanish", "es-ES-ElviraNeural-Female", "es-ES", True),
    "fr": ("French", "fr-FR-DeniseNeural-Female", "fr-FR", True),
    "de": ("German", "de-DE-KatjaNeural-Female", "de-DE", True),
    "pt": ("Portuguese", "pt-BR-FranciscaNeural-Female", "pt-BR", True),
    "id": ("Indonesian", "id-ID-GadisNeural-Female", "id-ID", True),
    "ms": ("Malay", "ms-MY-YasminNeural-Female", "ms-MY", True),
    "zh": ("Chinese (Simplified)", "zh-CN-XiaoxiaoNeural-Female", "zh-CN", False),
    "ja": ("Japanese", "ja-JP-NanamiNeural-Female", "ja-JP", False),
}


def resolve(language: str | None) -> str:
    """A language code ('hi') or name ('Hindi') -> its code; '' / unknown -> 'en'."""
    s = str(language or "").strip().lower()
    if s in LANGUAGES:
        return s
    for code, (name, *_rest) in LANGUAGES.items():
        if s == name.lower():
            return code
    return "en"


def name_of(language: str | None) -> str:
    return LANGUAGES[resolve(language)][0]


def is_english(language: str | None) -> bool:
    return resolve(language) == "en"


def voice_for(language: str | None) -> str:
    return LANGUAGES[resolve(language)][1]


def video_language(language: str | None) -> str:
    return LANGUAGES[resolve(language)][2]


def font_for(language: str | None) -> str:
    """The subtitle font file on the reel engine for this language ('' = the default one)."""
    code = resolve(language)
    return os.getenv(f"REELS_FONT_{code.upper()}", "") if not LANGUAGES[code][3] else ""


def server_can_draw(language: str | None) -> bool:
    """True when the server's fonts cover this language's script (the default fonts are Latin only)."""
    return LANGUAGES[resolve(language)][3]


def options() -> list[dict]:
    return [{"code": c, "name": v[0]} for c, v in LANGUAGES.items()]
