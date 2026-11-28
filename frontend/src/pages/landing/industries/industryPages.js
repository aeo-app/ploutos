// Landing pages written for one industry, each at its own address and pre-rendered at build time (see scripts/prerender).
// Kept free of imports so scrollUtils, LandingPage and the build scripts can all read it.
export const INDUSTRY_PAGES = {
  '/for/moving-companies': {
    key: 'movers',
    title: 'AEO App for moving companies — Get recommended by ChatGPT and Google',
    description: 'When people ask ChatGPT, Gemini or Google’s AI which mover to hire, make sure they name you. Free AI visibility audit for moving companies.',
  },
};

/** The industry page for an address, or null. */
export function industryRoute(path) {
  const p = String(path || '').replace(/\/+$/, '') || '/';
  return INDUSTRY_PAGES[p] ? p : null;
}
