import { useState } from 'react';
import { CheckIcon, SectionHead } from '../components/ui';
import { setSignupPrefill } from '../prefill';
import Contact from '../components/Contact.jsx';
import { JsonLd } from '../../../components/JsonLd';
import { buildFaqPageSchema } from '../schema';
import { followLandingLink } from '../scrollUtils';
import { MOVERS } from './movers';
import './IndustryPage.css';

/* A landing page written for one industry (today: moving companies). The words live in ./movers.js; this file is the layout.
   Kept short: the questions customers ask AI, how we get the business recommended, and the content we create and auto-publish.
   The sign-up form is the main site's own; prices live on the Pricing page (linked, not repeated). */

export const INDUSTRY_CONTENT = { movers: MOVERS };

const PATHS = {
  truck: 'M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2M15 18H9M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14M15 18a2 2 0 1 0 4 0a2 2 0 1 0-4 0M5 18a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  search: 'M3 11a8 8 0 1 0 16 0a8 8 0 1 0-16 0M21 21l-4.3-4.3',
  send: 'M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z',
  sparkle: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z',
  x: 'M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20zM15 9l-6 6M9 9l6 6',
  chat: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  play: 'M8 5l12 7-12 7z',
};
const Ico = ({ name, size = 22 }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={PATHS[name]} /></svg>
);

const STATUS = { none: ['Not mentioned', 'bad'], mentioned: ['Mentioned', 'warn'], linked: ['Linked', 'good'] };

function AuditForm({ placeholder, onGetStarted }) {
  const [site, setSite] = useState('');
  const submit = (e) => {
    e.preventDefault();
    setSignupPrefill({ domain: site });   // the sign-up form picks this up
    onGetStarted?.();
  };
  return (
    <form className="audit-form" onSubmit={submit}>
      <label htmlFor="site-industry" className="sr-only">Your website address</label>
      <input id="site-industry" type="text" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck="false"
        autoComplete="url" placeholder={placeholder} value={site} onChange={(e) => setSite(e.target.value)} />
      <button type="submit" className="btn btn-primary btn-lg">Get my free audit</button>
    </form>
  );
}

export function IndustryPage({ industry, onGetStarted }) {
  const c = INDUSTRY_CONTENT[industry];
  if (!c) return null;
  const q = c.questions;
  const k = c.content;

  return (
    <>
      {/* ── Hero ─────────────────────────────────────────────── */}
      <section className="hero ind-hero" id="top">
        <div className="hero-in">
          <div className="hero-copy">
            <p className="ind-eyebrow"><span className="ind-eyebrow-ico"><Ico name={c.icon} size={15} /></span>{c.eyebrow}</p>
            <h1>{c.h1} <span className="accent">{c.h1Accent}</span></h1>
            <p className="hero-lede">{c.lede}</p>
            <AuditForm placeholder={c.placeholder} onGetStarted={onGetStarted} />
            <ul className="ticks">{c.ticks.map((t) => <li key={t}><CheckIcon size={16} />{t}</li>)}</ul>
            <div className="ind-built">
              <span>Built for</span>
              {c.builtFor.map((b) => <span key={b} className="chip">{b}</span>)}
            </div>
          </div>

          <div className="hero-visual">
            <div className="ind-answer-wrap">
              <figure className="ind-answer" aria-label="Example of an AI answer">
                <div className="ind-card-bar">
                  <b className="ind-bar-title"><Ico name="sparkle" size={16} />What AI answers today</b>
                  <span className="pill">Example</span>
                </div>
                <div className="ind-answer-body">
                  <p className="ind-ask">{c.chat.question}</p>
                  <div className="ind-reply">
                    <span className="ind-bot" aria-hidden="true"><Ico name="sparkle" size={15} /></span>
                    <div className="ind-reply-in">
                      <p>{c.chat.intro}</p>
                      <ol className="ind-picks">
                        {c.chat.picks.map((p, i) => (
                          <li key={p.name}><span className="n" aria-hidden="true">{i + 1}</span><span><b>{p.name}</b><span>{p.why}</span></span></li>
                        ))}
                      </ol>
                    </div>
                  </div>
                </div>
                <figcaption className="ind-missing"><Ico name="x" size={16} />{c.chat.missing}</figcaption>
              </figure>
              <div className="ind-tiles">
                <div><span>AI visibility score</span><p><b>{c.audit.score}</b><small>/100</small><span className="ind-tag bad">Low</span></p></div>
                <div><span>{c.audit.rivalsLabel}</span><p><b>{c.audit.rivals}</b></p></div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── The questions customers ask AI ───────────────────── */}
      <section className="sec" id="questions">
        <div className="sec-in">
          <SectionHead eyebrow="Your free audit" title={q.title} lead={q.lead} />
          <div className="ind-card ind-qs" aria-label="Example questions customers ask AI">
            <div className="ind-card-bar"><b>Questions customers ask AI</b><span className="pill">Example data</span></div>
            <ul>
              {q.list.map(([topic, text, st, pos]) => (
                <li key={text}>
                  <span className="ind-topic">{topic}</span>
                  <span className="ind-q">“{text}”</span>
                  <span className={'ind-tag ' + STATUS[st][1]}>{STATUS[st][0]}{pos ? ` · #${pos}` : ''}</span>
                </li>
              ))}
            </ul>
            <p className="ind-legend"><strong className="good">Linked</strong>: AI named you and linked your website. <strong className="warn">Mentioned</strong>: named, no link. <strong className="bad">Not mentioned</strong>: AI recommended someone else.</p>
          </div>
          <div className="ind-center">
            <button type="button" className="btn btn-primary btn-lg" onClick={() => onGetStarted?.()}>Check my questions free</button>
          </div>
        </div>
      </section>

      {/* ── How we help ──────────────────────────────────────── */}
      <section className="sec tint bordered" id="how">
        <div className="sec-in">
          <SectionHead center eyebrow="How we help" title="How we get movers recommended" />
          <ol className="ind-steps">
            {c.steps.map((s, i) => (
              <li key={s.title}>
                <div className="ind-step-top"><span className="ind-ico" aria-hidden="true"><Ico name={s.icon} /></span><span className="ind-pnum">0{i + 1}</span></div>
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </li>
            ))}
          </ol>
          <p className="fine-center">Every month we ask the AI tools again and show you what changed.</p>
        </div>
      </section>

      {/* ── Content we create and auto-publish ───────────────── */}
      <section className="sec" id="content">
        <div className="sec-in">
          <div className="ind-content-head">
            <SectionHead eyebrow="Content we create and auto-publish" title="One moving question. A week of content, auto-published." lead={k.lead} />
            <div className="question-bubble"><Ico name="chat" size={18} /><span>“{k.question}”</span></div>
          </div>
          <div className="ind-content">
            <article>
              <p className="ind-ctag"><i style={{ background: '#1E4FD8' }} />Website page</p>
              <div className="ind-mock page" aria-hidden="true">
                <div className="win">
                  <div className="bar"><i /><i /><i /><span>{k.page.url}</span></div>
                  <div className="doc"><b>{k.page.title}</b><s style={{ width: '94%' }} /><s style={{ width: '78%' }} />
                    {[46, 54, 40].map((w) => <span key={w} className="row"><s style={{ width: w + '%' }} /><s className="v" /></span>)}
                  </div>
                </div>
              </div>
              <div className="ind-cbody"><h3>{k.page.title}</h3><p>{k.page.meta}</p></div>
            </article>
            <article>
              <p className="ind-ctag"><i style={{ background: '#0F7A55' }} />Guide</p>
              <div className="ind-mock guide" aria-hidden="true">
                <b>{k.guide.title}</b>
                {[70, 58, 64, 50].map((w, i) => <span key={w} className="step"><em>{i + 1}</em><s style={{ width: w + '%' }} /></span>)}
              </div>
              <div className="ind-cbody"><h3>{k.guide.title}</h3><p>{k.guide.meta}</p></div>
            </article>
            <article>
              <p className="ind-ctag"><i style={{ background: '#C13584' }} />Reel</p>
              <div className="ind-mock reel" aria-hidden="true">
                <span className="time">0:30</span>
                <span className="play"><Ico name="play" size={20} /></span>
                <span className="cap"><b>{k.reel.title}</b><small>YOUR LOGO</small></span>
              </div>
              <div className="ind-cbody"><h3>{k.reel.title}</h3><p>{k.reel.meta}</p></div>
            </article>
            <article>
              <p className="ind-ctag"><i style={{ background: '#7C3AED' }} />Poster</p>
              <div className="ind-mock poster" aria-hidden="true">
                <span><b>{k.poster.big}</b><small>{k.poster.sub}</small></span>
                <span className="foot"><em>YOUR LOGO</em><em>YOUR PHONE</em></span>
              </div>
              <div className="ind-cbody"><h3>{k.poster.big} {k.poster.sub}</h3><p>{k.poster.meta}</p></div>
            </article>
            <article>
              <p className="ind-ctag"><i style={{ background: '#0F7A55' }} />{k.post.channel}</p>
              <div className="ind-mock post" aria-hidden="true">
                <div className="card">
                  <span className="who"><em>Y</em><span><b>Your business</b><small>Just now</small></span></span>
                  <span className="txt">{k.post.text}</span>
                  <span className="img" />
                  <span className="cta">{k.post.cta}</span>
                </div>
              </div>
              <div className="ind-cbody"><h3>{k.post.text}</h3><p>{k.post.meta}</p></div>
            </article>
          </div>

          <div className="ind-week" aria-label="Example week of auto-published posts">
            <div className="ind-card-bar"><b>Auto-published this week</b><span className="pill">Example</span></div>
            <ul>
              {k.week.map((w) => (
                <li key={w.day}>
                  <span className="ind-day">{w.day}</span>
                  <span className="ind-wk"><b>{w.type}: {w.title}</b><span>{w.where}</span></span>
                  <span className={'ind-wstatus ' + w.kind}>{w.kind === 'ok' && <CheckIcon size={14} />}{w.status}</span>
                </li>
              ))}
            </ul>
          </div>
          <p className="fine-center">Sample content. Your posts carry your own logo and contact details, and nothing goes live until you approve it.</p>
        </div>
      </section>

      {/* ── Our clients, then a short way to the prices ─────── */}
      <section className="sec tint bordered" id="clients" aria-label="Our clients and plans">
        <div className="sec-in">
          {c.clients?.length > 0 && (<>
            <div className="sec-head center"><p className="eyebrow">Our clients</p><h2>{c.clientsTitle}</h2></div>
            <ul className="ind-clients">
              {c.clients.map((cl) => (
                <li key={cl.name}>
                  <span className="ind-mono" aria-hidden="true">{cl.name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()}</span>
                  <span className="ind-client"><b>{cl.name}</b>{cl.legal && cl.legal !== cl.name && <small>{cl.legal}</small>}</span>
                </li>
              ))}
            </ul>
          </>)}
          <div className="ind-plans">
            <div>
              <h3>Start with a free audit. Pick a plan when you’re ready.</h3>
              <p>Simple plans for moving companies, from AI tracking to a full content engine that auto-publishes for you every week.</p>
            </div>
            <div className="ind-plans-cta">
              <a className="btn btn-ghost-light btn-lg" href="/pricing" onClick={(e) => followLandingLink(e, '/pricing')}>See plans and prices →</a>
              <button type="button" className="btn btn-primary btn-lg" onClick={() => onGetStarted?.()}>Get my free audit</button>
            </div>
          </div>
        </div>
      </section>

      {/* ── FAQ ──────────────────────────────────────────────── */}
      <section className="sec" id="faq">
        <JsonLd data={buildFaqPageSchema(c.faq)} />
        <div className="sec-in narrow">
          <div className="sec-head center"><p className="eyebrow">FAQ</p><h2>{c.faqTitle}</h2></div>
          <div className="faq-list">
            {c.faq.map((f, i) => (
              <details key={f.question} open={i === 0}>
                <summary>{f.question}</summary>
                <p className="a">{f.answer}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <Contact onStart={onGetStarted} title={c.cta.title} text={c.cta.text} />
    </>
  );
}
