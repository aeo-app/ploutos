import { useEffect, useRef, useState } from 'react';
import { CheckIcon } from './ui';
import { setSignupPrefill } from '../prefill';
import Studio from './Studio.jsx';
import Autopilot from './Autopilot.jsx';
import './HowItWorksPage.css';

/* The "How it works" page (/how-it-works), written for people who have never seen the app.
   Order: the problem → how AI picks who to recommend → the 5 steps, each with a real screen from the app
   and numbered red notes → every page in the app → your part and our part → words used in the app
   → the content studio and auto-publishing sections.
   The screens show a made-up business ("Maravi Lagoon Resort"), captured from the real app at 1440 × 900.
   A note's box and badge are given in % of that screen, so they stay in place at any size. */

const IMG = (process.env.PUBLIC_URL || '') + '/assets/how-it-works/';
const SHOT_W = 1440;
const SHOT_H = 900;

const STEPS = [
  {
    id: 'step-1', title: 'We check what AI says about you',
    text: 'We ask ChatGPT, Claude, Gemini and Google’s AI Overviews the questions your customers ask, and see which businesses they recommend. Your Dashboard shows the result in simple numbers.',
    you: 'Add your website. That’s it.',
    we: 'Ask the AI tools and build your Dashboard, then check again every month.',
    shots: [{
      key: 'dashboard', page: 'Dashboard',
      alt: 'The Dashboard of a made-up resort: AI visibility score 7 out of 100, the competitors AI recommends instead, and three smaller scores.',
      notes: [
        { box: [21.8, 33.2, 19.8, 12.8], at: [47.5, 39.6], title: 'AI visibility score', text: 'Out of 100: how often AI tools recommend you when people ask about businesses like yours. Here it’s 7, up 7 since last month.' },
        { box: [63.4, 27.3, 33, 37], at: [61.9, 30.6], title: 'Who AI recommends instead of you', text: 'The businesses AI names most often for your customers’ questions, and your share next to theirs.' },
        { box: [21.4, 68.6, 23.8, 22.8], at: [21.4, 68.6], title: 'AI answers that link to you', text: 'How many AI answers sent people to your website with a link. Here, 3 out of 48.' },
        { box: [47.2, 68.6, 23.8, 22.8], at: [47.2, 68.6], title: 'Website trust score', text: 'How much Google and AI trust your website, from 0 to 100, based on the websites that link to yours.' },
        { box: [73, 68.6, 23.8, 22.8], at: [73, 68.6], title: 'Your biggest missed search', text: 'The most searched question where AI suggests someone else. A good place to start.' },
        { box: [56.6, 16, 31.8, 4.6], at: [70, 11.3], title: 'The AI tools we check', text: 'ChatGPT, Claude, Gemini and Google’s AI Overviews. We ask them again every month.' },
        { box: [34.8, 3.3, 9.3, 4.3], at: [48, 5.4], title: 'Help inside the app', text: 'Click “How it works” on the Dashboard any time for a short guide.' },
      ],
    }],
  },
  {
    id: 'step-2', title: 'You pick the questions you want to win',
    text: 'The Prompts page lists the questions people ask AI about businesses like yours, how many people search each one, and what every AI tool answered. You tick the ones that matter most.',
    you: 'Tick the questions you care about and press Rank Me High.',
    we: 'Find the questions, count the searches and check every AI tool.',
    shots: [{
      key: 'prompts', page: 'Prompts',
      alt: 'The Prompts page: a table of questions with monthly searches, the answer from each AI tool, and three questions ticked.',
      notes: [
        { box: [26.7, 34.6, 16.2, 55.1], at: [35, 33.6], title: 'Questions people ask AI', text: 'The questions your customers ask AI about businesses like yours. You can add your own too.' },
        { box: [50.6, 34.6, 6.6, 55.1], at: [54, 33.6], title: 'Searches a month', text: 'How many people search this on Google every month. A bigger number means more possible customers.' },
        { box: [56.7, 34.6, 20, 55.1], at: [66.7, 33.6], title: 'What each AI tool said', text: '“#2” means it recommended you with a link, 2nd in its answer. “✓” means it named you. “–” means you weren’t mentioned.' },
        { box: [21.95, 34.6, 2.7, 55.1], at: [23.3, 33.6], title: 'Tick the ones you want', text: 'Pick the questions that matter most to your business.' },
        { box: [82.6, 21.5, 14, 5.3], at: [77, 24], title: 'Rank Me High', text: 'Press it and we start creating content for the questions you ticked.' },
      ],
    }],
  },
  {
    id: 'step-3', title: 'We create the content',
    text: 'For every question you picked, we write a ready-to-use web page and blogs that answer it, using your business details. You read it, change anything you like, and approve it.',
    you: 'Read and approve. Add the pages to your website, or ask us to help.',
    we: 'Write the pages, the Google titles, the FAQs and the blogs.',
    shots: [
      {
        key: 'content', page: 'Content Strategy', tab: 'Website pages',
        alt: 'The Content Strategy page: three picked questions, and a ready web page with its address, Google title and description.',
        notes: [
          { box: [21.7, 25.3, 74.6, 18.9], at: [60, 18.2], title: 'The questions you picked', text: 'Each one gets its own web page. “Content ready” means it’s written and waiting for you.' },
          { box: [80.7, 56.3, 14.8, 4.3], at: [74.5, 58.5], title: 'Copy or download', text: 'Copy everything in one click, or download it as Word or PDF for whoever runs your website.' },
          { box: [21.7, 62.8, 74.6, 10], at: [19.2, 67.8], title: 'Where the page goes', text: 'A suggested address for the page on your website.' },
          { box: [21.7, 77.2, 74.6, 20.4], at: [19.2, 87], title: 'What Google shows', text: 'The title and short description people see on Google. The full page text and FAQs come right below.' },
        ],
      },
      {
        key: 'blog', page: 'Blog Topics', tab: 'Blogs',
        alt: 'The Blog Topics page: three blog ideas for one question, and the first one written in full and approved.',
        notes: [
          { box: [21.8, 12.9, 23.3, 52.8], at: [33.4, 72], title: 'Blog ideas for each question', text: '3 blog topics for every question you picked. Click one to read it.' },
          { box: [46.2, 19.3, 50, 80.5], at: [40, 82], title: 'The full blog, written for you', text: 'About 1,200 words that answer the question people ask, written about your business.' },
          { box: [46.2, 13, 50, 6.1], at: [66, 8.2], title: 'Edit, approve, download', text: 'Change anything you like, approve it, then download it as Word, Markdown or PDF.' },
        ],
      },
    ],
  },
  {
    id: 'step-4', title: 'We publish it for you',
    text: 'We turn the same questions into a month of posters and reels with your logo, and post them to your social media and Google Business Profile. We also show you the websites AI reads, so you can get listed there too.',
    you: 'Connect your accounts once, check each post, and approve it.',
    we: 'Make the posters and reels, write the captions, and post them on time.',
    shots: [
      {
        key: 'calendar', page: 'Social Media Calendar', tab: 'The calendar',
        alt: 'The Social Media Calendar: four weeks, and this week’s posters and reels by day with their posting times.',
        notes: [
          { box: [21.8, 17.1, 74.4, 8.1], at: [19.2, 21.1], title: '3 simple steps', text: 'Create the week, check each post, then schedule it or publish it now.' },
          { box: [21.8, 26, 74.4, 10.1], at: [19.2, 31], title: 'A month, week by week', text: 'Each week gets fresh posters and reels. You create one week at a time.' },
          { box: [21.8, 53.4, 52.6, 4.1], at: [79, 55.4], title: 'Filter by channel', text: 'See only Facebook, Instagram, LinkedIn, YouTube Shorts or Google Business posts.' },
          { box: [21.8, 58.4, 74.4, 38.2], at: [19.2, 77], title: 'This week’s posts', text: '5 posters and 2 reels, each with the day and time it goes out.' },
          { box: [75.6, 61.9, 9.4, 17.7], at: [91, 70], title: 'Click any post', text: 'Open it to check the caption and the image before it goes out.' },
        ],
      },
      {
        key: 'post', page: 'Social Media Calendar', tab: 'Each post',
        alt: 'One post opened: a preview of the Facebook post with its image, and steps for the caption, the image and posting it.',
        notes: [
          { box: [21.8, 10.9, 52.6, 9.1], at: [79, 15.4], title: 'Every channel', text: 'The same post, adapted for Facebook, Instagram, LinkedIn and Google Business.' },
          { box: [21.6, 26.5, 27.8, 69.7], at: [19.2, 60], title: 'See it before it goes out', text: 'Exactly how the post will look, with your name, logo and image.' },
          { box: [49.5, 26.6, 46.8, 17.2], at: [49.5, 26.6], title: 'Caption and hashtags', text: 'Written for you. Edit them if you want.' },
          { box: [49.5, 44, 46.8, 20.6], at: [49.5, 44], title: 'The image', text: 'Made for you, with your logo and contact details. Or replace it with your own photo.' },
          { box: [52.8, 76.1, 15.3, 4.2], at: [74.5, 78.2], title: 'Schedule or publish now', text: 'Pick a time, or post it right away. Scheduled posts go out on their own.' },
        ],
      },
      {
        key: 'listed', page: 'Get Listed', tab: 'Get listed',
        alt: 'The Get Listed page: 14 places AI reads, 11 that name competitors but not you, and a Reddit discussion with what to do.',
        notes: [
          { box: [20.3, 13.8, 25.1, 16.1], at: [20.3, 13.8], title: 'Places AI reads', text: 'Websites AI reads before it answers questions about businesses like yours.' },
          { box: [46.5, 13.8, 25.1, 16.1], at: [46.5, 13.8], title: 'Competitors there, not you', text: 'Pages that name your competitors but not you. Your best places to start.' },
          { box: [22.9, 49.4, 28.6, 5.4], at: [58, 51.9], title: 'A real page AI reads', text: 'Here, a Reddit discussion that AI uses for 3 of your questions.' },
          { box: [22.9, 56.1, 22, 6.3], at: [50, 59.2], title: 'Who it names instead', text: 'The competitors this page recommends. You want to be next to them.' },
          { box: [22.9, 65.8, 73.3, 4.1], at: [62, 74.6], title: 'What to do', text: 'One clear action for each page. “Open page” takes you straight there.' },
        ],
      },
    ],
  },
  {
    id: 'step-5', title: 'You see what changed',
    text: 'Every month we ask the AI tools again. Your scores update, and green numbers show what improved since the last check. Everything is on one page you can download and share.',
    you: 'Open your report. Download it as a PDF to share.',
    we: 'Check again every month and keep creating content.',
    shots: [{
      key: 'report', page: 'Full Report',
      alt: 'The Full Report: four scores with green changes since the last check, like +7 for being seen in AI answers.',
      notes: [
        { box: [21.8, 44.3, 74.4, 24], at: [19.2, 56], title: 'Your 4 scores', text: 'How often AI names you, your share against competitors, AI answers that link to you, and how much your website is trusted.' },
        { box: [23.1, 56.2, 11.2, 3], at: [37, 57.7], title: 'What changed', text: 'Green numbers show what improved since last month’s check. Here, +7.' },
        { box: [86.9, 2.9, 7.9, 4.8], at: [81.5, 5.3], title: 'Export PDF', text: 'Download the full report to share with your team.' },
      ],
    }],
  },
];

const DECIDES = [
  { title: 'Pages that answer the question', text: 'AI tools tend to quote websites that clearly answer what people ask.', so: 'So we write those pages and blogs for you.' },
  { title: 'Other websites that mention you', text: 'Reviews, best-of lists and discussions on websites AI trusts.', so: 'So we show you exactly where to get listed.' },
  { title: 'Being active and easy to find', text: 'Fresh posts on social media and your Google Business Profile.', so: 'So we post for you every week.' },
];

const APP_PAGES = [
  { group: 'Overview', pages: [
    ['Dashboard', 'Your AI score, who AI recommends instead of you, and what to do next.'],
    ['Full Report', 'Everything about how you show up in AI search, on one page. Download it as a PDF.'],
  ] },
  { group: 'Analytics', pages: [
    ['Prompts', 'The questions people ask AI about your business, and what each AI tool answered.'],
    ['Competitors', 'Who AI tools recommend in your area of business, and how often.'],
    ['Domain Authority', 'How much Google and AI trust your website, and websites that could link to you.'],
    ['Get Listed', 'Discussions, lists and directories AI reads, and how to get on them.'],
    ['Insights', 'Real speed and health checks of your website, from Google.'],
  ] },
  { group: 'Content', pages: [
    ['Company Profile', 'Your logo, contact details and photos. We use them on every post and page.'],
    ['Content Strategy', 'Ready-to-use web pages for the questions you picked.'],
    ['SEO Strategy', 'Help to rank higher on Google for a keyword you choose.'],
    ['Blog Topics', 'Blogs written to win the questions you picked.'],
    ['Social Media Calendar', 'A month of posters and reels for every channel, posted for you.'],
  ] },
  { group: 'Account', pages: [
    ['Billing & Plans', 'Your plan, your payments and what’s included.'],
    ['Team', 'Invite people from your company to use the app with you.'],
  ] },
];

const YOU_DO = [
  'Add your website and business details (once)',
  'Tick the questions you want to win',
  'Read and approve the content',
  'Connect your social media accounts (once)',
  'Add the new pages to your website, or ask us to help',
];
const WE_DO = [
  'Ask 4 AI tools your customers’ questions, every month',
  'Find who AI recommends instead of you, and why',
  'Write your web pages and blogs',
  'Make posters and reels with your logo',
  'Post them to Facebook, Instagram, LinkedIn, Google Business and YouTube',
  'Check again next month and show you what changed',
];

const TERMS = [
  ['Prompt', 'A question people ask an AI tool, like “best honeymoon resort in the Maldives”.'],
  ['AI visibility score', 'How often AI tools recommend you for your customers’ questions, from 0 to 100.'],
  ['Who AI recommends instead of you', 'The businesses AI names most often for those questions.'],
  ['Linked (#2)', 'AI recommended you with a link to your website. The number is your place in its answer.'],
  ['Named (✓)', 'AI mentioned you, but without a link.'],
  ['Website trust score', 'Also called Domain Authority: how much Google and AI trust your website, based on the websites that link to it.'],
  ['Searches a month', 'How many people search a question on Google each month.'],
  ['AI Overviews', 'The AI answer Google shows at the top of its search results.'],
  ['Rank Me High', 'The button that starts content for the questions you ticked.'],
  ['Brand kit', 'Your logo and contact details, used on every poster and page.'],
];

const STEP_LINKS = ['We check what AI says', 'You pick questions', 'We create content', 'We publish it', 'You see what changed'];

function AuditForm({ onGetStarted }) {
  const [site, setSite] = useState('');
  const submit = (e) => {
    e.preventDefault();
    setSignupPrefill({ domain: site });
    onGetStarted?.();
  };
  return (
    <form className="audit-form hiw-form" onSubmit={submit}>
      <label htmlFor="site-how" className="sr-only">Your website address</label>
      <input id="site-how" type="text" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck="false"
        autoComplete="url" placeholder="yourbusiness.com" value={site} onChange={(e) => setSite(e.target.value)} />
      <button type="submit" className="btn btn-primary btn-lg">Get my free audit</button>
    </form>
  );
}

// Where the arrow from a badge should end: the closest point on the box's edge. null when the badge sits on or in the box.
function arrowTo(b, r, minLen) {
  const tx = Math.min(Math.max(b[0], r.x), r.x + r.w);
  const ty = Math.min(Math.max(b[1], r.y), r.y + r.h);
  const dx = tx - b[0];
  const dy = ty - b[1];
  const len = Math.hypot(dx, dy);
  return len < minLen ? null : { tx, ty, ux: dx / len, uy: dy / len };
}

function Shot({ shot, active, setActive }) {
  const wrap = useRef(null);
  const [width, setWidth] = useState(1100);
  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width || 1100));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Drawn in the screen's own 1440 × 900 units; k turns on-screen pixels into those units so lines and badges keep one size.
  const k = SHOT_W / width;
  const small = width < 640;
  const rad = (small ? 10 : 15) * k;
  const head = (small ? 7 : 11) * k;
  const stroke = (small ? 1.75 : 2.5) * k;
  const px = (p, total) => (p / 100) * total;

  return (
    <div className="hiw-frame">
      <div className="hiw-bar">
        <i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" /><span>AEO-APP.ai · {shot.page}</span>
        <a href={`${IMG}${shot.key}-2160.webp`} target="_blank" rel="noopener noreferrer" aria-label={`Open the ${shot.page} screen full size`}>Full size ↗</a>
      </div>
      <div className="hiw-canvas" ref={wrap}>
        <img src={`${IMG}${shot.key}-2160.webp`} srcSet={`${IMG}${shot.key}-1080.webp 1080w, ${IMG}${shot.key}-2160.webp 2160w`}
          sizes="(max-width: 1200px) 100vw, 1150px" width="2160" height="1350" alt={shot.alt} loading="lazy" decoding="async" />
        <svg className={'hiw-marks' + (active != null ? ' focus' : '')} viewBox={`0 0 ${SHOT_W} ${SHOT_H}`} aria-hidden="true">
          {shot.notes.map((n, i) => {
            const r = { x: px(n.box[0], SHOT_W), y: px(n.box[1], SHOT_H), w: px(n.box[2], SHOT_W), h: px(n.box[3], SHOT_H) };
            const b = [px(n.at[0], SHOT_W), px(n.at[1], SHOT_H)];
            const a = arrowTo(b, r, rad + head + 6 * k);
            return (
              <g key={n.title} className={'hiw-mark' + (active === i ? ' on' : '')}
                onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive(null)}>
                <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={8 * k} strokeWidth={stroke} className="hiw-box" />
                {a && (
                  <>
                    <line x1={b[0] + a.ux * (rad + 2 * k)} y1={b[1] + a.uy * (rad + 2 * k)} x2={a.tx - a.ux * head * 0.8} y2={a.ty - a.uy * head * 0.8}
                      strokeWidth={stroke} className="hiw-line" />
                    <polygon className="hiw-tip"
                      points={`${a.tx},${a.ty} ${a.tx - a.ux * head - a.uy * head * 0.6},${a.ty - a.uy * head + a.ux * head * 0.6} ${a.tx - a.ux * head + a.uy * head * 0.6},${a.ty - a.uy * head - a.ux * head * 0.6}`} />
                  </>
                )}
                <circle cx={b[0]} cy={b[1]} r={rad} strokeWidth={2 * k} className="hiw-dot" />
                <text x={b[0]} y={b[1]} dy="0.36em" fontSize={rad * 1.15} className="hiw-num">{i + 1}</text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

function Notes({ notes, active, setActive }) {
  return (
    <ol className="hiw-notes">
      {notes.map((n, i) => (
        <li key={n.title} className={active === i ? 'on' : undefined} tabIndex={0}
          onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive(null)} onFocus={() => setActive(i)} onBlur={() => setActive(null)}>
          <span className="hiw-n" aria-hidden="true">{i + 1}</span>
          <span><b>{n.title}</b>{n.text}</span>
        </li>
      ))}
    </ol>
  );
}

function Step({ step, index }) {
  const [tab, setTab] = useState(0);
  const [active, setActive] = useState(null);
  const shot = step.shots[tab];
  const pick = (i) => { setTab(i); setActive(null); };
  const where = [...new Set(step.shots.map((s) => s.page))];

  return (
    <section id={step.id} className="hiw-step" aria-labelledby={`${step.id}-h`}>
      <div className="hiw-step-head">
        <div className="hiw-step-title">
          <span className="hiw-step-n">Step {index + 1}</span>
          <h3 id={`${step.id}-h`}>{step.title}</h3>
          <p>{step.text}</p>
        </div>
        <dl className="hiw-roles">
          <div><dt>You</dt><dd>{step.you}</dd></div>
          <div><dt>We</dt><dd>{step.we}</dd></div>
          <div className="where"><dt>In the app</dt><dd>{where.join(' and ')}</dd></div>
        </dl>
      </div>

      {step.shots.length > 1 && (
        <div className="hiw-tabs" role="tablist" aria-label={`Screens for step ${index + 1}`}>
          {step.shots.map((s, i) => (
            <button key={s.key} type="button" role="tab" id={`${step.id}-tab-${i}`} aria-selected={tab === i}
              aria-controls={`${step.id}-panel`} className={tab === i ? 'on' : undefined} onClick={() => pick(i)}>
              {s.tab}
            </button>
          ))}
        </div>
      )}

      <div id={`${step.id}-panel`} {...(step.shots.length > 1 ? { role: 'tabpanel', 'aria-labelledby': `${step.id}-tab-${tab}` } : {})}>
        <Shot shot={shot} active={active} setActive={setActive} />
        <Notes notes={shot.notes} active={active} setActive={setActive} />
      </div>
    </section>
  );
}

export default function HowItWorksPage({ onGetStarted }) {
  return (
    <>
      <section className="hiw-hero" id="top">
        <div className="hiw-wrap">
          <p className="hiw-kicker">How it works</p>
          <h1>How AEO-APP.ai gets AI to <span className="accent">recommend your business</span></h1>
          <p className="hiw-lede">We check what ChatGPT, Gemini, Claude and Google’s AI say about you, create the content that helps them recommend you, and post it for you. Below, we walk you through every step with real screens from the app.</p>
          <ol className="hiw-jump" aria-label="The 5 steps">
            {STEP_LINKS.map((label, i) => (
              <li key={label}><a href={`#step-${i + 1}`}><span>{i + 1}</span>{label}</a></li>
            ))}
          </ol>
          <AuditForm onGetStarted={onGetStarted} />
          <p className="hiw-hero-note"><CheckIcon size={16} />Free audit, no card needed</p>
        </div>
      </section>

      <section className="hiw-sec" aria-labelledby="hiw-problem-h">
        <div className="hiw-wrap hiw-problem">
          <div className="hiw-problem-copy">
            <p className="hiw-kicker">Why it matters</p>
            <h2 id="hiw-problem-h">Your customers now ask AI where to go</h2>
            <p>Instead of scrolling through Google, more and more people ask ChatGPT, Gemini, Claude or Google’s AI: “Which one should I choose?”</p>
            <p>AI answers with just a few names. If yours isn’t one of them, that customer may never find you, even if you’re the best choice.</p>
            <p className="strong">AEO-APP.ai finds out what AI says about you, then helps change it.</p>
          </div>
          <figure className="hiw-chat">
            <div className="hiw-chat-top"><span className="hiw-chat-label">Example</span><span>An AI assistant</span></div>
            <p className="hiw-q">Best overwater villa resort in the Maldives for a honeymoon?</p>
            <div className="hiw-a">
              <p>Here are three popular choices:</p>
              <ol>
                <li><b>Coralia Island Resort</b>: private pool villas and sunset dinners on the beach.</li>
                <li><b>Velaro Atoll Retreat</b>: adults only, with a spa over the water.</li>
                <li><b>Sunreef Water Villas</b>: glass floors and great snorkelling.</li>
              </ol>
            </div>
            <p className="hiw-miss"><span aria-hidden="true">✕</span>Maravi Lagoon Resort isn’t in the answer, even though it has overwater villas with private pools.</p>
            <figcaption>A made-up example. Every business on this page is made up.</figcaption>
          </figure>
        </div>
      </section>

      <section className="hiw-sec tint" aria-labelledby="hiw-decide-h">
        <div className="hiw-wrap">
          <div className="hiw-head">
            <p className="hiw-kicker">How AI chooses</p>
            <h2 id="hiw-decide-h">What makes AI recommend a business</h2>
            <p>AI tools tend to recommend businesses they can find and trust. That usually comes down to three things.</p>
          </div>
          <ol className="hiw-decide">
            {DECIDES.map((d, i) => (
              <li key={d.title}>
                <span className="hiw-decide-n" aria-hidden="true">{i + 1}</span>
                <h3>{d.title}</h3>
                <p>{d.text}</p>
                <p className="so"><CheckIcon size={16} />{d.so}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="hiw-sec" aria-labelledby="hiw-steps-h">
        <div className="hiw-wrap">
          <div className="hiw-head">
            <p className="hiw-kicker">Step by step</p>
            <h2 id="hiw-steps-h">The 5 steps, inside the app</h2>
            <p>Each screen below is from the real app, filled in for a made-up resort called Maravi Lagoon Resort. The red numbers explain what you’re looking at. Point at a number or a note to highlight it.</p>
          </div>
          {STEPS.map((s, i) => <Step key={s.id} step={s} index={i} />)}
        </div>
      </section>

      <section className="hiw-sec tint" aria-labelledby="hiw-pages-h">
        <div className="hiw-wrap">
          <div className="hiw-head">
            <p className="hiw-kicker">Inside the app</p>
            <h2 id="hiw-pages-h">What every page in the app is for</h2>
            <p>The menu on the left of the app, in plain words.</p>
          </div>
          <div className="hiw-pages">
            {APP_PAGES.map((g) => (
              <div key={g.group} className="hiw-pages-group">
                <h3>{g.group}</h3>
                <dl>
                  {g.pages.map(([name, text]) => <div key={name}><dt>{name}</dt><dd>{text}</dd></div>)}
                </dl>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="hiw-sec" aria-labelledby="hiw-split-h">
        <div className="hiw-wrap">
          <div className="hiw-head">
            <p className="hiw-kicker">Who does what</p>
            <h2 id="hiw-split-h">Your part is small. We do the rest.</h2>
          </div>
          <div className="hiw-split">
            <div className="hiw-split-you">
              <h3>What you do</h3>
              <p className="sub">Mostly ticking and approving</p>
              <ul>{YOU_DO.map((t) => <li key={t}><CheckIcon size={16} />{t}</li>)}</ul>
            </div>
            <div className="hiw-split-we">
              <h3>What we do</h3>
              <p className="sub">Every month, for you</p>
              <ul>{WE_DO.map((t) => <li key={t}><CheckIcon size={16} />{t}</li>)}</ul>
            </div>
          </div>
        </div>
      </section>

      <section className="hiw-sec tint" aria-labelledby="hiw-terms-h">
        <div className="hiw-wrap">
          <div className="hiw-head">
            <p className="hiw-kicker">Words you’ll see</p>
            <h2 id="hiw-terms-h">What the words in the app mean</h2>
          </div>
          <dl className="hiw-terms">
            {TERMS.map(([t, d]) => <div key={t}><dt>{t}</dt><dd>{d}</dd></div>)}
          </dl>
        </div>
      </section>

      <Studio />
      <Autopilot />
    </>
  );
}
