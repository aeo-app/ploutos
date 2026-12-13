import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { useAeo } from './AeoContext';
import { isActingAs } from '../api/seoApi';
import { workspaceScope } from '../utils/workspace';
import './guide.css';

/* A first-time guide: boxes that point at one part of the screen at a time, with Back, Next and Skip.
   Each page has its own short tour, shown once per account in this browser, in the order a new customer
   needs them: run the analysis (or the free trial, then the full analysis) → read the dashboard → pick questions →
   content → blogs → social media.
   A tour starts only when its page shows the parts it points at; a step whose part isn't on screen is left out
   (menu steps stay, as a box in the middle).
   "How it works" on the dashboard can start it again (restartGuide). Admins and "act as" never see it. */

const RESTART_EVENT = 'aeo-guide-restart';
export const restartGuide = () => window.dispatchEvent(new Event(RESTART_EVENT));

const storeKey = (email) => `aeo_guide:${email || ''}${workspaceScope()}`;
const readSeen = (email) => {
  try { return JSON.parse(localStorage.getItem(storeKey(email)) || '{}') || {}; } catch { return {}; }
};
const writeSeen = (email, seen) => {
  try { localStorage.setItem(storeKey(email), JSON.stringify(seen)); } catch { /* storage blocked */ }
};

const visible = (el) => {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const onScreen = r.right > 0 && r.left < window.innerWidth;
  return r.width > 0 && r.height > 0 && onScreen && getComputedStyle(el).visibility !== 'hidden' ? el : null;
};
const find = (sel) => visible(document.querySelector(sel));
const findText = (sel, text) => visible([...document.querySelectorAll(sel)].find(el => el.textContent.trim().startsWith(text)));
const menuItem = (label) => () => findText('.ae-nav-item', label);
// Menu steps still show when the side menu is folded away (phones): the box sits in the middle, and its button opens the page.
const menuStep = (label, step) => ({ ...step, target: menuItem(label), soft: true });
const runButton = () => find('[data-testid="start-trial"]') || find('.dv-btn[data-testid="run-first"]');
// After a free trial the first-run card shows "Run my full analysis" next to "Continue my trial" (left early) or "See trial results".
const trialButton = () => find('[data-testid="see-trial"]');
const trialLeftEarly = () => findText('[data-testid="see-trial"]', 'Continue');
const trialFinished = () => findText('[data-testid="see-trial"]', 'See trial');
const generateCalendar = () => findText('button', 'Generate social media calendar');
// The Prompts list is a table on computers and a list of cards on phones and tablets (900px and narrower).
const promptRow = () => find('[data-testid="prompts-page"] [data-testid="prompt-row"]') || find('[data-testid="prompts-page"] .pp-card-m');
const promptTick = () => find('[data-testid="prompts-page"] [data-testid="prompt-row"] .dv-chk') || find('[data-testid="prompts-page"] .pp-card-m .pp-mchk');
// Another window (a plan picker, the "How it works" box, a blog reader…) is open: wait until it closes.
// The plan picker and the Facebook/Instagram page picker have no dialog role, so they're found by their style names.
const otherWindowOpen = () => !!document.querySelector([
  '.dv-modal', '.ae-reader-bg', '.pp-modal', '[role="dialog"]:not(.gd-card)', '[role="alertdialog"]', '[aria-modal="true"]:not(.gd-card)',
  '[class*="UnlockModal_overlay"]', '[class*="PagePickerModal_overlay"]',
].join(', '));

const TOURS = [
  {
    id: 'welcome', page: 'home', ready: () => find('[data-testid="first-run"]') && runButton() && !trialButton(),
    steps: [
      {
        title: 'Welcome to AEO-APP.ai',
        body: (
          <>
            <p>When people ask ChatGPT, Gemini or Google’s AI which business to choose, we help make sure they name you. It works in 4 steps:</p>
            <ol className="gd-list">
              <li>We check what AI tools say about you.</li>
              <li>You pick the questions you want to win.</li>
              <li>We create the content.</li>
              <li>We post it for you.</li>
            </ol>
            <p>This short guide shows you where to click.</p>
          </>
        ),
      },
      {
        target: runButton, title: 'Start here', next: 'Got it',
        body: () => (find('[data-testid="start-trial"]')
          ? 'Click “Start my free trial”. It takes about 5 minutes and walks you through each step. You can leave any time with “Exit trial”: everything so far is saved.'
          : 'Click “Run my first analysis”. We ask ChatGPT, Claude, Gemini and Google’s AI the questions your customers ask. It takes 2 to 3 minutes. When it’s done, we’ll show you around your results.'),
      },
    ],
  },
  {
    // Back on the dashboard after pressing "Exit trial" part-way through.
    id: 'trial-left', page: 'home', ready: () => find('[data-testid="first-run"]') && runButton() && trialLeftEarly(),
    steps: [
      { target: trialButton, title: 'You left the trial early', body: 'No problem, everything so far is saved. Click “Continue my trial” to pick up where you left off.' },
      { target: runButton, title: 'Or run your full analysis', body: 'You don’t have to finish the trial first. Your full analysis checks more of the questions your customers ask, gives you your score and opens your whole dashboard. It takes 2 to 3 minutes.', next: 'Got it' },
    ],
  },
  {
    id: 'trial-done', page: 'home', ready: () => find('[data-testid="first-run"]') && runButton() && trialFinished(),
    steps: [
      { target: runButton, title: 'Next: your full analysis', body: 'Your trial is done and your results are saved. Now run your full analysis. It checks more of the questions your customers ask, gives you your score and opens your whole dashboard. It takes 2 to 3 minutes.' },
      { target: trialButton, title: 'Your trial results are saved', body: 'Open your content plan, blog, poster and reel from the trial any time here.', next: 'Got it' },
    ],
  },
  {
    id: 'dashboard', page: 'home', ready: () => find('[data-testid="overview"] .dv-ov-score'),
    steps: [
      { target: () => find('.dv-ov-score'), title: 'Your AI visibility score', body: 'Out of 100: how often AI tools recommend you when people ask about businesses like yours. We check again every month, so you can watch it grow.' },
      { target: () => find('.dv-ov-comp'), title: 'Who AI recommends instead of you', body: 'These businesses get named when your customers ask AI. The goal is to get you on this list.' },
      { target: () => find('.dv-ov-kpis'), title: 'Three quick numbers', body: 'AI answers that link to your website, how much Google and AI trust your website, and the most searched question where you’re missing.' },
      { target: () => find('[data-testid="next-steps"]'), title: 'Your next steps, in order', body: 'This list shows what to do next and ticks each step off as you go. Follow it from the top.' },
      { target: () => find('[data-testid="trial-strip"]'), title: 'Your free trial', body: 'Your trial is saved here. Open it any time to see what we made for you, or to finish it.' },
      { target: () => find('[data-testid="how-it-works-btn"]'), title: 'Help is always here', body: 'Click “How it works” any time for a short explanation, or to see this guide again.' },
      menuStep('Prompts', { title: 'Start with Prompts', body: 'See the questions people ask AI about businesses like yours, and pick the ones you want to win.', next: 'Open Prompts', go: 'aeoPrompts' }),
    ],
  },
  {
    id: 'prompts', page: 'aeoPrompts', ready: promptRow,
    steps: [
      { target: promptRow, title: 'Questions people ask AI', body: 'Each row is a question your customers ask AI. The marks show what each AI tool said: “#2” means it recommended you with a link, “✓” means it named you, and “–” means you weren’t mentioned.' },
      { target: promptTick, title: 'Tick the ones you want to win', body: 'Pick the questions that matter most to your business. 3 to 5 is a good start.' },
      { target: () => find('[data-testid="prompts-page"] [data-testid="rank-me"]'), title: 'Then press Rank Me High', body: 'When you’ve ticked your questions, press Rank Me High. We start creating your website content, blogs and posts for them.', next: 'Got it' },
    ],
  },
  {
    id: 'content', page: 'aeoStrategy', ready: () => find('.ae-cs-list'),
    steps: [
      { target: () => find('.ae-cs-list'), title: 'The questions you picked', body: 'Each one gets its own ready-to-use web page. Click one to see it.' },
      { target: () => find('.ae-cs-tools'), title: 'Copy or download', body: 'Copy it into your website, or download it as Word or PDF for whoever looks after your website. Read it first and change anything you like.' },
      menuStep('Blog Topics', { title: 'Next: your blogs', body: 'Blogs that answer the same questions, written for you.', next: 'Open Blog Topics', go: 'aeoBlogs' }),
    ],
  },
  {
    id: 'blogs', page: 'aeoBlogs', ready: () => find('[data-testid="blog-prompt-select"]'),
    steps: [
      { target: () => find('[data-testid="blog-prompt-select"]'), title: 'One question at a time', body: 'Each question you picked has its own blog ideas. After this guide, switch between them here.' },
      { target: () => find('.ae-bs-list'), title: 'Blog ideas', body: 'Click a topic and we write the blog. Read it, change anything you like, then approve it.' },
      menuStep('Social Media Calendar', { title: 'Next: your social media', body: 'We turn the same questions into a month of posters and reels.', next: 'Open the calendar', go: 'aeoCalendar' }),
    ],
  },
  {
    id: 'calendar-new', page: 'aeoCalendar', ready: generateCalendar,
    steps: [
      { target: generateCalendar, title: 'Create your calendar', body: 'One click plans a month of posters and reels from the questions you picked. You then create them one week at a time.', next: 'Got it' },
    ],
  },
  {
    id: 'calendar', page: 'aeoCalendar', ready: () => find('[data-testid="week-grid"]'),
    steps: [
      { target: () => find('.ae-howto'), title: '3 steps each week', body: 'Create the week’s posters and reels, check each post, then schedule it or publish it now.' },
      { target: () => find('.ae-weeks'), title: 'A month, week by week', body: 'Each week gets fresh posts. You create one week at a time.' },
      { target: () => find('[data-testid="week-grid"]'), title: 'Click a post to check it', body: 'See its caption and image before it goes out. Connect your social media accounts on the Dashboard so we can post for you.', next: 'Done' },
    ],
  },
];

const PAD = 8;
const GAP = 14;

// Where the box goes: under the highlighted part if it fits, then above, right, left; on phones it sits at the bottom.
// The top never goes above the screen, so Skip and Next can always be reached.
function placeCard(hole, w, h, vw, vh) {
  const clampY = (y) => Math.max(12, Math.min(y, vh - h - 12));
  if (vw < 640) return { left: 12, top: clampY(vh - h - 12), side: null };
  if (!hole) return { left: (vw - w) / 2, top: clampY((vh - h) / 2), side: null };
  const clampX = (x) => Math.min(Math.max(x, 12), vw - w - 12);
  const cx = hole.left + hole.width / 2;
  const cy = hole.top + hole.height / 2;
  if (hole.top + hole.height + GAP + h <= vh - 12) return { left: clampX(cx - w / 2), top: hole.top + hole.height + GAP, side: 'bottom' };
  if (hole.top - GAP - h >= 12) return { left: clampX(cx - w / 2), top: hole.top - GAP - h, side: 'top' };
  if (hole.left + hole.width + GAP + w <= vw - 12) return { left: hole.left + hole.width + GAP, top: clampY(cy - h / 2), side: 'right' };
  if (hole.left - GAP - w >= 12) return { left: hole.left - GAP - w, top: clampY(cy - h / 2), side: 'left' };
  return { left: clampX(cx - w / 2), top: clampY(vh - h - 12), side: null };
}

function sameBox(a, b) {
  if (!a || !b) return a === b;
  return Math.round(a.top) === Math.round(b.top) && Math.round(a.left) === Math.round(b.left)
    && Math.round(a.width) === Math.round(b.width) && Math.round(a.height) === Math.round(b.height);
}

export function Guide() {
  const { state, setPage } = useApp();
  const { auth } = useAuth();
  const { loading } = useAeo();
  const email = auth.user?.email;
  const [seen, setSeen] = useState(() => readSeen(email));
  const [run, setRun] = useState(null);         // { tour, steps, i }
  const [hole, setHole] = useState(null);
  const [free, setFree] = useState(false);     // a soft step whose part isn't on screen: box in the middle
  const [view, setView] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [pos, setPos] = useState(null);
  const cardRef = useRef(null);
  const nextRef = useRef(null);
  const off = !email || state.isAdmin || isActingAs();

  useEffect(() => { setSeen(readSeen(email)); }, [email]);

  const finish = useCallback((id) => {
    setRun(null);
    setHole(null);
    setFree(false);
    setPos(null);
    setSeen(s => {
      const nextSeen = { ...s, [id]: 1 };
      writeSeen(email, nextSeen);
      return nextSeen;
    });
  }, [email]);

  useEffect(() => {
    const restart = () => {
      writeSeen(email, {});
      setSeen({});
      setRun(null);
      setHole(null);
      setFree(false);
      setPos(null);
    };
    window.addEventListener(RESTART_EVENT, restart);
    return () => window.removeEventListener(RESTART_EVENT, restart);
  }, [email]);

  // Look for a tour to start: its page is open, its parts are on screen, and nothing else is in the way.
  useEffect(() => {
    if (off || run || TOURS.every(t => seen[t.id])) return undefined;
    let settle = null;
    const look = () => {
      if (loading || otherWindowOpen()) return null;
      return TOURS.find(t => !seen[t.id] && t.page === state.page && t.ready()) || null;
    };
    const timer = setInterval(() => {
      if (settle || !look()) return;
      // Give the page a moment to finish drawing, then check again before starting.
      settle = setTimeout(() => {
        settle = null;
        const tour = look();
        if (!tour) return;
        const steps = tour.steps.filter(s => !s.target || s.soft || s.target());
        if (steps.length) setRun({ tour, steps, i: 0 });
        else finish(tour.id);
      }, 700);
    }, 600);
    return () => { clearInterval(timer); clearTimeout(settle); };
  }, [off, run, seen, state.page, loading, finish]);

  const step = run ? run.steps[run.i] : null;

  // Follow the highlighted part while the page scrolls or changes size. If it's gone (the customer clicked it,
  // or moved to another page), that tour is over.
  useEffect(() => {
    if (!run) return undefined;
    let frame = 0;
    let missing = 0;
    const tick = () => {
      setView(v => (v.w === window.innerWidth && v.h === window.innerHeight ? v : { w: window.innerWidth, h: window.innerHeight }));
      if (run.tour.page !== state.page) { finish(run.tour.id); return; }
      if (step.target) {
        const el = step.target();
        if (!el && step.soft) {
          setHole(null);
          setFree(true);
        } else if (!el) {
          missing += 1;
          if (missing > 20) { finish(run.tour.id); return; }
        } else {
          missing = 0;
          const r = el.getBoundingClientRect();
          const box = { top: r.top - PAD, left: r.left - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 };
          setFree(false);
          setHole(h => (sameBox(h, box) ? h : box));
        }
      } else {
        setHole(null);
        setFree(false);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [run, step, state.page, finish]);

  // Bring the highlighted part into view when a step starts.
  useEffect(() => {
    if (!step?.target) return;
    const el = step.target();
    if (!el) return;
    // Menu items live in the side menu, which scrolls on its own (short laptop screens), not with the page.
    if (step.soft) {
      const menu = el.closest('.ae-side');
      if (menu && menu.scrollHeight > menu.clientHeight) {
        const r = el.getBoundingClientRect();
        const m = menu.getBoundingClientRect();
        menu.scrollTo({ top: menu.scrollTop + (r.top - m.top) - (menu.clientHeight - r.height) / 2, behavior: 'smooth' });
      }
      return;
    }
    const r = el.getBoundingClientRect();
    const phone = window.innerWidth < 640;
    const bottomRoom = phone ? 340 : 24;
    if (r.top >= 72 && r.bottom <= window.innerHeight - bottomRoom) return;
    const top = phone || r.height > window.innerHeight - 200 ? r.top - 80 : r.top - (window.innerHeight - r.height) / 2;
    window.scrollTo({ top: Math.max(0, window.scrollY + top), behavior: 'smooth' });
  }, [step]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!run || !card) return;
    const p = placeCard(step.target ? hole : null, card.offsetWidth, card.offsetHeight, view.w, view.h);
    setPos(old => (old && old.left === p.left && old.top === p.top && old.side === p.side ? old : p));
  }, [run, step, hole, free, view]);

  // The box only appears once its part has been measured, so move focus to its main button each time it appears.
  const shown = !!run && !(step.target && !hole && !free);
  useEffect(() => { if (shown) nextRef.current?.focus({ preventScroll: true }); }, [shown, run]);

  useEffect(() => {
    if (!run) return undefined;
    const onKey = (e) => {
      // Escape closes another window opened from the highlighted part (e.g. "How it works") without ending the tour.
      if (e.key === 'Escape' && !otherWindowOpen()) finish(run.tour.id);
      // Tab stays inside the box: the page behind it is blocked anyway.
      const card = cardRef.current;
      if (e.key !== 'Tab' || !card || otherWindowOpen()) return;
      const items = [...card.querySelectorAll('button')];
      if (!items.length) return;
      const first = items[0];
      const end = items[items.length - 1];
      const inside = card.contains(document.activeElement);
      if (!inside || (!e.shiftKey && document.activeElement === end) || (e.shiftKey && document.activeElement === first)) {
        e.preventDefault();
        (e.shiftKey ? end : first).focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [run, finish]);

  if (!shown) return null;

  const last = run.i === run.steps.length - 1;
  const show = (i) => {
    setHole(null);
    setFree(false);
    setPos(null);
    setRun({ ...run, i });
  };
  const next = () => {
    if (step.go) {
      finish(run.tour.id);
      setPage(step.go);
      window.scrollTo(0, 0);
    } else if (last) {
      finish(run.tour.id);
    } else {
      show(run.i + 1);
    }
  };
  const back = () => show(run.i - 1);
  const body = typeof step.body === 'function' ? step.body() : step.body;
  const h = hole;
  // Four see-through panels around the highlighted part stop clicks elsewhere; the part itself stays clickable.
  const blockers = h
    ? [
      { top: 0, left: 0, width: '100%', height: Math.max(0, h.top) },
      { top: h.top + h.height, left: 0, width: '100%', bottom: 0 },
      { top: h.top, left: 0, width: Math.max(0, h.left), height: h.height },
      { top: h.top, left: h.left + h.width, right: 0, height: h.height },
    ]
    : [{ inset: 0 }];
  const arrowAt = pos && h && (pos.side === 'top' || pos.side === 'bottom')
    ? Math.min(Math.max(h.left + h.width / 2 - pos.left, 22), (cardRef.current?.offsetWidth || 340) - 22)
    : pos && h && (pos.side === 'left' || pos.side === 'right')
      ? Math.min(Math.max(h.top + h.height / 2 - pos.top, 22), (cardRef.current?.offsetHeight || 200) - 22)
      : null;

  return createPortal(
    <div className="gd-root" data-testid="guide">
      {h ? <div className="gd-hole" style={{ top: h.top, left: h.left, width: h.width, height: h.height }} /> : <div className="gd-dim" />}
      {blockers.map((b, i) => <div key={i} className="gd-block" style={b} />)}
      <div ref={cardRef} className={`gd-card${pos?.side ? ` at-${pos.side}` : ''}`} role="dialog" aria-modal="true"
        aria-labelledby="gd-title" aria-describedby="gd-body"
        style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0 }}>
        {arrowAt != null && <span className="gd-arrow" style={pos.side === 'top' || pos.side === 'bottom' ? { left: arrowAt } : { top: arrowAt }} aria-hidden="true" />}
        {run.steps.length > 1 && <span className="gd-count">Step {run.i + 1} of {run.steps.length}</span>}
        <h2 id="gd-title">{step.title}</h2>
        <div id="gd-body" className="gd-body">{typeof body === 'string' ? <p>{body}</p> : body}</div>
        <div className="gd-foot">
          {/* On a last step that opens another page, Skip is the way to stay here (phones have no Escape key). */}
          {(!last || step.go) && <button type="button" className="gd-skip" onClick={() => finish(run.tour.id)}>Skip</button>}
          <span className="gd-dots" aria-hidden="true">{run.steps.length > 1 && run.steps.map((s, i) => <i key={i} className={i === run.i ? 'on' : undefined} />)}</span>
          {run.i > 0 && <button type="button" className="gd-btn" onClick={back}>Back</button>}
          <button type="button" ref={nextRef} className="gd-btn primary" onClick={next}>{step.next || (last ? 'Done' : 'Next')}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
