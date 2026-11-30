import { useEffect, useRef, useState } from 'react';
import { followLandingLink } from '../scrollUtils';

// Every tab is its own page with its own address (and is pre-rendered at build time, see scripts/prerender).
export const NAV_LINKS = [
  { label: 'How it works', href: '/how-it-works' },
  { label: 'Features', href: '/features' },
  { label: 'Who we help', href: '/who-we-help' },
  // Hidden for now. To show the "Industries" list (INDUSTRY_LINKS below) again, add back: { label: 'Industries', menu: true },
  { label: 'Pricing', href: '/pricing' },
  { label: 'FAQ', href: '/faq' },
  { label: 'Blog', href: '/blog' },
];

// Pages written for one industry (see ../industries). Shown under "Industries" in the top bar.
export const INDUSTRY_LINKS = [
  { label: 'Moving companies', sub: 'Get recommended when people ask AI for a mover', href: '/for/moving-companies' },
];

export default function Nav({ onSignIn, onGetStarted, active }) {
  const [open, setOpen] = useState(false);
  const [indOpen, setIndOpen] = useState(false);       // the "Industries" list
  const indRef = useRef(null);
  const follow = (href) => (e) => { setOpen(false); setIndOpen(false); followLandingLink(e, href); };
  const industryActive = INDUSTRY_LINKS.some((l) => l.href === active);

  // Close the Industries list on a click outside it or on Escape.
  useEffect(() => {
    if (!indOpen) return undefined;
    const onDown = (e) => { if (indRef.current && !indRef.current.contains(e.target)) setIndOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setIndOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [indOpen]);

  return (
    <header className="ln-nav">
      <div className="ln-nav-row">
        <a className="brand" href="/" onClick={follow('/')}>
          <img className="brand-mark" src="/aeo-logo.png" alt="" aria-hidden="true" />
          <span className="brand-name">AEO App</span>
        </a>

        <nav id="ln-menu" className={'menu' + (open ? ' open' : '')} aria-label="Main">
          {NAV_LINKS.map((l) => (l.menu ? (
            <div key="industries" ref={indRef} className={'menu-drop' + (indOpen ? ' open' : '')}>
              <button type="button" className={'menu-drop-btn' + (industryActive ? ' active' : '')} aria-expanded={indOpen} aria-controls="ln-industries" onClick={() => setIndOpen((o) => !o)}>
                {l.label}
                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
              </button>
              <div id="ln-industries" className="menu-drop-panel">
                {INDUSTRY_LINKS.map((d) => (
                  <a key={d.href} href={d.href} onClick={follow(d.href)} aria-current={active === d.href ? 'page' : undefined}>
                    <b>{d.label}</b><span>{d.sub}</span>
                  </a>
                ))}
              </div>
            </div>
          ) : (
            <a key={l.href} href={l.href} onClick={follow(l.href)} aria-current={active === l.href ? 'page' : undefined} className={active === l.href ? 'active' : undefined}>{l.label}</a>
          )))}
          <button type="button" className="menu-login" onClick={() => { setOpen(false); onSignIn?.(); }}>Log in</button>
        </nav>

        <div className="nav-ctas">
          <button type="button" className="login" onClick={onSignIn}>Log in</button>
          <button type="button" className="btn btn-primary" onClick={() => onGetStarted?.()}>Get free audit</button>
          <button
            type="button" className="menu-toggle" aria-label={open ? 'Close menu' : 'Open menu'}
            aria-expanded={open} aria-controls="ln-menu" onClick={() => setOpen((o) => !o)}
          >
            <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              {open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
