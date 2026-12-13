import React, { useEffect, useRef } from 'react';
import { useApp } from '../context/AppContext';
import { Icon } from './Icon';
import { restartGuide } from './Guide';
import { isActingAs } from '../api/seoApi';

const STEPS = [
  { icon: 'message-square-text', title: 'We check what AI says about you',
    text: 'We ask ChatGPT, Claude, Gemini and Google AI Overviews the questions your customers ask, and see which businesses they recommend. We check again every month.' },
  { icon: 'check', title: 'You pick the questions you want to win',
    text: 'Tick the questions that matter most to your business, then press Rank Me High.' },
  { icon: 'sparkles', title: 'We create the content',
    text: 'A content plan, website pages, blogs, posters and reels for those questions, with your logo and contact details.' },
  { icon: 'calendar-days', title: 'We publish it for you',
    text: 'Connect your social accounts once. You approve each post, and we publish it to Google Business Profile, Instagram, Facebook, LinkedIn and YouTube.' },
  { icon: 'chart-column', title: 'You see what changed',
    text: 'After each monthly check, your dashboard shows your new score and who AI recommends now.' },
];

const TERMS = [
  ['AI visibility score', 'How often AI tools recommend you for your customers’ questions, from 0 to 100.'],
  ['Who AI recommends instead of you', 'The businesses AI names most often for those questions.'],
  ['Linked / Named', 'Linked means AI recommended you with a link to your website. Named means it mentioned you without a link.'],
  ['Website trust score', 'How much Google and AI trust your website, based on the other websites that link to it.'],
];

/** "How AEO-APP helps your business": a plain-language explainer opened from the info button on the dashboard. */
export function HowItWorksModal({ onClose }) {
  const { state } = useApp();
  const closeRef = useRef(null);
  const company = state.request.company_name;
  const canTour = !state.isAdmin && !isActingAs();    // the guide is off for admins and "act as"
  useEffect(() => {
    closeRef.current?.focus();
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);

  return (
    <div className="dv-modal dv-nopr" role="dialog" aria-modal="true" aria-labelledby="dv-how-h" onClick={onClose} data-testid="how-it-works">
      <div className="dv-modal-card dv-how" onClick={e => e.stopPropagation()}>
        <div className="dv-modal-head">
          <div className="dv-row-t">
            <div className="dv-col" style={{ gap: 4 }}>
              <h2 id="dv-how-h" className="dv-h2">How AEO-APP helps {company || 'your business'}</h2>
              <p className="dv-sub" style={{ margin: 0 }}>More and more people ask AI tools which business to choose. We help make sure they name you.</p>
            </div>
            <button type="button" ref={closeRef} className="dv-x" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>
          </div>
        </div>
        <div className="dv-modal-body">
          <ol className="dv-how-steps">
            {STEPS.map((s, i) => (
              <li key={s.title}>
                <span className="dv-how-ico" aria-hidden="true"><Icon name={s.icon} size={18} /></span>
                <div className="dv-col" style={{ gap: 3 }}>
                  <b><span className="dv-how-n">{i + 1}.</span> {s.title}</b>
                  <span>{s.text}</span>
                </div>
              </li>
            ))}
          </ol>
          <h3 className="dv-how-h3">What your numbers mean</h3>
          <dl className="dv-how-terms">
            {TERMS.map(([t, d]) => (
              <div key={t}><dt>{t}</dt><dd>{d}</dd></div>
            ))}
          </dl>
        </div>
        <div className="dv-how-foot">
          <a href="/blog/aeo-app-beginners-guide-free-audit-first-ai-citation" target="_blank" rel="noreferrer">Read the beginner’s guide ↗</a>
          <div className="dv-row-c" style={{ gap: 8 }}>
            {canTour && <button type="button" className="dv-btn" onClick={() => { onClose(); restartGuide(); }} data-testid="restart-guide">Show me around</button>}
            <button type="button" className="dv-btn primary" onClick={onClose}>Got it</button>
          </div>
        </div>
      </div>
    </div>
  );
}
