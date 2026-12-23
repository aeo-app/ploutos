// Shared constants + pure helpers for the AEO dashboard screens.
export const ENGINES = ['ChatGPT', 'Claude', 'Gemini', 'AI Overviews'];
export const ENG_SHORT = ['GPT', 'CLD', 'GEM', 'AIO'];
// Analyses saved before real checks were AI estimates with Perplexity as the second column, so they keep those labels.
const LEGACY_ENGINES = ['ChatGPT', 'Perplexity', 'Gemini', 'AI Overviews'];
const LEGACY_SHORT = ['GPT', 'PPLX', 'GEM', 'AIO'];
const isLegacy = (analysis) => !!analysis && !Array.isArray(analysis.checked_engines);
/** Column names for one analysis (an older, estimated analysis keeps its original names). */
export const engineNames = (analysis) => (isLegacy(analysis) ? LEGACY_ENGINES : ENGINES);
export const engineShort = (analysis) => (isLegacy(analysis) ? LEGACY_SHORT : ENG_SHORT);
export const INTENT = { Commercial: ['#eef0ff', '#3730a3'], Informational: ['#e0f2fe', '#075985'], Transactional: ['#fff1e6', '#9a3412'] };

export const CHANNELS = [
  { id: 'fb',  name: 'Facebook',        abbr: 'f',  bg: '#e0ecff', fg: '#1d4ed8', day: 0, aspect: '1.91', platform: 'facebook' },
  { id: 'ig',  name: 'Instagram',       abbr: 'IG', bg: '#fce7f3', fg: '#9d174d', day: 2, aspect: '1', platform: 'instagram' },
  { id: 'li',  name: 'LinkedIn',        abbr: 'in', bg: '#dbeafe', fg: '#1e3a8a', day: 1, aspect: '1.91', platform: 'linkedin' },
  { id: 'yt',  name: 'YouTube',         abbr: 'YT', bg: '#fee2e2', fg: '#991b1b', day: 3, aspect: '1.778', platform: 'youtube' },
  { id: 'gbp', name: 'Google Business', abbr: 'G',  bg: '#fef3c7', fg: '#92400e', day: 4, aspect: '1.333', platform: 'google_business' },
];
/** Connection state of one channel for the customer. A connection that did not complete shows as "in progress", never as an error. */
export const channelState = (c, st, inProgress) => {
  if (st?.connected && !st?.needs_reconnect && st?.state === 'warning') return { key: 'on', label: '● Connected · check soon', color: '#b45309', note: st.warning };
  if (st?.connected && !st?.needs_reconnect) return { key: 'on', label: '● Connected', color: '#059669' };
  if (st?.needs_reconnect) return { key: 'reconnect', label: '● Reconnect needed', color: '#b45309', note: st.warning };
  if (inProgress) return { key: 'progress', label: '◐ In progress', color: '#4f46e5' };
  return { key: 'off', label: '○ Not connected', color: '#64748b' };
};

export const SOCIAL_HELP = {
  li:  { label: 'LinkedIn', placeholder: 'https://linkedin.com/company/your-page' },
  gbp: { label: 'Google Business Profile', placeholder: 'https://g.page/your-business' },
  fb:  { label: 'Facebook', placeholder: 'https://facebook.com/your-page' },
  ig:  { label: 'Instagram', placeholder: 'https://instagram.com/your-handle or @handle' },
  yt:  { label: 'YouTube', placeholder: 'https://youtube.com/@your-channel' },
};
export const SOCIAL_ORDER = ['li', 'gbp', 'fb', 'ig', 'yt'];
export const TINTS = [['#eef0ff', '#e4e7ff'], ['#e8f6f0', '#dcefe6'], ['#fff4e6', '#ffead1'], ['#f3eefe', '#e9e0fd']];

// "Engine presence" from a real answer: n>0 cited at position n, -1 mentioned, 0 absent, null not checked.
export function engCell(x, j, names = ENGINES) {
  const title = names[j] + ': ' + (x == null ? 'not checked yet' : x > 0 ? 'cited at position ' + x : x < 0 ? 'mentioned, not linked' : 'absent');
  if (x == null) return { cls: 'pend', label: '…', title };
  if (x > 0) return { cls: 'cited', label: '#' + x, title };
  if (x < 0) return { cls: 'ment', label: 'M', title };
  return { cls: 'abs', label: '–', title };
}

const score = (x) => (x > 0 ? (6 - Math.min(x, 5)) / 5 : x < 0 ? 0.3 : 0);
const checkedOf = (p) => p.engines.filter(x => x != null);   // AI tools that were actually asked
/** A prompt with at least one real answer. Tools that weren't asked (null) are left out of every number. */
export const isReal = (p) => p && !p.locked && Array.isArray(p.engines) && p.engines.some(e => e != null);
export const promptVis = (p) => {
  const xs = checkedOf(p);
  return xs.length ? Math.round((xs.reduce((a, x) => a + score(x), 0) / xs.length) * 100) : 0;
};
/** How many real answers there are in total (prompts × AI tools actually asked). */
export const checkedAnswers = (prompts) => (prompts || []).filter(isReal).reduce((a, p) => a + checkedOf(p).length, 0);

export function overallVis(prompts) {
  const real = (prompts || []).filter(isReal);
  if (!real.length) return null;
  return Math.round(real.reduce((a, p) => a + promptVis(p), 0) / real.length);
}
export function citedCount(prompts) {
  return (prompts || []).filter(isReal).reduce((a, p) => a + p.engines.filter(x => x > 0).length, 0);
}
export function youSov(analysis) {
  const me = (analysis?.competitors || []).find(c => c.is_you);
  return me ? me.share_of_voice : null;
}
export function sovRank(analysis) {
  const comps = (analysis?.competitors || []).filter(c => !c.pending);
  const me = comps.find(c => c.is_you);
  if (!me) return null;
  return { rank: [...comps].sort((a, b) => b.share_of_voice - a.share_of_voice).findIndex(c => c.is_you) + 1, of: comps.length };
}

export function engineStats(prompts, j) {
  const real = (prompts || []).filter(p => isReal(p) && p.engines[j] != null);
  const xs = real.map(p => p.engines[j]);
  const cited = xs.filter(x => x > 0);
  const mentioned = xs.filter(x => x < 0).length;
  const vis = xs.length ? Math.round((xs.reduce((a, x) => a + score(x), 0) / xs.length) * 100) : 0;
  const gaps = real.filter(p => p.engines[j] === 0).sort((a, b) => b.volume_estimate - a.volume_estimate).slice(0, 3);
  return {
    vis, cited: cited.length, mentioned, absent: xs.length - cited.length - mentioned,
    avg: cited.length ? '#' + (cited.reduce((a, b) => a + b, 0) / cited.length).toFixed(1) : '—', gaps,
  };
}

export const hostOf = (u) => String(u || '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
export const fmtDate = (d, o) => d.toLocaleDateString('en-GB', o);
export const num = (n) => Number(n || 0).toLocaleString();
/** Hover text for a question's searches/month: real Google numbers for its short keyword (older analyses have no keyword). */
export const searchesTitle = (p) => {
  if (!p?.keyword) return undefined;
  return p.volume_estimate
    ? `${num(p.volume_estimate)} Google searches a month for "${p.keyword}"`
    : `Google has no search count for "${p.keyword}" (too few searches)`;
};

// Calendar: 4 weeks starting on the next Monday on/after today.
export function calendarStart(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const add = (8 - d.getDay()) % 7; // days until Monday (0 if today is Monday)
  d.setDate(d.getDate() + add);
  return d;
}
// The weekly rhythm: each channel posts on these weekdays (0 = Monday). Posters per the plan, plus the plan's reels (YouTube: the reels).
export const CALENDAR_PROMPT = 'Social media calendar';   // the calendar is built from keywords, not from one prompt
export const SLOT_DAYS = { fb: [0, 1, 2, 4, 5], ig: [1, 2, 3, 5, 6], li: [0, 1, 2, 3, 4], gbp: [0, 2, 3, 4, 5], yt: [1, 4] };
export const WEEK_DAYS = 7;
export const MONTH_DAYS = 28;
// Posters a plan includes each week and its reels: [posters, reels]. Free accounts create none (a Starter Pass adds 1 poster + 1 reel).
export const PLAN_WEEK = { starter: [3, 2], growth: [5, 2], scale: [7, 3], agency: [5, 2] };   // posters a week, reels (Starter: a month; the others: a week)
export const PLAN_REEL_PERIOD = { starter: 'month', growth: 'week', scale: 'week', agency: 'week' };
export const PLAN_COMPETITORS = { starter: 2, growth: 3, scale: 5, agency: 5 };   // competitors the plan covers
export const competitorLimit = (plan) => PLAN_COMPETITORS[String(plan || '').toLowerCase().replace(/ plan$/, '').trim()] || null;
export const planWeek = (plan) => PLAN_WEEK[String(plan || '').toLowerCase()] || null;
/** Languages a customer can pick for posters, reels, captions and blogs (codes match core/languages.py on the server). */
export const CONTENT_LANGUAGES = [
  ['en', 'English'], ['hi', 'Hindi'], ['ml', 'Malayalam'], ['ta', 'Tamil'], ['te', 'Telugu'], ['kn', 'Kannada'], ['mr', 'Marathi'],
  ['bn', 'Bengali'], ['gu', 'Gujarati'], ['ar', 'Arabic'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['pt', 'Portuguese'],
  ['id', 'Indonesian'], ['ms', 'Malay'], ['zh', 'Chinese (Simplified)'], ['ja', 'Japanese'],
];
export const languageName = (code) => (CONTENT_LANGUAGES.find(([c]) => c === code) || CONTENT_LANGUAGES[0])[1];
/** The language last chosen on this device, so it is still selected on the next visit. */
export const getSavedLanguage = () => { try { const v = window.localStorage.getItem('aeo_content_lang'); return CONTENT_LANGUAGES.some(([c]) => c === v) ? v : 'en'; } catch (_) { return 'en'; } };
export const saveLanguage = (v) => { try { window.localStorage.setItem('aeo_content_lang', v); } catch (_) { /* private mode */ } };
export const isReel = (c, post) => c.id === 'yt' || post?.kind === 'reel';
export const reelWord = (c) => (c.id === 'yt' ? 'Short' : 'Reel');
/** Day offset (from the first Monday of the month) of the i-th item of a channel. Calendars made before the weekly plan have no `week`. */
export const CORE_DAYS = [0, 1, 2, 3, 4];   // one core item a day, Monday to Friday: poster, reel, poster, reel, poster
export function dayOffset(c, list, i) {
  const post = list[i] || {};
  if (post.day != null && post.week != null) return 7 * post.week + post.day;       // calendars made on a plan: the server says which weekday
  if (post.core != null && post.week != null) return 7 * post.week + CORE_DAYS[post.core % CORE_DAYS.length];
  if (post.week == null) return c.day + 7 * i;
  let slot = 0;
  for (let j = 0; j < i; j++) if (list[j].week === post.week) slot++;
  const days = SLOT_DAYS[c.id] || [c.day];
  return 7 * post.week + days[Math.min(slot, days.length - 1)];
}
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const parseIso = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
export const dayDiff = (a, b) => Math.round((new Date(a.getFullYear(), a.getMonth(), a.getDate()) - new Date(b.getFullYear(), b.getMonth(), b.getDate())) / 864e5);
export const fmtWhen = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} · ${d.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase()}`; };
/** Key of a post's saved state (approval, image, video, published). Calendars made before the weekly plan keep their old keys. */
export const postStateKey = (prompt, cycle, chId, i, post) => (post && post.week != null ? hkey('post2', prompt, cycle || 0, chId, i) : hkey('post', prompt, chId, i));
export const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const copyToClipboard = async (text) => { try { await navigator.clipboard.writeText(text); return true; } catch (e) { return false; } };

export const BLOG_TAG = {
  ai: ['AI generated', '#eef0ff', '#3730a3'],
  pending: ['Team review requested', '#fef3c7', '#92400e'],
  idea: ['Topic idea', '#f1f1f7', '#4a4966'],
  edited: ['Edited by our team', '#e0f2fe', '#075985'],
  verified: ['Verified by our team', '#d1fae5', '#065f46'],
};

// Short stable key for saved per-item state (blogs, posts) — shared by the customer and admin screens.
export const hkey = (...parts) => {
  const s = parts.join('\u0001');
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
};
