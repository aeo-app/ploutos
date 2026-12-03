from __future__ import annotations

import logging
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from typing import Optional
from urllib.parse import parse_qsl, quote_plus, urlencode, urlparse, urlunparse

import requests
from bs4 import BeautifulSoup

from db import get_aeo_state, get_analysis, get_insight, list_analyses, save_insight
from models.aeo_models import AeoMentionPage, AeoMentionsResponse
from services.ai_checks.answer import host_of, same_site
from services.ai_checks.reader import name_key
from services.analysis_jobs import ANSWERS

logger = logging.getLogger(__name__)

CACHE = "get_mentioned"
CACHE_VERSION = 2
FREE_PAGES = 2
MAX_PAGES = 60
FETCH_WORKERS = 6
FETCH_TIMEOUT = 8
MAX_HTML_BYTES = 1_500_000
# Pages that build themselves with scripts come back nearly empty, which is not a real read of the page.
MIN_TEXT_CHARS = 300
MAX_EXAMPLES = 3
SAME_BUSINESS_RATIO = 0.8
_UA = "Mozilla/5.0 (compatible; AEO-APP/1.0; +https://aeo-app.com)"

# The AI tools' own pages (search results, redirect links) are not places a business can be mentioned.
_SKIP_HOSTS = ("vertexaisearch.cloud.google.com", "bing.com", "chatgpt.com", "openai.com", "perplexity.ai",
               "claude.ai", "anthropic.com", "gemini.google.com", "webcache.googleusercontent.com", "translate.google.com")

# These need a login or block automated reading, so they are shown without checking who they name.
_NO_FETCH = ("reddit.com", "facebook.com", "instagram.com", "tiktok.com", "linkedin.com", "x.com", "twitter.com",
             "quora.com", "youtube.com", "youtu.be", "threads.net", "pinterest.com", "lemon8-app.com")

_FORUM_HOSTS = ("reddit.com", "quora.com", "stackexchange.com", "stackoverflow.com", "hardwarezone.com.sg",
                "singaporeexpats.com", "expat.com", "internations.org", "mumsnet.com", "lowyat.net", "kaskus.co.id",
                "pantip.com", "team-bhp.com", "teamblind.com", "whirlpool.net.au", "producthunt.com")
_SOCIAL_HOSTS = ("facebook.com", "instagram.com", "tiktok.com", "youtube.com", "youtu.be", "linkedin.com", "x.com",
                 "twitter.com", "pinterest.com", "lemon8-app.com", "threads.net")
# Help, developer and company pages of the social networks are not posts anyone can join.
_NOT_POSTS = ("developers.", "business.", "help.", "about.", "support.", "transparency.", "investors.", "newsroom.")
_DIRECTORY_HOSTS = ("tripadvisor.", "yelp.", "maps.google.", "chope.co", "tablecheck.com", "opentable.", "zomato.com",
                    "swiggy.com", "booking.com", "agoda.com", "expedia.", "airbnb.", "justdial.com", "sulekha.com",
                    "indiamart.com", "trustpilot.com", "glassdoor.", "clutch.co", "goodfirms.co", "g2.com",
                    "capterra.", "yellowpages", "hotfrog.", "foursquare.com", "burpple.com", "quandoo.", "eatigo.com",
                    "klook.com", "kkday.com", "practo.com", "lybrate.com", "99acres.com", "propertyguru.",
                    "magicbricks.com", "houzz.", "homify.", "thumbtack.com", "angi.com", "bark.com", "carousell.",
                    "fiverr.com", "upwork.com", "toptal.com", "indeed.com", "hipages.com.au", "productreview.com.au",
                    "truelocal.com.au", "yell.com", "checkatrade.com", "bbb.org", "seek.com", "sirelo.",
                    "makemytrip.", "goibibo.", "cleartrip.", "trivago.", "hotels.com")
_GOVERNMENT = re.compile(r"(^|\.)(gov|govt|gob|gouv|mil)(\.|$)")
_GOOGLE = re.compile(r"(^|\.)google\.(com|co|[a-z]{2})(\.[a-z]{2})?$")
_LIST_WORDS = re.compile(r"\b(best|top|must[- ]try|ranked|ranking|alternatives|recommended)\b", re.I)
_FORUM_PATH = re.compile(r"/(forum|forums|community|threads?|discussion|topic|t)/|showtopic", re.I)
_TRACKING_PARAM = re.compile(r"^(utm_|fbclid$|gclid$|srsltid$|ref$)", re.I)

# Discussions and posts first, then lists the customer can ask to join, then directories to list on.
_GROUP = {"forum": 0, "social": 0, "list": 1, "directory": 2}
ACTIONS = {
    "forum": "Join this discussion with real experience. Say who you are and follow the forum's rules.",
    "social": "Leave a helpful comment on this post, or reach out to the creator about featuring you.",
    "list": "Ask the writer to add you to this list, and show why you deserve a spot.",
    "directory": "Create or complete your listing here, then ask happy customers for reviews.",
}

_build_locks: dict[str, threading.Lock] = {}
_build_locks_guard = threading.Lock()


@dataclass
class _Page:
    url: str
    host: str
    title: str = ""
    site_only: bool = False
    kind: str = ""
    questions: list[str] = field(default_factory=list)
    engines: set[str] = field(default_factory=set)
    competitors: list[str] = field(default_factory=list)
    you_named: Optional[bool] = None
    checked: bool = False

    @property
    def weight(self) -> int:
        return 3 * len(self.questions) + 2 * len(self.engines)


@dataclass
class _Context:
    company: str
    domain: str
    rivals: list[tuple[str, str]]
    keywords: dict[str, str]


def mentions_for(user_id: str, full: bool) -> AeoMentionsResponse:
    saved = get_insight(user_id, ANSWERS) or {}
    if not saved.get("answers"):
        return AeoMentionsResponse()
    cached = get_insight(user_id, CACHE) or {}
    if not _is_current(cached, saved):
        # The page asks twice when it opens; the second request waits and reuses the first build.
        with _user_lock(user_id):
            cached = get_insight(user_id, CACHE) or {}
            if not _is_current(cached, saved):
                cached = build_and_save(user_id, saved)
    pages = [AeoMentionPage(**p) for p in cached.get("pages") or []]
    shown = pages if full else pages[:FREE_PAGES]
    return AeoMentionsResponse(
        checked_at=cached.get("checked_at", ""), pages=shown, total=len(pages), locked=len(pages) - len(shown),
        kinds=cached.get("kinds") or {},
        competitor_pages=sum(1 for p in pages if p.competitors and p.you_named is not True),
        named_pages=sum(1 for p in pages if p.you_named is True),
    )


def build_and_save(user_id: str, saved: Optional[dict] = None) -> dict:
    saved = saved if saved is not None else (get_insight(user_id, ANSWERS) or {})
    ctx = _context(user_id, saved.get("analysis_id", ""))
    pages = []
    for page in _collect(saved.get("answers") or {}, ctx):
        page.kind = _kind(page) or ""
        if page.kind:
            pages.append(page)
    pages = sorted(_one_per_directory(pages), key=lambda p: -p.weight)[:MAX_PAGES]
    _check_pages(pages, ctx)
    rows = [_row(p, ctx) for p in sorted(pages, key=_rank)]
    kinds: dict[str, int] = {}
    for r in rows:
        kinds[r.kind] = kinds.get(r.kind, 0) + 1
    doc = {"version": CACHE_VERSION, "analysis_id": saved.get("analysis_id", ""),
           "checked_at": saved.get("checked_at", ""), "pages": [r.model_dump() for r in rows], "kinds": kinds}
    save_insight(user_id, CACHE, doc)
    return doc


def _is_current(cached: dict, saved: dict) -> bool:
    return (cached.get("version"), cached.get("analysis_id"), cached.get("checked_at")) == (
        CACHE_VERSION, saved.get("analysis_id"), saved.get("checked_at"))


def _user_lock(user_id: str) -> threading.Lock:
    with _build_locks_guard:
        return _build_locks.setdefault(user_id, threading.Lock())


def _safe_host(value: str) -> str:
    try:
        return host_of(value)
    except ValueError:  # text like "[PDF] Title" reads as a broken web address
        return ""


def _on(host: str, hosts: tuple[str, ...]) -> bool:
    return any(host == h or host.endswith("." + h) for h in hosts)


def _shared_platform(host: str) -> bool:
    return (_on(host, _FORUM_HOSTS) or _on(host, _SOCIAL_HOSTS) or any(h in host for h in _DIRECTORY_HOSTS)
            or bool(_GOOGLE.search(host)))


def _is_customer(name: str, rival_domain: str, company: str, domain: str) -> bool:
    if rival_domain and domain and same_site(rival_domain, domain):
        return True
    key, mine = name_key(name), name_key(company)
    if len(mine) >= 3 and (key == mine or (len(mine) >= 5 and mine in key)):
        return True
    site = name_key(_safe_host(domain).split(".")[0]) if domain else ""
    # Spelling varies between the name and the web address ("Pepper & Clove" on peppernclove.com).
    return len(site) >= 5 and SequenceMatcher(None, site, key[: len(site) + 3]).ratio() >= SAME_BUSINESS_RATIO


def _context(user_id: str, analysis_id: str) -> _Context:
    item = get_analysis(user_id, analysis_id) if analysis_id and analysis_id != "save-failed" else None
    if not item:
        latest = (list_analyses(user_id, analysis_type="aeo_prompts", limit=1) or {}).get("items") or []
        item = get_analysis(user_id, latest[0]["analysis_id"]) if latest else None
    item = item or {}
    result, request = item.get("result") or {}, item.get("request") or {}
    company = result.get("company") or item.get("company_name") or ""
    domain = _safe_host(request.get("url") or item.get("url") or "")
    rivals = [(c.get("name", ""), c.get("domain", "")) for c in result.get("competitors") or []
              if c.get("name") and not c.get("is_you")]
    try:
        state = get_aeo_state(user_id) or {}
    except Exception as e:  # noqa: BLE001 — the analysis competitors are enough on their own
        logger.warning(f"[mentions] could not read saved competitors for user={user_id}: {e}")
        state = {}
    rivals += [(c.get("name", ""), c.get("domain", "")) for c in state.get("custom_competitors") or []
               if isinstance(c, dict) and c.get("name")]
    hidden = {name_key(n) for n in state.get("hidden_competitors") or []}
    seen, kept = set(), []
    for name, rival_domain in rivals:
        key = name_key(name)
        if not key or key in hidden or key in seen or _is_customer(name, rival_domain, company, domain):
            continue
        seen.add(key)
        site = _safe_host(rival_domain or "")
        # A listing site saved as a competitor's website (booking.com for a hotel) is not the competitor's own site.
        kept.append((name, "" if _shared_platform(site) else site))
    return _Context(
        company=company, domain=domain, rivals=kept,
        keywords={p.get("text", ""): p.get("keyword", "") for p in result.get("prompts") or []},
    )


def _clean_url(url: str) -> tuple[str, str, bool]:
    parts = urlparse(url if "//" in url else "https://" + url)
    query = urlencode([(k, v) for k, v in parse_qsl(parts.query) if not _TRACKING_PARAM.match(k)])
    path = parts.path.rstrip("/")
    clean = urlunparse((parts.scheme or "https", parts.netloc.lower(), path or "/", "", query, ""))
    return clean, host_of(clean), not path and not query


def _skipped(host: str, path: str, ctx: _Context) -> bool:
    if not host or _on(host, _SKIP_HOSTS) or _GOVERNMENT.search(host):
        return True
    if _GOOGLE.search(host) and not (host.startswith("maps.") or path.startswith("/maps")):
        return True
    if ctx.domain and same_site(host, ctx.domain):
        return True
    return any(d and same_site(host, d) for _, d in ctx.rivals)


def _collect(answers: dict, ctx: _Context) -> list[_Page]:
    pages: dict[str, _Page] = {}
    for question, by_engine in answers.items():
        for engine, answer in (by_engine or {}).items():
            for src in (answer or {}).get("sources") or []:
                try:
                    url, host, site_only = _clean_url(str(src.get("url") or ""))
                except ValueError:
                    continue
                if _skipped(host, urlparse(url).path, ctx):
                    continue
                same_page = re.sub(r"^https?://(www\.)?", "", url)
                page = pages.setdefault(same_page, _Page(url=url, host=host, site_only=site_only))
                title = str(src.get("title") or "").strip()
                if title and not page.title and _safe_host(title) != host:
                    page.title = title
                if question not in page.questions:
                    page.questions.append(question)
                page.engines.add(engine)
    return list(pages.values())


def _kind(page: _Page) -> Optional[str]:
    host, path = page.host, urlparse(page.url).path
    is_forum = (_on(host, _FORUM_HOSTS) or host.startswith(("forum.", "forums.", "community."))
                or (host.endswith("facebook.com") and path.startswith("/groups"))
                or ("tripadvisor." in host and "showtopic" in path.lower()))
    if is_forum:
        return None if page.site_only else "forum"
    if _on(host, _SOCIAL_HOSTS):
        return None if page.site_only or host.startswith(_NOT_POSTS) else "social"
    if any(h in host for h in _DIRECTORY_HOSTS) or (_GOOGLE.search(host) and (host.startswith("maps.") or path.startswith("/maps"))):
        return "directory"
    if page.site_only:
        return None
    if _FORUM_PATH.search(path):
        return "forum"
    if _LIST_WORDS.search(page.title) or _LIST_WORDS.search(path.replace("-", " ")):
        return "list"
    return None


def _one_per_directory(pages: list[_Page]) -> list[_Page]:
    kept: list[_Page] = []
    first_on_site: dict[str, _Page] = {}
    for page in sorted(pages, key=lambda p: (p.site_only, -p.weight)):
        first = first_on_site.get(page.host) if page.kind == "directory" else None
        if first is None:
            if page.kind == "directory":
                first_on_site[page.host] = page
            kept.append(page)
            continue
        first.questions += [q for q in page.questions if q not in first.questions]
        first.engines |= page.engines
    return kept


def _fetchable(page: _Page) -> bool:
    return not page.site_only and not _on(page.host, _NO_FETCH)


def _page_text(url: str) -> Optional[tuple[str, str]]:
    try:
        with requests.get(url, headers={"User-Agent": _UA, "Accept": "text/html"}, timeout=FETCH_TIMEOUT,
                          stream=True, allow_redirects=True) as r:
            if r.status_code >= 400 or "html" not in r.headers.get("Content-Type", "").lower():
                return None
            raw = r.raw.read(MAX_HTML_BYTES, decode_content=True)
    except (requests.RequestException, OSError, ValueError) as e:
        logger.info(f"[mentions] could not open {url}: {e}")
        return None
    soup = BeautifulSoup(raw, "html.parser")
    links = " ".join(a.get("href", "") for a in soup.find_all("a", href=True)).lower()
    for tag in soup(["script", "style", "noscript", "svg"]):
        tag.decompose()
    text = re.sub(r"\s+", " ", soup.get_text(" ")).strip()
    return (text, links) if len(text) >= MIN_TEXT_CHARS else None


def _name_pattern(name: str) -> Optional[re.Pattern]:
    key, words, joined = name_key(name), [], ""
    for word in re.findall(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+", name):
        words.append(word.lower())
        joined += word.lower()
        if joined == key:  # leave out "Pvt Ltd" and similar endings
            break
    if not words:
        return None
    # Whole words only ("Turing" is not in "destructuring"); spaces are optional, so "DesignCafe" matches "Design Cafe".
    return re.compile(r"(?<![a-z0-9])" + r" ?".join(map(re.escape, words)) + r"(?![a-z0-9])")


def _named(name: str, site: str, text: str, lower: str, spaced: str, links: str) -> bool:
    if site and (site in links or site in lower):
        return True
    key = name_key(name)
    if len(key) >= 6:
        pattern = _name_pattern(name)
        return bool(pattern and pattern.search(spaced))
    # Short names ("self", "Ola", "abc") are everyday words, so the website address decides when there is one.
    if site:
        return False
    return len(key) >= 3 and re.search(rf"(?<![A-Za-z0-9]){re.escape(name.strip())}(?![A-Za-z0-9])", text) is not None


def _check_pages(pages: list[_Page], ctx: _Context) -> None:
    targets = [p for p in pages if _fetchable(p)]
    with ThreadPoolExecutor(max_workers=FETCH_WORKERS) as pool:
        fetched = list(pool.map(lambda p: _page_text(p.url), targets))
    for page, got in zip(targets, fetched):
        if not got:
            continue
        text, links = got
        lower = text.lower()
        spaced = re.sub(r"[^a-z0-9]+", " ", lower)
        page.competitors = [n for n, d in ctx.rivals if _named(n, d, text, lower, spaced, links)]
        if ctx.company or ctx.domain:
            page.you_named = _named(ctx.company, ctx.domain, text, lower, spaced, links)
        page.checked = True


def _rank(p: _Page) -> tuple:
    return (_GROUP[p.kind], p.you_named is True, -(p.weight + 2 * len(p.competitors)), p.title or p.url)


def _row(p: _Page, ctx: _Context) -> AeoMentionPage:
    search_url = ""
    if p.site_only:
        topic = next((ctx.keywords.get(q) for q in p.questions if ctx.keywords.get(q)), "") or (p.questions[0] if p.questions else "")
        search_url = "https://www.google.com/search?q=" + quote_plus(f"site:{p.host} {topic}".strip())
    return AeoMentionPage(
        url=p.url, title=p.title or p.host, site=p.host, kind=p.kind, questions=len(p.questions),
        question_examples=p.questions[:MAX_EXAMPLES], engines=sorted(p.engines), competitors=p.competitors[:8],
        you_named=p.you_named, checked=p.checked, site_only=p.site_only, search_url=search_url, action=ACTIONS[p.kind],
    )
