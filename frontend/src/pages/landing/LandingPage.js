import React from 'react';
import { useAuth } from '../../context/AuthContext';

import Nav from './components/Nav.jsx';
import Hero from './components/Hero.jsx';
import Platforms from './components/Platforms.jsx';
import HowItWorks from './components/HowItWorks.jsx';
import Studio from './components/Studio.jsx';
import Autopilot from './components/Autopilot.jsx';
import Demo from './components/Demo.jsx';
import Features from './components/Features.jsx';
import Pricing, { preloadPlans } from './components/Pricing.jsx';
import Faq from './components/Faq.jsx';
import Blog from './components/Blog.jsx';
import Contact from './components/Contact.jsx';
import Footer from './components/Footer.jsx';
import WhoWeHelp from './components/WhoWeHelp.jsx';
import HowItWorksPage from './components/HowItWorksPage.jsx';
import { JsonLd } from '../../components/JsonLd';
import { organizationSchema } from './schema';
import { LANDING_NAV_EVENT, markLandingMounted } from './scrollUtils';
import { IndustryPage } from './industries/IndustryPage.jsx';
import { INDUSTRY_PAGES, industryRoute } from './industries/industryPages';

import './LandingPage.css';

/*
  Marketing entry page for the app. Section order follows the approved design
  (aeo-app-landingpage.html): sticky nav, hero with an audit form and a
  dashboard preview, platforms strip, "how it works", the AI content studio,
  auto-publishing, an interactive industry demo, features, pricing, FAQ,
  blog, a final call to action and the footer.

  The Pricing section is the original one, unchanged: it still loads the live
  plans from /payment/plans (with the same offline fallback) and shows the
  same plan names, prices, descriptions and features.

  Not authenticated -> this is the first thing a visitor sees (AuthContext
  defaults `authScreen` to 'landing'). Its Log in / Get free audit / Start
  trial CTAs just move the shared AuthContext to the 'login' or 'signup'
  screen — the actual authentication (API calls, tokens, OTP verification,
  etc.) is handled entirely by the existing LoginPage / SignupPage flow,
  unchanged. What a visitor types into the landing forms (website, name,
  email, country) is handed to SignupPage through sessionStorage. Once
  AuthContext marks the user as authenticated (`authScreen === null`),
  App.js renders the existing application instead of this page.
*/
export const HOME_TITLE = 'Track Your AI Search Visibility & Improve It';

// The top-bar tabs, each served at its own address. `route` is passed by the build-time pre-render; in the browser it is the address.
export const SECTION_PAGES = {
  '/how-it-works': { title: 'How It Works: Track, Create, Auto-Publish', description: 'See how AEO-APP.ai works, step by step, with real screens from the app: we check what AI says about you, create your content, publish it and track the results.' },
  '/who-we-help': { title: 'Who we help - Who Can Benefit from AI Search Visibility?', description: 'AEO App helps startups, small businesses and agencies get recommended by ChatGPT, Gemini and Google’s AI, with content created and auto-published for them.' },
  '/features': { title: 'AI Visibility Monitoring Features', description: 'Everything in AEO-APP.ai: AI visibility tracking, competitor analysis, keyword intelligence, content, and publishing.' },
  '/pricing': { title: 'Pricing - Pricing Plans & Features', description: 'Simple plans for tracking and improving your AI search visibility, from a free audit to a full content engine.' },
  '/faq': { title: 'FAQ - AI Search Visibility FAQs & Answers', description: 'Answers to common questions about AEO-APP.ai, AI search visibility, and how the platform works.' },
};

// Pages written for one industry (e.g. /for/moving-companies). Also pre-rendered at build time.
export { INDUSTRY_PAGES };

export function sectionRoute(route) {
  const raw = route || (typeof window !== 'undefined' ? window.location.pathname : '/');
  const p = String(raw).replace(/\/+$/, '') || '/';
  return SECTION_PAGES[p] ? p : null;
}

export function LandingPage({ initialPlans, initialPosts, route } = {}) {
  const { goScreen } = useAuth();
  // The address being shown. Tab links change it without reloading the site (see scrollUtils.goToLandingPage).
  const [path, setPath] = React.useState(() => route || (typeof window !== 'undefined' ? window.location.pathname : '/'));
  const [moves, setMoves] = React.useState(0);
  const section = sectionRoute(path);
  const industry = industryRoute(path);

  // Fetch the plans as soon as any landing page opens, so the Pricing tab has them ready.
  React.useEffect(() => { if (!initialPlans) preloadPlans(); }, [initialPlans]);

  React.useEffect(() => {
    const unmark = markLandingMounted();
    const onMove = () => { setPath(window.location.pathname); setMoves((n) => n + 1); };
    window.addEventListener(LANDING_NAV_EVENT, onMove);
    window.addEventListener('popstate', onMove);       // the browser's Back and Forward buttons
    return () => {
      unmark();
      window.removeEventListener(LANDING_NAV_EVENT, onMove);
      window.removeEventListener('popstate', onMove);
    };
  }, []);

  // Go to the section named after "#" (e.g. /how-it-works#studio, or /#cta from the blog's footer).
  // After moving to another tab without one, start at its top.
  React.useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    const el = id ? document.getElementById(id) : null;
    if (!el) {
      if (moves) window.scrollTo(0, 0);
      return undefined;
    }
    el.scrollIntoView({ block: 'start' });
    // Sections above it (prices, blog posts) can finish loading afterwards and push it down: keep it in view for a moment,
    // unless the visitor starts scrolling themselves.
    const follow = new ResizeObserver(() => el.scrollIntoView({ block: 'start' }));
    follow.observe(document.body);
    const stop = () => follow.disconnect();
    const timer = setTimeout(stop, 2500);
    const userEvents = ['wheel', 'touchstart', 'keydown'];
    userEvents.forEach((ev) => window.addEventListener(ev, stop, { once: true, passive: true }));
    return () => {
      clearTimeout(timer);
      stop();
      userEvents.forEach((ev) => window.removeEventListener(ev, stop));
    };
  }, [moves]);

  // Log in / sign up open at "/" as a new history entry (see AuthContext.goScreen), so Back returns to this tab.
  const leave = (screen) => () => goScreen(screen);
  const handleSignIn = leave('login');
  const handleGetStarted = leave('signup');
  const handleStartTrial = leave('signup');

  React.useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title = section ? SECTION_PAGES[section].title : industry ? INDUSTRY_PAGES[industry].title : HOME_TITLE;
  }, [section, industry]);

  if (industry) {
    return (
      <div className="page landingPage">
        <JsonLd data={organizationSchema} />
        <Nav onSignIn={handleSignIn} onGetStarted={handleGetStarted} active={industry} />
        <IndustryPage industry={INDUSTRY_PAGES[industry].key} onGetStarted={handleGetStarted} />
        <Footer />
      </div>
    );
  }

  if (section) {
    return (
      <div className="page landingPage">
        <JsonLd data={organizationSchema} />
        <Nav onSignIn={handleSignIn} onGetStarted={handleGetStarted} active={section} />
        {section === '/how-it-works' && <HowItWorksPage onGetStarted={handleGetStarted} />}
        {section === '/features' && (<><Features /><Demo onGetStarted={handleGetStarted} /></>)}
        {section === '/pricing' && <Pricing onStartTrial={handleStartTrial} initialPlans={initialPlans} />}
        {section === '/faq' && <Faq />}
        {section === '/who-we-help' && <WhoWeHelp onGetStarted={handleGetStarted} />}
        <Contact onStart={handleGetStarted} {...(section === '/who-we-help' ? { title: 'See what AI says about your business.', text: 'Free audit, no credit card. We’ll show you what ChatGPT, Gemini, Claude and Google AI say when your customers ask.' } : {})} />
        <Footer />
      </div>
    );
  }

  return (
    <div className="page landingPage">
      <JsonLd data={organizationSchema} />
      <Nav onSignIn={handleSignIn} onGetStarted={handleGetStarted} />
      <Hero onGetStarted={handleGetStarted} />
      <Platforms />
      <HowItWorks />
      <Studio />
      <Autopilot />
      <Demo onGetStarted={handleGetStarted} />
      <Features />
      <Pricing onStartTrial={handleStartTrial} initialPlans={initialPlans} />
      <Faq />
      <Blog initialPosts={initialPosts} />
      <Contact onStart={handleGetStarted} />
      <Footer />
    </div>
  );
}
