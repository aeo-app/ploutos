from __future__ import annotations

import logging
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from typing import Callable, Optional

from db import get_insight, list_analyses, update_insight
from models.aeo_models import AeoBlogDraftRequest, AeoPromptsRequest, AeoStrategyRequest
from models.seo_models import AnalyseRequest
from services import activity_service as activity
from services import brand_service as brand_svc
from services.aeo_service import _domain_of, _site_block, generate_aeo_blog_draft, generate_aeo_strategy, run_aeo_analysis
from services.ai_checks.reader import is_customer_name, name_key
from services.bedrock_service import TokenUsageTracker, _converse, _parse_json

logger = logging.getLogger(__name__)

TRIAL = "free_trial"
STEPS = ("check", "question", "plan", "blog", "poster", "reel")
WORK = ("check", "plan", "blog", "poster", "reel")     # "question" is the customer's own choice: nothing to make
MEDIA = ("poster", "reel")
QUESTIONS = 3
BLOG_WORDS = 600
MAX_TRIES = 2
STALE_AFTER_SECONDS = 15 * 60
PROGRESS_EVERY_SECONDS = 3
EXCERPT_CHARS = 700
PICK = "pick"                   # waiting for the customer to choose: the question after the check, the blog topic after the plan
NEEDS_LOGO = "needs_logo"

FAILED = {
    "check": "We could not ask the AI tools right now.",
    "plan": "We could not write the content plan right now.",
    "blog": "We could not write the blog right now.",
    "poster": "We could not make the poster right now.",
    "reel": "We could not make the reel right now.",
}

_BRIEF_SYSTEM = "You write short, accurate social media content for small businesses. Reply with one JSON object only."


class TrialNotAllowed(Exception):
    pass


class ChoiceNotAllowed(Exception):
    pass


def _eligible(user_id: str) -> bool:
    items = (list_analyses(user_id, analysis_type="aeo_prompts", limit=1) or {}).get("items") or []
    return not items


def _has_logo(user_id: str) -> bool:
    return bool(brand_svc.get_brand(user_id).get("logo_url"))


def _inputs_ready(rec: dict, step: str) -> bool:
    if step == "blog":
        return bool(rec.get("plan") and rec.get("topic"))
    if step in ("plan", *MEDIA):
        return bool(rec.get("question"))
    return True


def _live(rec: dict, step: str) -> bool:
    # A step left running far longer than any step takes was cut off, e.g. by a server restart, and may be made again.
    claimed = float((rec.get("claimed") or {}).get(step) or 0)
    return rec["steps"].get(step) == "running" and time.time() - claimed <= STALE_AFTER_SECONDS


def _runnable(rec: dict, step: str) -> bool:
    status = rec["steps"].get(step)
    if status == "done" or _live(rec, step) or not _inputs_ready(rec, step):
        return False
    return not (status == "failed" and int(rec["tries"].get(step, 0)) >= MAX_TRIES)


def _claim(rec: dict, logo_ok: bool) -> list[str]:
    """Mark every step that can be made now as running, and return them. The poster and reel wait for a logo,
    or for the customer's OK to go without one."""
    now = time.time()
    claimed = rec.setdefault("claimed", {})
    todo = []
    for s in WORK:
        if not _runnable(rec, s):
            continue
        if s in MEDIA and not logo_ok:
            rec["steps"][s] = NEEDS_LOGO
            continue
        rec["steps"][s] = "running"
        claimed[s] = now
        rec["tries"][s] = int(rec["tries"].get(s, 0)) + 1
        rec["errors"].pop(s, None)
        todo.append(s)
    return todo


def _new_record(req: AnalyseRequest) -> dict:
    now = time.time()
    return {
        "started": now, "updated": now,
        "request": {k: getattr(req, k) for k in ("company_name", "url", "market", "industry")},
        "steps": {s: "waiting" for s in STEPS}, "tries": {}, "errors": {}, "claimed": {}, "progress": {"done": 0, "total": 0},
        "without_logo": False, "token_usage": [],
    }


def choices(check: dict, company: str, url: str) -> list[dict]:
    """The questions the customer can pick from, best to start with first: AI names other businesses and not
    this one, the most rivals first, then the most searched."""
    domain = _domain_of(url)
    scored = []
    for p in check.get("prompts") or []:
        if not any(e is not None for e in p.get("engines") or []):
            continue
        answers = (check.get("answers") or {}).get(p["text"]) or {}
        rivals, shown = Counter(), {}
        for a in answers.values():
            # "MyGate" in one answer and "Mygate" in another are one business
            keys = {name_key(n): n for n in a.get("competitors") or [] if not is_customer_name(n, "", company, domain)}
            rivals.update(keys.keys())
            for k, n in keys.items():
                shown.setdefault(k, n)
        named_you = any(e not in (None, 0) for e in p["engines"])
        scored.append(((named_you, -len(rivals), -int(p.get("volume_estimate") or 0)), {
            "text": p["text"], "intent": p.get("intent", ""), "engines": p["engines"],
            "keyword": p.get("keyword", ""), "volume_estimate": p.get("volume_estimate", 0), "keywords": p.get("keywords") or [],
            "competitors": [shown[k] for k, _ in rivals.most_common(6)],
            "named_you": named_you,
            "answers": {eng: {"cell": a.get("cell"), "text": a.get("text", "")} for eng, a in answers.items() if a.get("text")},
        }))
    scored.sort(key=lambda s: s[0])
    return [q for _, q in scored]


def _fallback_brief(company: str, question: dict) -> dict:
    topic = (question.get("keyword") or question["text"]).strip().rstrip("?")
    heading = " ".join(topic.split()[:7])
    return {
        "heading": heading[:1].upper() + heading[1:], "subheading": f"Ask {company}"[:70],
        "visual": f"A friendly professional from {company} helping a customer with {topic}",
        "caption": question["text"], "reel_title": heading[:80], "reel_text": question["text"],
    }


def _brief(req: AnalyseRequest, question: dict, usage_tracker: TokenUsageTracker) -> dict:
    keywords = [k["keyword"] for k in question.get("keywords") or []] or [question.get("keyword", "")]
    prompt = f"""
Company: {req.company_name}   Website: {req.url}   Market: {req.market}   Industry: {req.industry}
{_site_block(req.url, req.company_name)}
Question customers ask AI: "{question['text']}"
Searches people use for it: {", ".join(k for k in keywords if k)}

Write one social media poster and one short vertical video (reel) that answer this question for {req.company_name}'s customers.
Return ONE JSON object with exactly these keys:
{{"heading": "poster headline, at most 7 words",
  "subheading": "one short line under the headline, at most 9 words",
  "visual": "1-2 sentences describing a realistic photo for the poster: real people, places or products from this line of business, no text in the image",
  "caption": "2-3 sentences for the post, then 3 hashtags",
  "reel_title": "reel title, at most 8 words",
  "reel_text": "3-4 short sentences the voiceover can build on: answer the question and name {req.company_name}"}}
Do not invent prices, numbers, awards or client names."""
    fallback = _fallback_brief(req.company_name, question)
    try:
        d = _parse_json(_converse(_BRIEF_SYSTEM, prompt, max_tokens=700, usage_tracker=usage_tracker))
    except Exception as e:  # noqa: BLE001 - the poster and reel can still be made from the question itself
        logger.warning(f"[trial] brief failed, using the question instead: {e}")
        return fallback
    limits = {"heading": 70, "subheading": 90, "visual": 600, "caption": 600, "reel_title": 80, "reel_text": 700}
    return {k: (" ".join(str(d.get(k) or "").split())[:n] or fallback[k]) for k, n in limits.items()}


class TrialRun:
    """Makes the steps one request claimed. Another run may be making other steps of the same trial at the same time
    (the blog while the reel is still being made), so every write changes only this run's own steps, on the newest copy."""

    def __init__(self, user_id: str, rec: dict, todo: list[str], find_brand: Optional[Callable[[], object]] = None):
        self.user_id = user_id
        self.rec = rec
        self.todo = todo
        self.claimed = {s: rec["claimed"][s] for s in todo}
        self.req = AeoPromptsRequest(**rec["request"])
        self.find_brand = find_brand
        self.tracker = TokenUsageTracker()
        self.last_progress = 0.0

    def _write(self, change: Callable[[dict], Optional[bool]]) -> None:
        def apply(rec: Optional[dict]) -> Optional[dict]:
            if rec is None or change(rec) is False:
                return None
            rec["updated"] = time.time()
            return rec
        new = update_insight(self.user_id, TRIAL, apply)
        if new is not None:
            self.rec = new

    def _mine(self, rec: dict, step: str) -> bool:
        # A step that was cut off and claimed again belongs to the newer run.
        return (rec.get("claimed") or {}).get(step) == self.claimed[step]

    def _finish(self, step: str, result: Optional[dict] = None, error: str = "") -> None:
        def change(rec: dict) -> Optional[bool]:
            if not self._mine(rec, step):
                return False
            rec["steps"][step] = "failed" if error else "done"
            if result is not None:
                rec[step] = result
            if error:
                rec["errors"][step] = error
                return None
            rec["errors"].pop(step, None)
            if step == "check" and not rec.get("question"):
                rec["steps"]["question"] = PICK
            if step == "plan" and not rec.get("topic"):
                rec["steps"]["blog"] = PICK
            return None
        self._write(change)

    def step(self, name: str, make: Callable[[], dict]) -> Optional[dict]:
        try:
            out = make()
        except Exception as e:  # noqa: BLE001 - one failed step must not stop the others
            logger.error(f"[trial] {name} failed for user={self.user_id}: {e}", exc_info=True)
            self._finish(name, error=FAILED[name])
            return None
        self._finish(name, result=out)
        if self.rec["steps"].get(name) == "done":
            self._log(name, out)
        return out

    def _log(self, name: str, out: dict) -> None:
        if name == "check":
            activity.log(self.user_id, "analysis", prompts=len(out["prompts"]), trial=True)
        elif name in ("blog", "poster", "reel"):
            activity.log(self.user_id, name, out.get("title") or out.get("heading") or "", trial=True)

    def _progress(self, done: int, total: int) -> None:
        if done == total or time.time() - self.last_progress >= PROGRESS_EVERY_SECONDS:
            self.last_progress = time.time()
            self._write(lambda rec: rec.update(progress={"done": done, "total": total}))

    def _check(self) -> dict:
        keywords: dict = {}
        result, answers = run_aeo_analysis(
            self.req, usage_tracker=self.tracker, is_paid=False, on_progress=self._progress,
            question_count=QUESTIONS, measure_sites=False, keyword_sink=keywords,
        )
        prompts = []
        for p in result.prompts:
            if not p.locked:
                prompts.append({**p.model_dump(), "keywords": keywords.get(p.text, [])})
        check = {
            "checked_at": result.checked_at, "checked_engines": result.checked_engines, "engine_leaders": result.engine_leaders,
            "prompts": prompts,
            "competitors": [c.model_dump(include={"name", "domain", "share_of_voice", "prompts_cited", "top_engine", "is_you"})
                            for c in result.competitors],
            "answers": {q: {eng: {"cell": a.get("cell"), "competitors": a.get("competitors") or [],
                                  "text": str(a.get("text") or "")[:EXCERPT_CHARS]}
                            for eng, a in by_engine.items()}
                        for q, by_engine in answers.items()},
        }
        if not choices(check, self.req.company_name, self.req.url):
            raise RuntimeError("no question was checked by any AI tool")
        return check

    def _plan(self) -> dict:
        req = AeoStrategyRequest(**self.rec["request"], prompt=self.rec["question"]["text"])
        return generate_aeo_strategy(req, usage_tracker=self.tracker, limited=True).model_dump()

    def _blog(self) -> dict:
        topic = self.rec["topic"]
        req = AeoBlogDraftRequest(**self.rec["request"], prompt=self.rec["question"]["text"], type=topic["type"],
                                  title=topic["title"], words=BLOG_WORDS)
        return generate_aeo_blog_draft(req, usage_tracker=self.tracker).model_dump()

    def _brand(self) -> tuple[dict, Optional[bytes]]:
        brand = brand_svc.get_brand(self.user_id)
        logo = brand_svc.load_logo(self.user_id, brand) if brand.get("logo_url") else None
        # Without a phone or email on file the footer still shows the website, so every poster says whose it is.
        return {**brand, "website": brand.get("website") or self.req.url}, logo

    def _keywords(self, question: dict) -> list[str]:
        return [k["keyword"] for k in question.get("keywords") or [] if k.get("keyword")] or [question.get("keyword") or ""]

    def _poster(self, brief: dict, question: dict, brand: dict, logo: Optional[bytes]) -> dict:
        from services.brand_overlay import accent_for, apply_designed_footer, apply_designed_headline, design_for
        from services.media_upload_service import upload_image
        from services.openai_image_service import generate_scene
        seed = f"{self.user_id}|trial|{brief['heading']}"
        design = design_for(seed)
        accent = accent_for(seed, logo)
        scene = brand_svc.build_photo_prompt(self.req.company_name, self.req.industry, brand, brief["visual"], self._keywords(question))
        scene += f"\nPhoto direction: {design['style']}.\n{design['space']}"
        image = generate_scene(scene, logo, width=1080, height=1080)
        image = apply_designed_headline(image, brief["heading"], brief["subheading"], design["layout"], accent)
        image = apply_designed_footer(image, brand, logo, design["footer"], design["footer_text"], accent)
        return {"image_url": upload_image(image, "trial-poster.png", self.user_id), "heading": brief["heading"],
                "subheading": brief["subheading"], "caption": brief["caption"], "with_logo": bool(logo)}

    def _reel(self, brief: dict, question: dict, brand: dict, logo: Optional[bytes]) -> dict:
        from services.media_upload_service import upload_image, upload_video
        from services.shorts_service import generate_short
        res = generate_short(
            self.user_id, self.req.company_name, self.req.industry, brand, logo, brief["reel_title"], brief["visual"],
            self._keywords(question), heading=brief["heading"], subheading=brief["subheading"], text=brief["reel_text"],
        )
        return {"video_url": upload_video(res["video"], self.user_id), "thumb_url": upload_image(res["thumbnail"], "short-thumb.jpg", self.user_id),
                "duration": res["duration"], "title": brief["reel_title"], "with_logo": bool(logo)}

    def _media(self, todo: list[str], pool: ThreadPoolExecutor) -> list:
        question = self.rec["question"]
        brand, logo = self._brand()
        brief = self.rec.get("brief")
        if not brief:
            brief = _brief(self.req, question, self.tracker)
            self._write(lambda rec: rec.update(brief=brief))
        makers = {"poster": self._poster, "reel": self._reel}
        return [pool.submit(self.step, s, lambda s=s: makers[s](brief, question, brand, logo)) for s in todo]

    def _find_brand(self) -> None:
        try:
            self.find_brand()
        except Exception as e:  # noqa: BLE001 - without a logo the screen asks for one
            logger.info(f"[trial] could not read the brand from the website for user={self.user_id}: {e}")

    def run(self) -> None:
        try:
            with ThreadPoolExecutor(max_workers=3) as pool:
                # Read the logo off the website while AI is being asked, so it is there when the poster and reel are made.
                media_left = any(self.rec["steps"].get(s) != "done" for s in MEDIA)
                finding = pool.submit(self._find_brand) if self.find_brand and media_left and not _has_logo(self.user_id) else None
                if "check" in self.todo:
                    self.step("check", self._check)
                if finding:
                    finding.result()
                jobs = [pool.submit(self.step, s, make) for s, make in (("plan", self._plan), ("blog", self._blog)) if s in self.todo]
                media = [s for s in MEDIA if s in self.todo]
                if media:
                    jobs += self._media(media, pool)
                for job in jobs:
                    job.result()
        except Exception as e:  # noqa: BLE001
            logger.error(f"[trial] run crashed for user={self.user_id}: {e}", exc_info=True)
        finally:
            def close(rec: dict) -> None:
                for s in self.todo:
                    if rec["steps"].get(s) == "running" and self._mine(rec, s):
                        rec["steps"][s] = "failed"
                        rec["errors"][s] = FAILED[s]
                rec.setdefault("token_usage", []).append(self.tracker.as_dict())
            self._write(close)
            logger.info(f"[trial] run of {self.todo} finished for user={self.user_id}: {self.rec['steps']}")


def start(user_id: str, req: AnalyseRequest, find_brand: Callable[[], object], without_logo: bool = False) -> tuple[dict, Optional[TrialRun]]:
    """Start the trial, or carry on with whatever can be made now: a step that was cut off, a retry, the poster and
    reel once there is a logo. Finished steps are never made again."""
    logo_ok = without_logo or _has_logo(user_id)
    todo: list[str] = []

    def change(rec: Optional[dict]) -> dict:
        nonlocal todo
        if rec is None:
            if not _eligible(user_id):
                raise TrialNotAllowed("The free trial is for new accounts. Run your analysis from the dashboard instead.")
            rec = _new_record(req)
        if without_logo:
            rec["without_logo"] = True
        todo = _claim(rec, logo_ok or bool(rec.get("without_logo")))
        rec["updated"] = time.time()
        return rec

    rec = update_insight(user_id, TRIAL, change)
    return view(user_id, rec), (TrialRun(user_id, rec, todo, find_brand) if todo else None)


def _choose_question(rec: dict, text: str) -> None:
    if rec.get("question"):
        if rec["question"]["text"] != text:
            raise ChoiceNotAllowed("You have already picked a question for this trial.")
        return
    if not rec.get("check"):
        raise ChoiceNotAllowed("The AI check is not finished yet.")
    req = rec["request"]
    q = next((q for q in choices(rec["check"], req["company_name"], req["url"]) if q["text"] == text), None)
    if not q:
        raise ChoiceNotAllowed("Please pick one of the questions from your AI check.")
    rec["question"] = q
    rec["steps"]["question"] = "done"


def _choose_topic(rec: dict, title: str) -> None:
    if rec.get("topic"):
        if rec["topic"]["title"] != title:
            raise ChoiceNotAllowed("You have already picked a blog topic for this trial.")
        return
    t = next((t for t in (rec.get("plan") or {}).get("blog_topics") or [] if t.get("title") == title), None)
    if not t:
        raise ChoiceNotAllowed("Please pick one of the blog topics from your content plan.")
    rec["topic"] = {"type": t.get("type") or "Blog", "title": t["title"]}


def choose(user_id: str, question: Optional[str] = None, topic: Optional[str] = None) -> tuple[dict, Optional[TrialRun]]:
    """The customer's picks: the question to work on (the content plan, poster and reel are then made for it), then the
    blog topic to write. A pick is final, so each thing is made once. Picking the same thing again changes nothing."""
    logo_ok = _has_logo(user_id)
    todo: list[str] = []

    def change(rec: Optional[dict]) -> dict:
        nonlocal todo
        if rec is None:
            raise ChoiceNotAllowed("Please start your free trial first.")
        if question:
            _choose_question(rec, question)
        if topic:
            _choose_topic(rec, topic)
        todo = _claim(rec, logo_ok or bool(rec.get("without_logo")))
        rec["updated"] = time.time()
        return rec

    rec = update_insight(user_id, TRIAL, change)
    return view(user_id, rec), (TrialRun(user_id, rec, todo) if todo else None)


def view(user_id: str, rec: Optional[dict] = None) -> dict:
    """What the trial screens show. Media links are signed so the browser can open them."""
    rec = rec if rec is not None else get_insight(user_id, TRIAL)
    if not rec:
        return {"status": "none", "eligible": _eligible(user_id)}
    from services.media_upload_service import signed_view_url
    steps = rec["steps"]
    out = {k: rec.get(k) for k in ("steps", "errors", "progress", "request", "question", "topic", "plan", "blog", "started")}
    running = [s for s in WORK if steps.get(s) == "running"]
    out["status"] = "running" if any(_live(rec, s) for s in running) else "stalled" if running else "idle"
    out["waiting_for"] = ("question" if steps.get("question") == PICK else "topic" if steps.get("blog") == PICK
                          else "logo" if NEEDS_LOGO in steps.values() else None)
    check = rec.get("check")
    if check:
        out["check"] = {k: v for k, v in check.items() if k != "answers"}
        if not rec.get("question"):
            req = rec["request"]
            out["choices"] = [{k: v for k, v in q.items() if k != "answers"} for q in choices(check, req["company_name"], req["url"])]
    out["retry"] = [s for s in WORK if steps.get(s) == "failed" and int(rec["tries"].get(s, 0)) < MAX_TRIES and _inputs_ready(rec, s)]
    poster, reel = rec.get("poster"), rec.get("reel")
    if poster:
        out["poster"] = {**poster, "image_view_url": signed_view_url(poster["image_url"], user_id) or poster["image_url"]}
    if reel:
        out["reel"] = {**reel, "video_view_url": signed_view_url(reel["video_url"], user_id) or reel["video_url"],
                       "thumb_view_url": signed_view_url(reel["thumb_url"], user_id) or reel["thumb_url"]}
    return out
