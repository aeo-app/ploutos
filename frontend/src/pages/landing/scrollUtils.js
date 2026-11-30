/**
 * scrollToSection(id) — smooth-scrolls to a section on the current page
 * without ever touching window.location.hash, so the URL bar stays clean
 * (e.g. "https://www.aeo-app.ai/", never "https://www.aeo-app.ai/#pricing")
 * even though every in-page nav link still points at a real "#id" href.
 *
 * The href is kept deliberately, not removed — this is a progressive-
 * enhancement pattern: with JS running normally, onClick below calls
 * preventDefault() so the browser's native "jump to hash" behavior never
 * fires at all, and this function does the scrolling instead. If JS
 * fails to load, is disabled, or the link is opened in a new tab/window,
 * the real href still works via the browser's own anchor navigation —
 * removing the href entirely would break that fallback for no benefit.
 */
import { INDUSTRY_PAGES } from './industries/industryPages';

// Sections that live on their own page (the top-bar tabs). When the section is not on the page being viewed, go to its page.
const SECTION_PAGE = { how: '/how-it-works', studio: '/how-it-works#studio', autopilot: '/how-it-works#autopilot', features: '/features', demo: '/features#demo', pricing: '/pricing', faq: '/faq', blog: '/blog', cta: '/#cta' };

export function scrollToSection(id, e) {
  if (e) e.preventDefault();
  if (typeof document === 'undefined') return;
  const el = document.getElementById(id);
  if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
  if (SECTION_PAGE[id]) goToLandingPage(SECTION_PAGE[id]);
}

// The landing pages are drawn by LandingPage itself, so moving between them needs no reload.
// A reload re-downloads the whole app and redraws the page from scratch, which made every tab click blink.
const LANDING_PATHS = new Set(['/', '/how-it-works', '/features', '/who-we-help', '/pricing', '/faq', ...Object.keys(INDUSTRY_PAGES)]);
export const LANDING_NAV_EVENT = 'landing:navigate';

const isLandingHref = (href) => typeof href === 'string' && href.startsWith('/')
  && LANDING_PATHS.has(href.split('#')[0].replace(/\/+$/, '') || '/');

// The navbar and footer are also shown on the blog page, where no LandingPage is listening: there a link must load the page normally.
let landingMounted = 0;
export function markLandingMounted() {
  landingMounted += 1;
  return () => { landingMounted -= 1; };
}

export function goToLandingPage(href) {
  if (typeof window === 'undefined') return;
  if (!landingMounted || !isLandingHref(href)) { window.location.assign(href); return; }
  window.history.pushState(null, '', href);
  window.dispatchEvent(new Event(LANDING_NAV_EVENT));
}

/** onClick for a real <a href>: stays in the page for landing addresses; ctrl/cmd/middle-click still open a new tab as usual. */
export function followLandingLink(e, href) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (!landingMounted || !isLandingHref(href)) return;
  e.preventDefault();
  goToLandingPage(href);
}
