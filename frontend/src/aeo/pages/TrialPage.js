import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { usePayment } from '../../context/PaymentContext';
import { usePassPrice } from '../../components/payment/StarterPass';
import { openPaywall } from '../../utils/paywall';
import { isActingAs } from '../../api/seoApi';
import { socialPublishApi } from '../../api/socialPublishApi';
import { useAeo } from '../AeoContext';
import { useSocialChannels } from '../social';
import { Icon } from '../Icon';
import { ENGINES, copyToClipboard, hostOf, isReal, num, overallVis } from '../utils';
import '../trial.css';

const POLL_MS = 3000;
const TRIAL_QUESTIONS = 3;
const BLOG_WORDS = 600;      // BLOG_WORDS in the backend's trial_service
const PLAN_QUESTIONS = 20;   // PAID_PROMPT_COUNT in the backend: what the Starter Pass and every plan check
const STEPS = [
  { id: 'check', label: 'AI check', icon: 'eye' },
  { id: 'question', label: 'Your question', icon: 'target' },
  { id: 'plan', label: 'Content plan', icon: 'lightbulb' },
  { id: 'blog', label: 'Blog', icon: 'file-text' },
  { id: 'media', label: 'Poster & reel', icon: 'image' },
  { id: 'next', label: "What's next", icon: 'sparkles' },
];
const TITLES = {
  check: (co) => `How AI tools see ${co}`,
  question: (co, t) => (t.question ? 'The question you picked' : 'Pick a question to work on'),
  plan: () => 'Your content plan for this question',
  blog: (co, t) => (t.topic || t.blog ? 'A blog written for you' : 'Pick a blog topic'),
  media: () => 'A poster and a reel for your social media',
  next: () => 'What happens next',
};
// What each platform takes, as on the dashboard: a reel only goes to video platforms, the poster to image ones.
const CAN_POST = { facebook: ['poster', 'reel'], instagram: ['poster', 'reel'], linkedin: ['poster'], google_business: ['poster'], youtube: ['reel'] };
// Connecting a social account leaves the app and comes back to it: this reopens the step the customer was on.
const STEP_KEY = 'aeo_trial_step';
const rememberTrialStep = (id) => { try { sessionStorage.setItem(STEP_KEY, id); } catch (_) { /* private mode: lands on the default step */ } };
const takeTrialStep = () => {
  try { const v = sessionStorage.getItem(STEP_KEY); sessionStorage.removeItem(STEP_KEY); return v; } catch (_) { return null; }
};
const engineLabel = (e) => (e === 'AI Overviews' ? 'Google AI Overviews' : e);
const named = (x) => x != null && x !== 0;
const cap = (s) => (s || 'Blog').charAt(0) + (s || 'Blog').slice(1).toLowerCase();

/** One status per step for the step bar: done, running, failed, needs_logo, pick (the customer's turn) or waiting. */
function stepStatus(trial, id) {
  const st = trial.steps || {};
  if (id === 'next') return ['blog', 'poster', 'reel'].every(s => st[s] === 'done') ? 'done' : 'waiting';
  if (id !== 'media') return st[id] || 'waiting';
  const both = [st.poster || 'waiting', st.reel || 'waiting'];
  if (both.every(s => s === 'done')) return 'done';
  for (const s of ['needs_logo', 'running', 'failed']) if (both.includes(s)) return s;
  return 'waiting';
}

function Working({ title, text, children }) {
  return (
    <div className="tr-working" role="status" aria-live="polite">
      <div className="dv-tile pulse"><Icon name="sparkles" size={22} /></div>
      <h3>{title}</h3>
      {text && <p className="dv-lead">{text}</p>}
      <div className="dv-loader" style={{ width: '100%' }}><div /></div>
      {children}
    </div>
  );
}

function Waiting({ text, action }) {
  return (
    <div className="tr-working">
      <div className="dv-tile"><Icon name="clock" size={22} /></div>
      <p className="dv-lead">{text}</p>
      {action}
    </div>
  );
}

function Failed({ trial, step, onRetry, busy }) {
  const canRetry = (trial.retry || []).includes(step);
  return (
    <div className="tr-failed" role="alert">
      <h3>{trial.errors?.[step] || 'Something went wrong.'}</h3>
      <p className="dv-sub">{canRetry ? 'This happens now and then. Please try once more.' : 'You can still run your full analysis to see the complete picture.'}</p>
      {canRetry && <button type="button" className="dv-btn primary" disabled={busy} onClick={onRetry}><Icon name="refresh-cw" size={15} />{busy ? 'Trying again…' : 'Try again'}</button>}
    </div>
  );
}

/** What a step shows before its result exists. */
function NotReady({ trial, step, after, working, onRetry, busy }) {
  const s = trial.steps?.[step];
  if (s === 'failed') return <Failed trial={trial} step={step} onRetry={onRetry} busy={busy} />;
  if (s === 'running') return <Working {...working} />;
  return <Waiting text={after} />;
}

/** Shown until the question is picked: the plan, blog, poster and reel are all made for it. */
function PickQuestionFirst({ trial, onGo }) {
  const ready = trial.steps?.question === 'pick';
  return <Waiting text={ready ? 'Pick your question first. We make this for the question you pick.' : 'This step starts once the AI check is done and you pick a question.'}
    action={ready ? <button type="button" className="dv-btn primary" onClick={() => onGo(1)}>Pick my question</button> : null} />;
}

function EnginePills({ engines, sm }) {
  return (
    <span className={`tr-pills${sm ? ' sm' : ''}`}>
      {ENGINES.map((e, j) => (engines?.[j] == null ? null : (
        <span key={e} className={`tr-pill ${named(engines[j]) ? 'yes' : 'no'}`}>
          <Icon name={named(engines[j]) ? 'check' : 'x'} size={13} />{engineLabel(e)}
        </span>
      )))}
    </span>
  );
}

/** A pick-one list: the questions after the AI check, the blog topics after the plan. */
function PickList({ name, label, items, sel, onSel }) {
  return (
    <div className="tr-picks" role="radiogroup" aria-label={label}>
      {items.map(it => (
        <label key={it.key} className={`tr-pick${sel === it.key ? ' on' : ''}`}>
          <input type="radio" name={name} value={it.key} checked={sel === it.key} onChange={() => onSel(it.key)} />
          <span className="tr-pick-b">{it.body}</span>
        </label>
      ))}
    </div>
  );
}

/** The trial asks only a few questions; the Starter Pass and every plan ask PLAN_QUESTIONS. Hidden for anyone who already has that. */
function PlanNudge({ co, asked, tools }) {
  const { setPage } = useApp();
  const { pass, isPaid } = usePayment();
  if (isPaid || pass?.bought) return null;
  const more = Math.max(0, PLAN_QUESTIONS - asked);
  return (
    <div className="tr-nudge" data-testid="trial-plan-nudge">
      <div className="dv-col" style={{ gap: 10, minWidth: 0 }}>
        <span className="tr-eyebrow">This was a quick sample</span>
        <b className="tr-box-t">AI was asked {asked} questions. A plan asks {PLAN_QUESTIONS}.</b>
        <p>Your customers ask AI many different questions. With the Starter Pass or a plan, {tools} AI tools answer {PLAN_QUESTIONS} of them about {co}, so you see every question you are missing and who AI picks instead.</p>
        <div className="dv-row-c" style={{ gap: 10, flexWrap: 'wrap' }}>
          {pass?.eligible && <button type="button" className="dv-btn primary" onClick={() => openPaywall({ reason: 'pass' })}>Get the Starter Pass</button>}
          <button type="button" className={`dv-btn${pass?.eligible ? '' : ' primary'}`} onClick={() => { setPage('billing'); window.scrollTo(0, 0); }}>See plans</button>
        </div>
      </div>
      <figure className="tr-qmeter" aria-label={`${asked} of ${PLAN_QUESTIONS} questions checked in this trial, ${more} more with a plan`}>
        <div className="tr-qgrid" aria-hidden="true">
          {Array.from({ length: PLAN_QUESTIONS }, (_, i) => <i key={i} className={i < asked ? 'on' : ''} />)}
        </div>
        <figcaption>
          <span><i className="on" />{asked} in this trial</span>
          <span><i />{more} more with a plan</span>
        </figcaption>
      </figure>
    </div>
  );
}

function CheckStep({ trial, co, onRetry, busy }) {
  const c = trial.check;
  if (!c) {
    const p = trial.progress || {};
    return (
      <NotReady trial={trial} step="check" onRetry={onRetry} busy={busy} after="The AI check has not started yet."
        working={{
          title: 'Asking AI about your business…',
          text: `We are asking ChatGPT, Claude, Gemini and Google AI Overviews ${TRIAL_QUESTIONS} questions your customers ask, and reading every answer. This takes 1–2 minutes.`,
          children: p.total > 0 ? <span className="dv-tiny">{p.done} of {p.total} answers read</span> : null,
        }} />
    );
  }
  const prompts = c.prompts || [];
  const real = prompts.filter(isReal);
  const vis = overallVis(prompts) ?? 0;
  const namedIn = real.filter(p => p.engines.some(named)).length;
  const answers = real.reduce((a, p) => a + p.engines.filter(x => x != null).length, 0);
  const level = vis < 20 ? 'bad' : vis < 50 ? 'mid' : 'good';
  const perEngine = ENGINES.map((e, j) => {
    const asked = real.filter(p => p.engines[j] != null);
    return { e, asked: asked.length, named: asked.filter(p => named(p.engines[j])).length };
  }).filter(x => x.asked);
  // With only a few questions most rivals are named once, so their shares tie; how many questions each came up in reads better.
  const rivals = (c.competitors || []).filter(x => !x.is_you && (x.prompts_cited || x.share_of_voice) > 0)
    .sort((a, b) => (b.prompts_cited || 0) - (a.prompts_cited || 0) || b.share_of_voice - a.share_of_voice).slice(0, 5);
  return (
    <div className="tr-step">
      <div className="tr-score-row">
        <div className={`tr-score ${level}`} aria-label={`AI visibility score ${vis} out of 100`}><b>{vis}</b><span>/100</span></div>
        <div className="dv-col" style={{ gap: 6, flex: '1 1 280px' }}>
          <h3>{namedIn === 0 ? "AI tools aren't recommending you yet" : `AI named you in ${namedIn} of ${real.length} questions`}</h3>
          <p className="dv-sub" style={{ margin: 0 }}>Your AI visibility score, from {num(answers)} real answers by {perEngine.length} AI tools to {real.length} questions your customers ask.</p>
        </div>
      </div>
      <div className="tr-grid2">
        <div className="tr-box">
          <span className="tr-eyebrow">Which AI tools mention you</span>
          {perEngine.map(x => (
            <div className="tr-line" key={x.e}>
              <span>{engineLabel(x.e)}</span>
              <span className={x.named ? 'yes' : 'no'}>{x.named ? `Named you in ${x.named} of ${x.asked}` : 'Not naming you'}</span>
            </div>
          ))}
        </div>
        <div className="tr-box">
          <span className="tr-eyebrow">Who AI recommends instead</span>
          {rivals.length ? rivals.map(r => (
            <div className="tr-line" key={r.name}>
              <span className="nm" title={r.name}>{r.name}</span>
              <span className="bar" aria-hidden="true"><i style={{ width: `${Math.min(1, (r.prompts_cited || 0) / Math.max(1, real.length)) * 100}%` }} /></span>
              <b>{r.prompts_cited || 0} of {real.length}</b>
            </div>
          )) : <span className="dv-sub">AI did not name any other business in these answers.</span>}
          {rivals.length > 0 && <span className="dv-tiny">How many of the {real.length} questions AI named them in</span>}
        </div>
      </div>
      <PlanNudge co={co} asked={real.length || TRIAL_QUESTIONS} tools={perEngine.length || ENGINES.length} />
      <details className="tr-more">
        <summary>The {real.length} questions we asked</summary>
        <ul>{real.map(p => <li key={p.text}>{p.text}</li>)}</ul>
      </details>
    </div>
  );
}

const searchesOf = (q) => (q.keywords || []).reduce((a, k) => a + (k.searches || 0), 0) || q.volume_estimate || 0;

/** After the AI check: the customer picks the question everything else is made for. The best one to start with comes first. */
function QuestionPick({ trial, co, onChoose, choosing, sel, onSel }) {
  const list = trial.choices || [];
  const items = list.map((q, i) => {
    const rivals = q.competitors || [];
    const searches = searchesOf(q);
    return {
      key: q.text,
      body: (
        <>
          <span className="tr-pick-t">“{q.text}”{i === 0 && <span className="tr-chip">Best one to start with</span>}</span>
          <EnginePills engines={q.engines} sm />
          <span className="tr-pick-m">
            {rivals.length ? `AI recommends ${rivals.slice(0, 3).join(', ')}${rivals.length > 3 ? ` and ${rivals.length - 3} more` : ''}` : 'AI did not name another business here'}
            {searches > 0 && ` · about ${num(searches)} Google searches a month`}
          </span>
        </>
      ),
    };
  });
  return (
    <div className="tr-step">
      <p className="dv-sub" style={{ margin: 0 }}>These are the {list.length} questions we asked AI. Pick the one you most want {co} to be recommended for. We will make a content plan, a blog, a poster and a reel for it.</p>
      <PickList name="tr-question" label="Pick a question" items={items} sel={sel} onSel={onSel} />
      <div className="tr-act">
        <button type="button" className="dv-btn primary" disabled={!sel || choosing || isActingAs()} onClick={() => onChoose({ question: sel })} data-testid="trial-pick-question">
          {choosing ? 'Starting…' : 'Make my content plan for this question'}<Icon name="arrow-right" size={15} />
        </button>
        <span className="dv-tiny">You pick one question in the trial. A plan makes content for many more.</span>
      </div>
    </div>
  );
}

function QuestionStep({ trial, co, onChoose, choosing, sel, onSel }) {
  const q = trial.question;
  if (!q) {
    if (trial.steps?.question === 'pick' && trial.choices?.length) return <QuestionPick trial={trial} co={co} onChoose={onChoose} choosing={choosing} sel={sel} onSel={onSel} />;
    return <Waiting text={trial.steps?.check === 'running' ? 'AI is still being asked. Your questions show here in a minute or two.' : 'This step starts once the AI check is done.'} />;
  }
  const kws = q.keywords?.length ? q.keywords : (q.keyword ? [{ keyword: q.keyword, searches: q.volume_estimate }] : []);
  const said = Object.entries(q.answers || {}).find(([, a]) => a.text);
  return (
    <div className="tr-step">
      <p className="dv-sub" style={{ margin: 0 }}>{q.named_you ? 'AI names you here, but other businesses come first:' : `When people ask this, AI recommends other businesses, not ${co}:`}</p>
      <blockquote className="tr-q">“{q.text}”</blockquote>
      <EnginePills engines={q.engines} />
      <div className="tr-grid2">
        <div className="tr-box">
          <span className="tr-eyebrow">AI recommended instead</span>
          {q.competitors?.length ? <div className="ae-tags">{q.competitors.map(n => <span key={n}>{n}</span>)}</div>
            : <span className="dv-sub">No other business was named.</span>}
        </div>
        <div className="tr-box">
          <span className="tr-eyebrow">What people search on Google</span>
          {kws.length ? (
            <table className="tr-kw">
              <thead><tr><th scope="col">Search</th><th scope="col">Searches a month</th></tr></thead>
              <tbody>{kws.map(k => <tr key={k.keyword}><td>{k.keyword}</td><td>{k.searches ? num(k.searches) : '—'}</td></tr>)}</tbody>
            </table>
          ) : <span className="dv-sub">Google had no search numbers for this question.</span>}
        </div>
      </div>
      {said && (
        <details className="tr-more">
          <summary>What {engineLabel(said[0])} said</summary>
          <p>{said[1].text.trim()}…</p>
        </details>
      )}
    </div>
  );
}

function PlanStep({ trial, onRetry, busy, onGo }) {
  const p = trial.plan;
  if (!p) {
    if (!trial.question) return <PickQuestionFirst trial={trial} onGo={onGo} />;
    return <NotReady trial={trial} step="plan" onRetry={onRetry} busy={busy} after="This step starts once you pick your question."
      working={{ title: 'Writing your content plan…', text: 'We plan the page, the blog and the first steps that can get you into this answer. This takes about a minute.' }} />;
  }
  const page = p.pillars?.[0];
  return (
    <div className="tr-step">
      <div className="tr-box hl">
        <span className="tr-eyebrow">How AI should answer, once you follow this plan</span>
        <p>{p.answer}</p>
      </div>
      <div className="tr-grid2">
        {page && (
          <div className="tr-box">
            <span className="tr-eyebrow">A page to add to your website</span>
            <b>{page.title}</b>
            <p className="dv-sub" style={{ margin: 0 }}>{page.detail}</p>
            {page.link && <span className="dv-tiny"><Icon name="globe" size={13} />{hostOf(page.link)}{page.link.replace(/^https?:\/\/[^/]+/, '')}</span>}
          </div>
        )}
        <div className="tr-box">
          <span className="tr-eyebrow">Your first steps</span>
          <ol className="tr-weeks">{(p.plan || []).map(s => <li key={s.week}><b>{s.week.charAt(0) + s.week.slice(1).toLowerCase()}</b><span>{s.task}</span></li>)}</ol>
        </div>
      </div>
      <div className="tr-box">
        <span className="tr-eyebrow">Blog ideas</span>
        <ul className="tr-list">{(p.blog_topics || []).map(t => <li key={t.title}>{t.title}{trial.topic?.title === t.title && <span className="tr-chip">You picked this one</span>}</li>)}</ul>
        {!trial.topic && <span className="dv-tiny">Pick one in the next step and we will write it for you.</span>}
      </div>
    </div>
  );
}

/** After the plan: the customer picks which of its blog topics to have written, as on the real Blog page. */
function TopicPick({ trial, onChoose, choosing, sel, onSel }) {
  const topics = trial.plan?.blog_topics || [];
  const items = topics.map(t => ({
    key: t.title,
    body: <><span className="tr-pick-m tr-pick-type">{cap(t.type)}</span><span className="tr-pick-t">{t.title}</span></>,
  }));
  return (
    <div className="tr-step">
      <p className="dv-sub" style={{ margin: 0 }}>Your content plan suggests {topics.length === 1 ? 'this blog topic' : `these ${topics.length} blog topics`} for “{trial.question?.text}”. Pick one and we will write it for you.</p>
      <PickList name="tr-topic" label="Pick a blog topic" items={items} sel={sel} onSel={onSel} />
      <div className="tr-act">
        <button type="button" className="dv-btn primary" disabled={!sel || choosing || isActingAs()} onClick={() => onChoose({ topic: sel })} data-testid="trial-pick-topic">
          <Icon name="file-text" size={15} />{choosing ? 'Starting…' : 'Write this blog'}
        </button>
        <span className="dv-tiny">About {BLOG_WORDS} words, ready in about a minute.</span>
      </div>
    </div>
  );
}

function BlogStep({ trial, onRetry, busy, onGo, onChoose, choosing, sel, onSel }) {
  const { toast } = useApp();
  const b = trial.blog;
  if (!b) {
    const s = trial.steps?.blog;
    if (s === 'pick' && trial.plan?.blog_topics?.length) return <TopicPick trial={trial} onChoose={onChoose} choosing={choosing} sel={sel} onSel={onSel} />;
    if (!trial.question) return <PickQuestionFirst trial={trial} onGo={onGo} />;
    return <NotReady trial={trial} step="blog" onRetry={onRetry} busy={busy} after="This step starts once your content plan is ready."
      working={{ title: 'Writing your blog…', text: `“${trial.topic?.title || 'Your blog'}”, in your business’s voice. This takes about a minute.` }} />;
  }
  const copy = async () => {
    const text = [b.title, '', b.intro, ...(b.sections || []).flatMap(s => ['', s.h, s.p])].join('\n');
    toast(await copyToClipboard(text) ? { type: 'success', message: 'Blog copied.' } : { type: 'error', message: 'Could not copy. Select the text instead.' });
  };
  return (
    <article className="tr-blog">
      <div className="tr-blog-top">
        <span className="tr-chip" style={{ marginLeft: 0 }}>{cap(b.type)}</span>
        <button type="button" className="dv-btn sm" onClick={copy}><Icon name="copy" size={14} />Copy blog</button>
      </div>
      <h3>{b.title}</h3>
      <p>{b.intro}</p>
      {(b.sections || []).map(s => (
        <section key={s.h}>
          <h4>{s.h}</h4>
          {String(s.p || '').split(/\n\n+/).map((para, i) => <p key={i}>{para}</p>)}
        </section>
      ))}
    </article>
  );
}

function LogoAsk({ onStart, busy }) {
  const { toast } = useApp();
  const { uploadLogo } = useAeo();
  const input = useRef(null);
  const [sending, setSending] = useState(false);
  const pick = async (file) => {
    if (!file) return;
    setSending(true);
    try {
      await uploadLogo(file);
      await onStart(false);
    } catch (e) {
      if (e.code !== 'TokenExpired') toast({ type: 'error', message: e.message || 'Could not upload your logo. Please try another image.' });
    } finally {
      setSending(false);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <div className="tr-working">
      <div className="dv-tile"><Icon name="upload" size={22} /></div>
      <h3>Add your logo to your poster and reel</h3>
      <p className="dv-lead">We could not find a logo on your website. Upload it and we will put it on both.</p>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e => pick(e.target.files?.[0])} />
      <div className="dv-row-c" style={{ gap: 16, flexWrap: 'wrap' }}>
        <button type="button" className="dv-btn primary" disabled={busy || sending} onClick={() => input.current?.click()}><Icon name="upload" size={15} />{sending ? 'Uploading…' : 'Upload my logo'}</button>
        <button type="button" className="dv-link" disabled={busy || sending} onClick={() => onStart(true)}>Continue without a logo</button>
      </div>
      <span className="dv-tiny">PNG, JPG or WebP</span>
    </div>
  );
}

function MediaWait({ trial, step, label, onRetry, busy }) {
  const s = trial.steps?.[step];
  if (s === 'failed') return <div className="tr-media-wait"><Failed trial={trial} step={step} onRetry={onRetry} busy={busy} /></div>;
  const live = s === 'running';
  return (
    <div className="tr-media-wait" role="status">
      {live ? <span className="tr-spin lg" aria-hidden="true" /> : <Icon name="clock" size={22} />}
      <span className="dv-sub">{live ? label : 'This starts by itself once you pick your question.'}</span>
    </div>
  );
}

const kindsText = (kinds) => (kinds.length > 1 ? 'poster and reel' : kinds[0]);

/** Under the poster and reel: connect social accounts and post them there, as on the dashboard. Nothing goes out until the customer says yes. */
function PostToSocial({ trial }) {
  const { state, toast } = useApp();
  const soc = useSocialChannels();
  const acting = isActingAs();
  const { poster, reel } = trial;
  const [posted, setPosted] = useState({});
  const [ask, setAsk] = useState(null);
  const [posting, setPosting] = useState(null);
  const ready = { poster: !!poster, reel: !!reel };
  const host = hostOf(state.request.url);

  // Posts made on an earlier visit show as posted, so the same post is not sent twice.
  useEffect(() => {
    let off = false;
    socialPublishApi.listScheduled().then(d => {
      if (off) return;
      const found = {};
      (d?.items || []).forEach(it => {
        const kind = poster && it.image_url === poster.image_url ? 'poster'
          : reel && (it.image_url === reel.video_url || it.video_url === reel.video_url) ? 'reel' : null;
        if (kind) (it.results || []).forEach(r => { if (r.success) found[`${kind}:${r.platform}`] = true; });
      });
      setPosted(p => ({ ...found, ...p }));
    }).catch(() => {});
    return () => { off = true; };
    // eslint-disable-next-line
  }, [poster?.image_url, reel?.video_url]);

  const connect = (c) => { rememberTrialStep('media'); soc.connect(c); };
  const post = async (kind, c) => {
    const k = `${kind}:${c.platform}`;
    setAsk(null);
    setPosting(k);
    try {
      const res = await socialPublishApi.publish({
        ...(kind === 'reel' ? { video_url: reel.video_url, title: (reel.title || '').slice(0, 100) || undefined } : { image_url: poster.image_url }),
        caption: (poster?.caption || reel?.title || trial.question?.text || '').slice(0, 3000),
        platforms: [c.platform],
        cta_url: host ? `https://${host}` : undefined,
      });
      const r = (res?.results || [])[0] || {};
      if (r.success) {
        setPosted(p => ({ ...p, [k]: true }));
        toast({ type: 'success', message: `Your ${kind} is posted on ${c.name}.` });
      } else if (r.needs_reconnect) {
        toast({ type: 'info', message: `Please reconnect your ${c.name} account, then post again.` });
      } else if (c.platform === 'facebook' || c.platform === 'instagram') {
        toast({ type: 'error', message: r.error || `Could not post to ${c.name}. Please try again.` });
      } else {
        toast({ type: 'info', message: `Posting to ${c.name} is still being set up for your account. Please try again later.` });
      }
    } catch (e) {
      if (e.code !== 'TokenExpired') toast({ type: 'error', message: e.message || 'Could not post. Please try again.' });
    } finally {
      setPosting(null);
    }
  };

  return (
    <section className="tr-share" aria-labelledby="tr-share-h" data-testid="trial-share">
      <div className="dv-col" style={{ gap: 6 }}>
        <h3 id="tr-share-h">Post them to your social media</h3>
        <p className="dv-sub" style={{ margin: 0 }}>{acting
          ? 'The customer can connect their accounts here and post this poster and reel.'
          : 'Connect your accounts and post this poster and reel now, the way you will from your dashboard. Nothing is posted until you say yes.'}</p>
      </div>
      {!soc.loaded ? <div className="dv-loader" role="status" aria-label="Loading your social accounts"><div /></div> : (
        <ul className="tr-share-list">
          {soc.channels.map(c => {
            const kinds = CAN_POST[c.platform] || [];
            const status = c.key === 'connected' ? [c.account, '#067647']
              : c.key === 'reconnect' ? ['Reconnect needed', '#b45309']
                : c.key === 'progress' ? ['Connection in progress', '#4f46e5'] : ['Not connected', '#5f5e78'];
            const asking = ask && ask.platform === c.platform ? ask.kind : null;
            return (
              <li key={c.id} className="tr-share-row" data-testid={`trial-share-${c.id}`}>
                <div className="dv-ico lg" style={{ background: c.bg, color: c.fg }} aria-hidden="true"><Icon name={c.icon} size={18} /></div>
                <div className="dv-col">
                  <b>{c.name}</b>
                  <span className="dv-st b" style={{ color: status[1] }}>{status[0]}</span>
                  <span className="dv-tiny">Takes your {kindsText(kinds)}</span>
                </div>
                <div className="tr-share-act">
                  {c.key === 'connected' ? kinds.map(kind => (posted[`${kind}:${c.platform}`]
                    ? <span key={kind} className="tr-posted"><Icon name="check" size={14} />{cap(kind)} posted</span>
                    : !acting && (
                      <button key={kind} type="button" className="dv-btn sm" disabled={!ready[kind] || !!posting}
                        title={ready[kind] ? undefined : `Your ${kind} is not ready yet`} onClick={() => setAsk({ kind, platform: c.platform })}>
                        <Icon name={kind === 'reel' ? 'video' : 'image'} size={14} />{posting === `${kind}:${c.platform}` ? 'Posting…' : `Post ${kind}`}
                      </button>
                    ))) : !acting && (
                    <button type="button" className={`dv-btn sm${c.key === 'reconnect' ? ' warn' : ' primary'}`} disabled={soc.connecting === c.id} onClick={() => connect(c)}>
                      {soc.connecting === c.id ? 'Opening…' : c.key === 'reconnect' ? 'Reconnect' : c.key === 'progress' ? 'Try again' : 'Connect'}
                    </button>
                  )}
                </div>
                {asking && (
                  <div className="tr-confirm" role="alertdialog" aria-label={`Post your ${asking} on ${c.name}`}>
                    <span>Post your {asking} on {c.name} now? It goes live straight away.</span>
                    <div className="dv-row-c" style={{ gap: 8 }}>
                      <button type="button" className="dv-btn sm primary" onClick={() => post(asking, c)} data-testid="trial-share-yes">Yes, post it</button>
                      <button type="button" className="dv-btn sm" onClick={() => setAsk(null)}>Cancel</button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function MediaStep({ trial, onStart, busy }) {
  const st = trial.steps || {};
  if (st.poster === 'needs_logo' || st.reel === 'needs_logo') return <LogoAsk onStart={onStart} busy={busy} />;
  const { poster, reel } = trial;
  const retry = () => onStart(false);
  return (
    <div className="tr-step">
      <div className="tr-media">
        <figure className="tr-poster">
          <span className="tr-eyebrow"><Icon name="image" size={14} />Poster</span>
          {poster ? <img src={poster.image_view_url} alt={`Poster: ${poster.heading}`} /> : <MediaWait trial={trial} step="poster" label="Making your poster… about 30 seconds." onRetry={retry} busy={busy} />}
          {poster?.caption && <figcaption>{poster.caption}</figcaption>}
        </figure>
        <figure className="tr-reel">
          <span className="tr-eyebrow"><Icon name="video" size={14} />Reel</span>
          {reel ? <video src={reel.video_view_url} poster={reel.thumb_view_url} controls playsInline preload="metadata" aria-label={`Reel: ${reel.title}`} />
            : <MediaWait trial={trial} step="reel" label="Making your reel with a voiceover… this takes 2–3 minutes." onRetry={retry} busy={busy} />}
          {reel?.title && <figcaption>{reel.title}</figcaption>}
        </figure>
      </div>
      {(poster || reel) && <PostToSocial trial={trial} />}
    </div>
  );
}

function NextStep({ trial, co, ran, onRun, locked }) {
  const { setPage } = useApp();
  const { pass } = usePayment();
  const price = usePassPrice();
  const q = trial.question;
  const tools = trial.check?.checked_engines?.length || ENGINES.length;
  const did = [
    ['eye', `Asked ${tools} AI tools ${TRIAL_QUESTIONS} questions your customers ask`, !!trial.check],
    ['target', q?.competitors?.length ? `You picked a question where AI recommends ${q.competitors.slice(0, 2).join(' and ')}${q.named_you ? ' before you' : ', not you'}` : 'You picked a question to win', !!q],
    ['lightbulb', 'Planned the content to get you into that answer', !!trial.plan],
    ['file-text', 'Wrote the blog you picked, ready to publish', !!trial.blog],
    ['image', `Made a poster${trial.poster?.with_logo ? ' with your logo' : ''}`, !!trial.poster],
    ['video', `Made a reel${trial.reel?.with_logo ? ' with your logo' : ''}`, !!trial.reel],
  ].filter(d => d[2]);
  const home = () => { setPage('home'); window.scrollTo(0, 0); };
  return (
    <div className="tr-step">
      {did.length > 0 && (
        <>
          <h3>What we did for {co}</h3>
          <ul className="tr-did">{did.map(([ic, t]) => <li key={t}><span className="dv-ico"><Icon name={ic} size={16} /></span>{t}</li>)}</ul>
        </>
      )}
      <div className="tr-grid2">
        {!ran ? (
          <div className="tr-box hl">
            <span className="tr-eyebrow">Free</span>
            <b className="tr-box-t">Run your full analysis</b>
            <p>This trial was a quick sample on {TRIAL_QUESTIONS} questions. Your full analysis checks more of the questions your customers ask, measures your website strength and opens your whole dashboard.</p>
            <button type="button" className="dv-btn primary xl" disabled={locked} onClick={onRun} data-testid="trial-run-full"><Icon name="play" size={16} />Run my full analysis</button>
          </div>
        ) : (
          <div className="tr-box hl">
            <b className="tr-box-t">Your dashboard</b>
            <p>Your full analysis, competitors and everything else are on your dashboard.</p>
            <button type="button" className="dv-btn primary xl" onClick={home}>Go to my dashboard</button>
          </div>
        )}
        <div className="tr-box">
          <span className="tr-eyebrow">Want more?</span>
          <b className="tr-box-t">Content, blogs, posters and reels every week</b>
          <p>{pass?.eligible
            ? `The Starter Pass${price ? ` (${price.label}, one-time)` : ''} gives you the full audit on ${PLAN_QUESTIONS} questions, content plans for 5 of them, 1 website page, 1 blog and a week of posters and reels. Or choose a plan for all of it every month.`
            : 'Choose a plan to get content plans, blogs, posters and reels every month, and post them straight to your social media.'}</p>
          <div className="dv-row-c" style={{ gap: 10, flexWrap: 'wrap' }}>
            {pass?.eligible && <button type="button" className="dv-btn primary" onClick={() => openPaywall({ reason: 'pass' })}>Get the Starter Pass</button>}
            <button type="button" className="dv-btn" onClick={() => { setPage('billing'); window.scrollTo(0, 0); }}>See plans</button>
          </div>
        </div>
      </div>
      <span className="dv-tiny"><Icon name="info" size={14} />Your trial results stay saved. You can open them any time from your dashboard.</span>
    </div>
  );
}

function Intro({ co, trial, onStart, busy }) {
  const { setPage, state } = useApp();
  const domain = hostOf(state.request.url);
  if (trial.status === 'none' && !trial.eligible) {
    return (
      <div className="dv-card dv-state">
        <div className="dv-col" style={{ gap: 14, maxWidth: 560 }}>
          <h2>The free trial is for new accounts</h2>
          <p className="dv-lead">Your dashboard already has your analysis, which shows much more than the trial.</p>
          <button type="button" className="dv-btn primary xl" style={{ alignSelf: 'flex-start' }} onClick={() => setPage('home')}>Go to my dashboard</button>
        </div>
      </div>
    );
  }
  return (
    <div className="dv-card dv-state">
      <div className="dv-col" style={{ flex: 1, gap: 16, maxWidth: 540 }}>
        <div className="dv-tile"><Icon name="sparkles" size={24} /></div>
        <h2>See what AEO-APP does for {co}</h2>
        <p className="dv-lead">A free, guided trial on {domain || 'your website'}. We ask real AI tools about businesses like yours. You pick a question, and we make a content plan, a blog, a poster and a reel for it. You can post them to your social media if you want to.</p>
        <div className="dv-row-c" style={{ paddingTop: 8, gap: 16, flexWrap: 'wrap' }}>
          <button type="button" className="dv-btn primary xl" disabled={busy} onClick={() => onStart(false)}><Icon name="play" size={16} />{busy ? 'Starting…' : 'Start my free trial'}</button>
          <span className="dv-tiny"><Icon name="clock" size={14} /> About 5 minutes</span>
        </div>
      </div>
      <div className="dv-col" style={{ flex: 1, gap: 12 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: '#6b6a85' }}>What we will do</span>
        {STEPS.slice(0, 5).map((s, i) => <div key={s.id} className="dv-get"><div className="dv-ico"><Icon name={s.icon} size={17} /></div><span>{i + 1}. {s.label}</span></div>)}
      </div>
    </div>
  );
}

export function TrialPage() {
  const { state, setPage, toast } = useApp();
  const { trial, loadTrial, startTrial, chooseTrial, runAnalysis, quota, hasRun, analysis, lastRun, refreshBrand } = useAeo();
  const [cur, setCur] = useState(0);
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [qSel, setQSel] = useState('');
  const [tSel, setTSel] = useState('');
  const co = state.request.company_name || 'your business';
  const ran = !!analysis || !!lastRun || hasRun === true;
  const locked = !!quota && quota.can_run === false;
  const status = trial?.status;
  const running = status === 'running';

  useEffect(() => { loadTrial(); }, [loadTrial]);
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(loadTrial, POLL_MS);
    return () => clearInterval(t);
  }, [running, loadTrial]);

  const start = async (withoutLogo) => {
    setBusy(true);
    try {
      await startTrial(withoutLogo);
    } catch (e) {
      if (e.code !== 'TokenExpired') toast({ type: 'error', message: e.message || 'Could not start the trial. Please try again.' });
    } finally {
      setBusy(false);
    }
  };

  // A trial stopped half way (e.g. the server restarted) carries on by itself, once per visit.
  const resumed = useRef(false);
  useEffect(() => {
    if (status !== 'stalled' || resumed.current || isActingAs()) return;
    resumed.current = true;
    start(false);
    // eslint-disable-next-line
  }, [status]);

  // The trial may have saved the logo it found on the website: show it on the dashboard too.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (running) { wasRunning.current = true; return; }
    if (wasRunning.current && status === 'idle') {
      wasRunning.current = false;
      refreshBrand().catch(() => {});
    }
    // eslint-disable-next-line
  }, [running, status]);

  // Back from connecting a social account: the step it was connected from. Otherwise a trial that waits for a pick opens where the pick is made.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !trial?.steps) return;
    opened.current = true;
    const back = takeTrialStep();
    const i = STEPS.findIndex(s => s.id === (back || { question: 'question', topic: 'blog', logo: 'media' }[trial.waiting_for]));
    if (i > 0) setCur(i);
  }, [trial]);

  const go = (i) => { setCur(i); window.scrollTo(0, 0); };
  const choose = async (pick, then) => {
    setChoosing(true);
    try {
      await chooseTrial(pick);
      if (then != null) go(then);
      else if (pick.question) go(STEPS.findIndex(s => s.id === 'plan'));
    } catch (e) {
      if (e.code !== 'TokenExpired') toast({ type: 'error', message: e.message || 'Could not save your pick. Please try again.' });
      loadTrial();
    } finally {
      setChoosing(false);
    }
  };
  const home = () => { setPage('home'); window.scrollTo(0, 0); };
  const runFull = () => { home(); runAnalysis(); };

  if (!trial) {
    return <div className="tr-page"><div className="dv-card tr-loading" role="status" aria-busy="true" aria-label="Loading your trial"><div className="dv-loader"><div /></div></div></div>;
  }
  if (status === 'none' || status === 'unknown') {
    return <div className="tr-page"><Intro co={co} trial={trial} onStart={start} busy={busy} /></div>;
  }

  const step = STEPS[cur];
  const retry = () => start(false);
  // From the step that waits for a pick onwards, the pick is the main button, not "Next".
  const pickAt = STEPS.findIndex(s => s.id === { question: 'question', topic: 'blog' }[trial.waiting_for]);
  const nextMain = pickAt < 0 || cur < pickAt;
  // Nothing picked yet means the first one: it is selected from the start, and the question list puts the best one first.
  const qPick = qSel || trial.choices?.[0]?.text || '';
  const tPick = tSel || trial.plan?.blog_topics?.[0]?.title || '';
  // "Next" on a step that waits for a pick makes that pick, so the customer is never left waiting for something they skipped.
  const next = () => {
    if (!isActingAs() && step.id === 'question' && trial.steps?.question === 'pick' && qPick) return choose({ question: qPick });
    if (!isActingAs() && step.id === 'blog' && trial.steps?.blog === 'pick' && tPick) return choose({ topic: tPick }, cur + 1);
    return go(cur + 1);
  };
  const body = {
    check: <CheckStep trial={trial} co={co} onRetry={retry} busy={busy} />,
    question: <QuestionStep trial={trial} co={co} onChoose={choose} choosing={choosing} sel={qPick} onSel={setQSel} />,
    plan: <PlanStep trial={trial} onRetry={retry} busy={busy} onGo={go} />,
    blog: <BlogStep trial={trial} onRetry={retry} busy={busy} onGo={go} onChoose={choose} choosing={choosing} sel={tPick} onSel={setTSel} />,
    media: <MediaStep trial={trial} onStart={start} busy={busy} />,
    next: <NextStep trial={trial} co={co} ran={ran} onRun={runFull} locked={locked} />,
  }[step.id];

  return (
    <div className="tr-page" data-testid="trial-page">
      <div className="tr-top">
        {!ran ? (
          <div className="tr-full">
            <Icon name="info" size={16} />
            <span>This is a quick sample on {TRIAL_QUESTIONS} questions. Your full analysis is free too: it checks more questions, measures your website strength and opens your whole dashboard.</span>
            <button type="button" className="dv-link" disabled={locked} onClick={runFull}>Run my full analysis</button>
          </div>
        ) : <span />}
        <button type="button" className="dv-btn sm tr-exit" onClick={home}>{ran ? 'Back to dashboard' : 'Exit trial'}</button>
      </div>

      <nav className="tr-steps" aria-label="Trial steps">
        {STEPS.map((s, i) => {
          const st = stepStatus(trial, s.id);
          return (
            <button key={s.id} type="button" className={`tr-stepbtn ${st}${i === cur ? ' on' : ''}`} aria-current={i === cur ? 'step' : undefined} onClick={() => go(i)}>
              <span className="n" aria-hidden="true">{st === 'done' ? <Icon name="check" size={14} /> : st === 'running' ? <span className="tr-spin" /> : i + 1}</span>
              <span className="l">{s.label}</span>
            </button>
          );
        })}
      </nav>

      <section className="dv-card tr-body" aria-labelledby="tr-step-h">
        <div className="tr-body-head">
          <span className="tr-eyebrow">Step {cur + 1} of {STEPS.length}</span>
          <h2 id="tr-step-h">{TITLES[step.id](co, trial)}</h2>
        </div>
        {body}
      </section>

      <div className="tr-nav">
        <button type="button" className="dv-btn" disabled={cur === 0} onClick={() => go(cur - 1)}><Icon name="arrow-left" size={15} />Back</button>
        {cur < STEPS.length - 1 && <button type="button" className={`dv-btn${nextMain ? ' primary' : ''}`} disabled={choosing} onClick={next} data-testid="trial-next">Next: {STEPS[cur + 1].label}<Icon name="arrow-right" size={15} /></button>}
      </div>
    </div>
  );
}

/** On the dashboard: the way back to the trial results once the full analysis exists. */
export function TrialStrip() {
  const { setPage } = useApp();
  const { trial } = useAeo();
  if (!trial || ['none', 'unknown'].includes(trial.status)) return null;
  const busy = trial.status === 'running';
  const waiting = {
    question: 'Pick a question to get your content plan, blog, poster and reel.',
    topic: 'Pick a blog topic and we will write it for you.',
    logo: 'Add your logo, or carry on without one, to get your poster and reel.',
  }[trial.waiting_for];
  return (
    <div className="dv-card tr-strip dv-nopr" data-testid="trial-strip">
      <span className="dv-ico lg"><Icon name="sparkles" size={18} /></span>
      <div className="dv-col">
        <b>Your free trial results</b>
        <span className="dv-sub">{busy ? 'We are still making a few things from your trial.' : waiting || 'The AI check, content plan, blog, poster and reel from your trial are saved.'}</span>
      </div>
      <button type="button" className="dv-btn sm" onClick={() => { setPage('trial'); window.scrollTo(0, 0); }}>{busy || waiting ? 'Continue my trial' : 'See trial results'}</button>
    </div>
  );
}
