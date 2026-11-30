import { useState } from 'react';
import { CheckIcon } from './ui';
import { setSignupPrefill } from '../prefill';
import { JsonLd } from '../../../components/JsonLd';
import { buildFaqPageSchema } from '../schema';
import { followLandingLink } from '../scrollUtils';
import { CLIENTS } from '../clients';
import { INDUSTRY_LIST } from '../industries/industryPages';
import { Ico } from '../industries/icons';
import './WhoWeHelp.css';

/* The "Who we help" page (/who-we-help).
   Order: who we help (startups, SMEs, agencies) → real clients (scrolling logos) → industries (each opens its own page)
   → how it works → FAQ. Client names, industries and countries are real AEO App customers (see ../clients.js). */

const AUDIENCES = [
  { icon: 'rocket', tag: 'Startups', title: 'Get known by AI from day one',
    text: 'New brands have few reviews and few websites mentioning them, so AI doesn’t know them yet. We change that.',
    points: ['Find the questions your buyers ask AI', 'Content that explains what you do', 'Mentions on trusted websites'] },
  { icon: 'store', tag: 'SMEs and local businesses', title: 'A marketing team, without hiring one',
    text: 'We create your content and auto-publish it every week, so you can focus on running the business.',
    points: ['Posters, reels and blogs every week', 'Auto-published to Google and social media', 'A simple monthly report'] },
  { icon: 'layers', tag: 'Agencies', title: 'Every client brand in one place',
    text: 'Track and grow AI visibility for several brands from a single account.',
    points: ['Up to 4 websites on the Scale plan', 'Content and posting for each brand', 'Audits and fixes for every website'] },
];

const STEPS = [
  { title: 'Free AI audit', text: 'See what ChatGPT, Claude, Gemini and Google AI say about you, and who they recommend instead.',
    gets: ['Your AI visibility score', 'The competitors AI names'] },
  { title: 'We create your content', text: 'Website pages, blogs, posters and reels that answer your customers’ questions.',
    gets: ['Your logo and contact details', 'You approve everything'] },
  { title: 'We auto-publish and track', text: 'Every week to Google Business Profile, Instagram, Facebook, LinkedIn and YouTube.',
    gets: ['Weekly posting, done for you', 'A monthly progress report'] },
];

const FAQ = [
  { question: 'Is AEO App only for big companies?', answer: 'No. It’s built for startups and SMEs without a marketing team, and for agencies managing several brands.' },
  { question: 'My industry isn’t listed. Can you still help?', answer: 'Yes. If your customers search for what you do, we can find their questions and help AI recommend you.' },
  { question: 'Do I need to write anything?', answer: 'No. We create the content and you approve it before it goes live.' },
  { question: 'How much does it cost?', answer: 'You start with a free audit, then pick a plan. All plans are on our Pricing page.' },
];

function AuditForm({ onGetStarted }) {
  const [site, setSite] = useState('');
  const submit = (e) => {
    e.preventDefault();
    setSignupPrefill({ domain: site });   // the sign-up form picks this up
    onGetStarted?.();
  };
  return (
    <form className="audit-form wwh-form" onSubmit={submit}>
      <label htmlFor="site-who" className="sr-only">Your website address</label>
      <input id="site-who" type="text" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck="false"
        autoComplete="url" placeholder="yourbusiness.com" value={site} onChange={(e) => setSite(e.target.value)} />
      <button type="submit" className="btn btn-primary btn-lg">Get my free audit</button>
    </form>
  );
}

// Client logos in a slow, endless row. The list is drawn twice so the loop is seamless; the copy is hidden from screen readers.
// Stops on hover and on keyboard focus; shows a still, wrapped grid when the visitor prefers less motion.
function ClientMarquee() {
  const tile = (c, copy) => (
    <li key={(copy ? 'b-' : 'a-') + c.name} aria-hidden={copy || undefined}>
      <span className="wwh-logo">
        {c.logo ? <img src={c.logo} alt={copy ? '' : c.name} loading="lazy" /> : <span className="wwh-wordmark">{c.name}</span>}
      </span>
      <span className="wwh-client"><b>{c.name}</b><span>{[c.industry, c.country].filter(Boolean).join(' · ')}</span></span>
    </li>
  );
  return (
    <div className="wwh-marquee">
      <div className="wwh-mq-view">
        <ul className="wwh-track" aria-label="Our clients">
          {CLIENTS.map((c) => tile(c, false))}
          {CLIENTS.map((c) => tile(c, true))}
        </ul>
      </div>
    </div>
  );
}

export default function WhoWeHelp({ onGetStarted }) {
  return (
    <>
      {/* ── Who we help ──────────────────────────────────────── */}
      <section className="wwh-hero" id="top">
        <div className="wwh-wrap">
          <div className="wwh-hero-copy">
            <p className="wwh-kicker">Who we help</p>
            <h1>We help <span className="accent">startups and SMEs</span> get recommended by AI.</h1>
            <p className="wwh-lede">When customers ask ChatGPT, Gemini or Google’s AI for a business like yours, we make sure your name comes up. We create the content that gets you there and publish it for you every week.</p>
            <AuditForm onGetStarted={onGetStarted} />
            <p className="wwh-hero-note">
              <span><CheckIcon size={16} />Free audit, no card needed</span>
              <a href="/how-it-works" onClick={(e) => followLandingLink(e, '/how-it-works')}>See how it works →</a>
            </p>
          </div>

          <div className="wwh-aud">
            {AUDIENCES.map((a) => (
              <article key={a.tag}>
                <div className="wwh-aud-top"><span className="wwh-ico" aria-hidden="true"><Ico name={a.icon} /></span><span className="wwh-aud-tag">{a.tag}</span></div>
                <h2>{a.title}</h2>
                <p>{a.text}</p>
                <ul>{a.points.map((p) => <li key={p}><CheckIcon size={16} />{p}</li>)}</ul>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* ── Real clients ─────────────────────────────────────── */}
      <section className="wwh-proof" aria-labelledby="wwh-proof-h">
        <div className="wwh-wrap">
          <div className="wwh-head light">
            <p className="wwh-kicker">Our clients</p>
            <h2 id="wwh-proof-h">Businesses already growing with AEO App</h2>
          </div>
          <ClientMarquee />
        </div>
      </section>

      {/* ── Industries ───────────────────────────────────────── */}
      <section className="wwh-sec" id="industries" aria-labelledby="wwh-ind-h">
        <div className="wwh-wrap">
          <div className="wwh-head">
            <p className="wwh-kicker">Industries we help</p>
            <h2 id="wwh-ind-h">Find your industry</h2>
            <p>Pick yours to see the questions your customers ask AI, and how we get you recommended.</p>
          </div>
          <ul className="wwh-sectors">
            {INDUSTRY_LIST.map((d) => (
              <li key={d.slug}>
                <a href={'/for/' + d.slug} onClick={(e) => followLandingLink(e, '/for/' + d.slug)}>
                  <span className="wwh-sico" aria-hidden="true"><Ico name={d.icon} size={20} /></span>
                  <span className="wwh-sname">{d.name}</span>
                  <span className="wwh-sgo" aria-hidden="true"><Ico name="arrow" size={18} /></span>
                </a>
              </li>
            ))}
          </ul>
          <p className="wwh-more">Don’t see yours? We help any business whose customers ask AI for recommendations. <a href="/how-it-works" onClick={(e) => followLandingLink(e, '/how-it-works')}>See how it works →</a></p>
        </div>
      </section>

      {/* ── How it works ─────────────────────────────────────── */}
      <section className="wwh-sec tint" id="steps" aria-labelledby="wwh-steps-h">
        <div className="wwh-wrap">
          <div className="wwh-head">
            <p className="wwh-kicker">How it works</p>
            <h2 id="wwh-steps-h">Three steps to getting recommended</h2>
          </div>
          <ol className="wwh-steps">
            {STEPS.map((s, i) => (
              <li key={s.title}>
                <span className="wwh-num" aria-hidden="true">{i + 1}</span>
                <h3>{s.title}</h3>
                <p>{s.text}</p>
                <ul>{s.gets.map((g) => <li key={g}><CheckIcon size={16} />{g}</li>)}</ul>
              </li>
            ))}
          </ol>
          <div className="wwh-cta">
            <button type="button" className="btn btn-primary btn-lg" onClick={() => onGetStarted?.()}>Get my free audit</button>
            <a className="btn btn-ghost-light btn-lg" href="/pricing" onClick={(e) => followLandingLink(e, '/pricing')}>See plans and prices →</a>
          </div>
        </div>
      </section>

      {/* ── FAQ ──────────────────────────────────────────────── */}
      <section className="wwh-sec" id="who-faq" aria-labelledby="wwh-faq-h">
        <JsonLd data={buildFaqPageSchema(FAQ)} />
        <div className="wwh-wrap narrow">
          <div className="wwh-head"><p className="wwh-kicker">FAQ</p><h2 id="wwh-faq-h">Questions, answered</h2></div>
          <div className="faq-list">
            {FAQ.map((f, i) => (
              <details key={f.question} open={i === 0}>
                <summary>{f.question}</summary>
                <p className="a">{f.answer}</p>
              </details>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
