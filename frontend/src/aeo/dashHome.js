/* The dashboard home sections from the approved design: the score overview, "Your next steps" and
   "What your customers ask AI". Every number comes from data the dashboard already had; the only
   addition is GET /aeo/content-status (read-only) for the next-steps progress. */
import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { usePayment } from '../context/PaymentContext';
import { withTokenExpiry } from '../api/authApi';
import { aeoApi } from '../api/aeoApi';
import { openPaywall } from '../utils/paywall';
import { usePassPrice } from '../components/payment/StarterPass';
import { useAeo, usePromptRows } from './AeoContext';
import { useCompetitorRows } from './parts';
import { Icon } from './Icon';
import { RealAnswersButton } from './RealAnswers';
import { RankMeBar, useFirstPick } from './RankMeBar';
import { checkedLine, deltaLine } from './dashParts';
import { checkedAnswers, citedCount, engineNames, fmtDate, isReal, num, overallVis, promptVis, searchesTitle, sovRank } from './utils';

const ENG_COLOR = ['#10a37f', '#1f8a9e', '#4f7cf7', '#ea4335'];
const MUTE = '#5f5e78';
const TONE = {
  bad:  { label: 'Needs attention', bg: '#fef3f2', fg: '#b42318', bd: '#fecdca', track: '#fde3e1', fill: '#d92d20' },
  mid:  { label: 'Getting there',   bg: '#fffaeb', fg: '#b54708', bd: '#fedf89', track: '#fef0c7', fill: '#dc6803' },
  good: { label: 'Doing well',      bg: '#ecfdf3', fg: '#067647', bd: '#abefc6', track: '#d1fadf', fill: '#079455' },
  none: { label: 'Not checked yet', bg: '#f2f2f7', fg: MUTE,      bd: '#e4e4ee', track: '#f0f0f6', fill: '#c4c5d4' },
};
const ord = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const listText = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const goTo = (setPage, id) => () => { setPage(id); window.scrollTo(0, 0); };

/* ── Score overview: score + verdict, who AI recommends, three numbers ─────── */
export function OverviewCard() {
  const { state, setPage } = useApp();
  const { analysis, prev, saved, setSelectedPrompts } = useAeo();
  const { rows: compRows } = useCompetitorRows();
  const prompts = analysis?.prompts || [];
  const real = prompts.filter(isReal);
  const realRun = !!checkedLine(analysis);

  // The first analysis with real answers isn't compared with an older estimated one: they measured different things.
  const firstReal = realRun && !!prev && !checkedLine(prev);
  const before = firstReal ? null : prev;
  const since = (cur, was, unit) => (firstReal
    ? { text: 'First check with real answers', color: MUTE }
    : deltaLine(cur, was, unit) || { text: 'First check', color: MUTE });

  const vis = overallVis(prompts);
  const level = vis == null ? 'none' : vis < 20 ? 'bad' : vis < 50 ? 'mid' : 'good';
  const tone = TONE[level];
  const named = real.filter(p => p.engines.some(x => x != null && x !== 0)).length;
  const answers = checkedAnswers(prompts);
  const tools = (analysis?.checked_engines?.length ? analysis.checked_engines : engineNames(analysis))
    .map(t => (t === 'AI Overviews' ? 'Google AI Overviews' : t));

  const live = compRows.filter(c => !c.pending);
  const sorted = [...live].sort((a, b) => b.share_of_voice - a.share_of_voice);
  const leader = sorted.find(c => !c.is_you);
  let top = sorted.slice(0, 6);
  const me = sorted.find(c => c.is_you);
  if (me && !top.includes(me)) top = [...top.slice(0, 5), me];
  const cmax = Math.max(1, ...top.map(c => c.share_of_voice));
  const rk = sovRank(analysis);

  const verdictTitle = vis == null ? 'Your score appears after your next analysis'
    : named === 0 ? "AI tools aren't recommending you yet"
    : vis < 20 ? 'AI tools rarely recommend you yet'
    : vis < 50 ? 'AI tools are starting to recommend you'
    : 'AI tools often recommend you';
  const verdictText = vis == null ? 'We check the questions your customers ask AI and show you who gets recommended.'
    : named === 0
      ? `We asked ${listText(tools)} ${plural(real.length, 'question')} your customers ask. In all ${answers} answers, they suggested other businesses.`
      : `AI named you in ${named} of ${plural(real.length, 'question')} we checked.${leader ? ` ${leader.name} is named most often.` : ''}`;
  const checkedOn = analysis?.checked_at ? fmtDate(new Date(analysis.checked_at), { day: 'numeric', month: 'short', year: 'numeric' }) : '';

  // The three numbers under the score.
  const cited = citedCount(prompts), pcited = before ? citedCount(before.prompts) : null;
  const citeLevel = cited === 0 ? 'bad' : cited / Math.max(answers, 1) < 0.25 ? 'mid' : 'good';
  const da = state.results.domainAuthority || state.results.fullReport?.domain_authority_strategy;
  const site = analysis?.website;            // real backlink data (DataForSEO) measured in the latest analysis
  const daNow = site ? site.score : da?.current_da != null ? Number(da.current_da) : null;
  // Real backlink scores run lower than the old estimates, so their bands are lower.
  const cuts = site ? [20, 40] : [40, 60];
  const daLevel = daNow == null ? 'none' : daNow < cuts[1] ? 'mid' : 'good';
  const daChip = daNow == null ? 'Not checked' : daNow < cuts[0] ? 'Needs work' : daNow < cuts[1] ? 'Fair' : 'Strong';
  const missed = real
    .filter(p => p.engines.some(x => x === 0) && p.engines.every(x => x == null || x === 0))
    .sort((a, b) => (b.volume_estimate || 0) - (a.volume_estimate || 0))[0];
  const createFor = (p) => { setSelectedPrompts([p.text, ...saved.selected_prompts.filter(t => t !== p.text)]); setPage('aeoStrategy'); window.scrollTo(0, 0); };

  const kpis = [
    {
      key: 'links', label: 'AI answers that link to your website', value: cited, unit: `of ${answers}`,
      chip: cited === 0 ? 'None yet' : citeLevel === 'mid' ? 'A few' : 'Often', level: citeLevel,
      pct: answers ? (cited / answers) * 100 : 0, text: 'A link sends people straight to your website.',
      foot: since(cited, pcited), link: ['See all questions', goTo(setPage, 'aeoPrompts')],
    },
    daNow == null ? {
      key: 'trust', label: 'Website trust score', value: '—', unit: '', chip: 'Not checked', level: 'none',
      text: 'How much Google and AI trust your website.', button: ['Check now', goTo(setPage, 'da')],
    } : {
      key: 'trust', label: 'Website trust score', value: daNow, unit: '/100', chip: daChip, level: daLevel, pct: daNow,
      text: site
        ? `${plural(site.linking_sites || 0, 'website')} link to yours. Google and AI trust sites that other good sites link to.`
        : 'How much Google and AI trust your website.',
      link: ['Domain Authority', goTo(setPage, 'da')],
    },
    missed ? {
      key: 'missed', label: 'Your biggest missed search', value: missed.volume_estimate ? num(missed.volume_estimate) : '—',
      unit: 'searches a month', chip: 'Not mentioned', level: 'bad', noMeter: true,
      text: `“${missed.text}” AI suggests ${leader ? leader.name : 'other businesses'} instead.`,
      link: ['Create content for it', () => createFor(missed)],
    } : {
      key: 'missed', label: 'Your biggest missed search', value: '0', unit: 'missed questions', chip: 'None', level: 'good', noMeter: true,
      text: 'AI mentions you for every question we checked.',
    },
  ];

  return (
    <section className="dv-card dv-ov" aria-labelledby="dv-ov-h" data-print-card data-testid="overview">
      <div className="dv-ov-top">
        <div className="dv-ov-score">
          <div className="dv-row-b" style={{ flexWrap: 'wrap' }}>
            <span className="dv-tone" style={{ background: tone.bg, color: tone.fg, borderColor: tone.bd }}>
              <Icon name={level === 'good' ? 'check' : 'info'} size={15} />{tone.label}
            </span>
            <span className="dv-tiny">{realRun ? <><Icon name="check" size={14} />Real answers{checkedOn ? `, checked ${checkedOn}` : ''}</> : 'Estimated'}</span>
          </div>
          <div className="dv-col" style={{ gap: 6 }}>
            <h2 id="dv-ov-h" className="dv-ov-lbl">AI visibility score</h2>
            <div className="dv-ov-num">
              <span><b>{vis ?? '—'}</b><small>/100</small></span>
              <span className="dv-ov-delta" style={{ color: since(vis, overallVis(before?.prompts)).color }}>{since(vis, overallVis(before?.prompts)).text}</span>
            </div>
          </div>
          <div className="dv-col" style={{ gap: 8 }}>
            <div className="dv-band" aria-hidden="true">
              <div><span /><span /><span /></div>
              {vis != null && <i style={{ left: Math.min(Math.max(vis, 0), 100) + '%' }} />}
            </div>
            <div className="dv-band-l" aria-hidden="true"><span>Low</span><span>Fair · 20+</span><span>Good · 50+</span></div>
          </div>
          <div className="dv-col" style={{ gap: 6 }}>
            <p className="dv-ov-vt">{verdictTitle}</p>
            <p className="dv-ov-vx">{verdictText}</p>
          </div>
        </div>

        <div className="dv-ov-comp">
          <div>
            <h2 className="dv-h2">Who AI recommends instead of you</h2>
            <p className="dv-sub" style={{ margin: '4px 0 0', fontSize: 13 }}>Share of all the businesses AI named{state.request.market ? ` in ${state.request.market}` : ''}</p>
          </div>
          {top.length ? (
            <ol className="dv-ov-list" aria-label="Businesses AI named, most often first">
              {top.map(c => {
                const zero = c.is_you && !c.share_of_voice;
                return (
                  <li key={c.name}>
                    <div className="dv-row-b">
                      <span className={`n ${c.is_you ? 'me' : ''}`}>{c.name}{c.is_you && <span className="you">You</span>}</span>
                      <b className={zero ? 'zero' : ''}>{zero ? 'Not named yet' : `${c.share_of_voice}%`}</b>
                    </div>
                    <span className="dv-ov-bar" aria-hidden="true"><span style={{ width: Math.max((c.share_of_voice / cmax) * 100, c.share_of_voice ? 2 : 0) + '%', background: c.is_you ? '#4f46e5' : '#c4c5d4' }} /></span>
                  </li>
                );
              })}
            </ol>
          ) : <span className="dv-sub">Competitors appear after your next analysis.</span>}
          <div className="dv-ov-foot">
            {rk ? <span>You rank <b>{ord(rk.rank)} of {rk.of}</b></span> : <span />}
            <button type="button" className="dv-link dv-nopr" onClick={goTo(setPage, 'aeoCompetitors')}>See all competitors →</button>
          </div>
        </div>
      </div>

      <div className="dv-ov-kpis">
        {kpis.map(k => {
          const t = TONE[k.level];
          return (
            <div key={k.key} className="dv-ov-kpi" data-testid="kpi">
              <div className="dv-row-t"><h3>{k.label}</h3><span className="dv-chip-s" style={{ background: t.bg, color: t.fg }}>{k.chip}</span></div>
              <div className="dv-ov-kv"><b>{k.value}</b>{k.unit && <span>{k.unit}</span>}</div>
              {!k.noMeter && <span className="dv-ov-meter" aria-hidden="true" style={{ background: t.track }}><span style={{ width: Math.max(0, Math.min(100, k.pct || 0)) + '%', background: t.fill }} /></span>}
              <p>{k.text}</p>
              <div className="dv-ov-kf">
                {k.foot && <span style={{ color: k.foot.color }}>{k.foot.text}</span>}
                {k.link && <button type="button" className="dv-link sm dv-nopr" onClick={k.link[1]}>{k.link[0]} →</button>}
                {k.button && <button type="button" className="dv-btn sm dv-nopr" onClick={k.button[1]}>{k.button[0]}</button>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* ── Your next steps ──────────────────────────────────────────────────────── */
/** What has been generated so far (content plans, blogs…). null while loading, false if it could not be loaded. */
function useContentStatus() {
  const { goScreen, logout } = useAuth();
  const [status, setStatus] = useState(null);
  useEffect(() => {
    let off = false;
    withTokenExpiry(aeoApi.contentStatus(), { goScreen, logout })
      .then(d => { if (!off) setStatus(d || false); })
      .catch(() => { if (!off) setStatus(false); });
    return () => { off = true; };
    // eslint-disable-next-line
  }, []);
  return status;
}

export function NextStepsCard({ soc, onManage, onChoose }) {
  const { setPage } = useApp();
  const { isPaid, passActive, pass } = usePayment();
  const { saved, savedLoaded, team } = useAeo();
  const status = useContentStatus();
  const st = status || {};

  const chosen = saved.selected_prompts.length;
  const channels = soc?.channels || [];
  const connected = channels.filter(c => c.key === 'connected').length;
  // If the status could not be loaded, fall back to what is already saved on the account.
  const plans = status === false ? new Set(team.strategy || []).size : (st.content_plans || []).length;
  const previews = (st.content_plan_previews || []).length;
  const drafted = Object.values(saved.blog_state || {}).filter(b => b && (b.drafted || b.approved)).length;
  const blogs = Math.max(st.blogs || 0, drafted, (team.blogs || []).length);
  const seoN = (st.seo_keywords || []).length;
  const ready = savedLoaded && !!soc?.loaded && status !== null;
  const lockTag = isPaid || passActive ? '' : pass?.eligible ? 'Starter Pass' : 'Paid plans';

  const steps = [
    {
      id: 'questions', title: 'Pick the questions you want to win', done: chosen > 0,
      doneText: `${plural(chosen, 'question')} chosen`, text: 'Tick them in the list below, then press Rank Me High.',
      action: chosen > 0 ? 'Open content plan' : 'Choose questions', onClick: chosen > 0 ? goTo(setPage, 'aeoStrategy') : onChoose,
    },
    {
      id: 'social', title: 'Connect your social media', done: connected > 0,
      doneText: `${connected} of ${channels.length || 5} accounts connected`, text: 'So we can publish your weekly posters and reels for you.',
      action: connected > 0 ? 'Manage accounts' : 'Connect accounts', onClick: onManage,
    },
    {
      id: 'content', title: 'Generate your content', done: plans > 0,
      doneText: `Content plan ready for ${plural(plans, 'question')}`,
      text: previews ? `You have a free preview for ${plural(previews, 'question')}. Unlock the full plan to use it.` : 'A content plan, website pages and posts for the questions you chose.',
      action: plans > 0 ? 'Open content plan' : 'Generate content', onClick: goTo(setPage, 'aeoStrategy'),
    },
    {
      id: 'blogs', title: 'Write your blogs', done: blogs > 0, tag: lockTag,
      doneText: `${plural(blogs, 'blog')} written`, text: 'Articles that answer your customers’ questions, ready for you to approve.',
      action: blogs > 0 ? 'Open blogs' : 'Write blogs', onClick: goTo(setPage, 'aeoBlogs'),
    },
  ];
  const doneCount = ready ? steps.filter(s => s.done).length : 0;
  const nextIdx = ready ? steps.findIndex(s => !s.done) : -1;
  const more = [
    { id: 'aeoSeo', icon: 'search', title: 'Google SEO strategy', text: seoN ? `Made for ${plural(seoN, 'keyword')}` : 'A 4-week plan to rank on Google for one keyword.' },
    { id: 'insights', icon: 'activity', title: 'Website insights', text: 'Real measurements of your website, from Google.' },
    { id: 'report', icon: 'chart-column', title: 'Full report', text: 'All your results on one page, ready to share.' },
  ];

  return (
    <section className="dv-card dv-next" aria-labelledby="dv-next-h" data-print-card data-testid="next-steps">
      <div className="dv-next-hd">
        <div className="dv-col" style={{ gap: 4 }}>
          <h2 id="dv-next-h" className="dv-h2 lg">Your next steps</h2>
          <p className="dv-sub" style={{ margin: 0 }}>Do these in order. Each one helps AI tools find and recommend you.</p>
        </div>
        <div className="dv-next-prog">
          <span>{ready ? `${doneCount} of ${steps.length} done` : 'Checking…'}</span>
          <span className="dv-next-bar" aria-hidden="true"><span style={{ width: (doneCount / steps.length) * 100 + '%' }} /></span>
        </div>
      </div>
      <ol className="dv-next-list">
        {steps.map((s, i) => {
          const done = ready && s.done;
          const next = i === nextIdx;
          return (
            <li key={s.id} className={`dv-step${next ? ' next' : ''}${done ? ' done' : ''}`} data-testid={`step-${s.id}`}>
              <div className="dv-row-b">
                {done
                  ? <span className="dv-step-n ok" aria-hidden="true"><Icon name="check" size={15} /></span>
                  : <span className="dv-step-n" aria-hidden="true">{i + 1}</span>}
                <span className={`dv-step-badge${done ? ' ok' : next ? ' nx' : ''}`}>{done ? 'Done' : next ? 'Next step' : s.tag || ''}</span>
              </div>
              <div className="dv-col" style={{ gap: 5 }}>
                <h3>{s.title}</h3>
                <p className={done ? 'ok' : ''}>{done ? s.doneText : s.text}</p>
              </div>
              <button type="button" className={`dv-step-btn dv-nopr${next ? ' primary' : ''}`} onClick={s.onClick}>{s.action}</button>
            </li>
          );
        })}
      </ol>
      <div className="dv-grow-row dv-nopr">
        <span className="dv-grow-lbl">More ways to grow</span>
        <div className="dv-grow-grid">
          {more.map(m => (
            <button key={m.id} type="button" className="dv-grow-tile" onClick={goTo(setPage, m.id)}>
              <span className="dv-ico" aria-hidden="true"><Icon name={m.icon} size={17} /></span>
              <span className="dv-col" style={{ gap: 2, flex: 1, minWidth: 0 }}><b>{m.title}</b><span>{m.text}</span></span>
              <span aria-hidden="true" className="dv-grow-go">→</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ── What your customers ask AI ───────────────────────────────────────────── */
const INTENT_LABEL = {
  Commercial: ['Comparing options', '#eef0ff', '#3730a3', 'Comparing options before choosing a business'],
  Transactional: ['Ready to buy', '#ecfdf3', '#067647', 'Ready to buy or book'],
  Informational: ['Researching', '#eff8ff', '#175cd3', 'Looking for information'],
};

function EngineCell({ x, name }) {
  if (x == null) return <span className="dv-qe pend" title={`${name}: not checked yet`}>…</span>;
  if (x > 0) return <span className="dv-qe cited" title={`${name} recommends you at number ${x}, with a link`}>#{x}</span>;
  if (x < 0) return <span className="dv-qe ment" title={`${name} names you but does not link to your website`}>Named</span>;
  return <span className="dv-qe abs" title={`${name} does not mention you`}>–</span>;
}

export function QuestionsCard({ sectionRef }) {
  const { analysis, saved, addPrompt, removePrompt, togglePrompt, clearSelection, setSelectedPrompts } = useAeo();
  const { rows, pendingCount } = usePromptRows();
  const { setPage, requirePayment } = useApp();
  const { pass } = usePayment();
  const passPrice = usePassPrice();
  const ownRef = useRef(null);
  const ref = sectionRef || ownRef;
  const [draft, setDraft] = useState('');
  const sel = saved.selected_prompts;
  const count = sel.length;
  const attn = useFirstPick(count);
  if (!analysis && !pendingCount) return null;

  const open = rows.filter(r => !r.locked);
  const locked = rows.filter(r => r.locked);
  const yours = open.filter(r => r.pending);
  const checked = open.filter(r => !r.pending);
  // The dashboard shows the top 5; the full list lives on the Prompts page.
  const LIMIT = 5;
  const top = checked.slice(0, LIMIT);
  // Every chosen question gets a row, so the count always matches what is ticked on screen:
  // chosen ones outside the top 5 are pinned first, and ones that are not in the current list
  // (chosen before a newer analysis, or now locked) are shown too so they can be unticked.
  const pinned = checked.slice(LIMIT).filter(r => sel.includes(r.text));
  const openTexts = new Set(open.map(r => r.text));
  const earlier = sel.filter(t => !openTexts.has(t)).map(t => ({ text: t, earlier: true, engines: [null, null, null, null] }));
  const shown = [...earlier, ...yours, ...pinned, ...top];
  const moreCount = checked.length - top.length;
  const allOn = shown.length > 0 && shown.every(r => sel.includes(r.text));
  const realRun = !!checkedLine(analysis);
  const names = engineNames(analysis);
  const add = () => { if (draft.trim()) { addPrompt(draft); setDraft(''); } };
  const rank = () => { if (count) { setPage('aeoStrategy'); window.scrollTo(0, 0); } };
  const unlock = () => (pass?.eligible ? openPaywall({ reason: 'pass' }) : requirePayment('aeoPrompts'));

  return (
    <section ref={ref} id="questions" className="dv-card dv-q" aria-labelledby="dv-q-h" data-print-card data-testid="prompts-card">
      <div className="dv-q-hd">
        <div className="dv-col" style={{ gap: 4, flex: '1 1 360px' }}>
          <h2 id="dv-q-h" className="dv-h2 lg">What your customers ask AI</h2>
          <p className="dv-sub" style={{ margin: 0, maxWidth: '62ch' }}>We asked each AI tool these questions for real. Tick the ones you want to win, then press Rank Me High and we'll write the content.</p>
        </div>
        <div className="dv-q-rank dv-nopr">
          <button type="button" className={`dv-btn primary xl${attn ? ' dv-attn' : ''}`} disabled={!count} onClick={rank} data-testid="rank-me">
            <Icon name="sparkles" size={17} />{count ? `Rank Me High (${count})` : 'Rank Me High'}
          </button>
          <span className="dv-tiny">{count ? `${plural(count, 'question')} ticked` : 'Tick at least 1 question'}</span>
        </div>
      </div>

      <ol className={`dv-guide dv-nopr${count ? ' picked' : ''}`} aria-label="How Rank Me High works">
        <li className={count ? 'ok' : 'on'}><b>{count ? <Icon name="check" size={12} /> : 1}</b><span>{count ? `${plural(count, 'question')} chosen` : 'Tick the questions you want to win'}</span></li>
        <li className={count ? 'on' : ''}><b>2</b><span>{count ? 'Now press Rank Me High' : 'Press Rank Me High'}</span></li>
        <li><b>3</b><span>We create the content that helps AI recommend you</span></li>
      </ol>

      <div className="dv-qlegend">
        <span><b className="g">#2</b>Recommended you, with a link</span>
        <span><b className="a">Named</b>Named you, no link</span>
        <span><b className="n">–</b>Didn't mention you</span>
        <span><b className="p">…</b>{realRun ? 'Not checked yet' : 'Checked in your next analysis'}</span>
      </div>

      <div className="dv-qtable">
        <div role="table" aria-label="Questions and what each AI tool answered">
          <div role="row" className="dv-qrow dv-qhead">
            <span role="columnheader" className="dv-qchk">
              <button type="button" className="dv-qbox dv-nopr" aria-label="Select all questions shown" aria-pressed={allOn}
                onClick={() => (allOn ? clearSelection() : setSelectedPrompts([...sel, ...shown.map(r => r.text)]))}>
                <span className={`b${allOn ? ' on' : ''}`}><Icon name="check" size={13} /></span>
              </button>
            </span>
            <span role="columnheader">Question</span>
            {names.map((n, j) => <span role="columnheader" key={n} className="dv-qeh"><i style={{ background: ENG_COLOR[j] }} />{n}</span>)}
            <span role="columnheader" className="dv-qsh" title="How strongly the AI tools that were asked recommend you for this question">Score</span>
          </div>
          {shown.map((p, i) => {
            const on = sel.includes(p.text);
            const real = isReal(p);
            const vis = real ? promptVis(p) : null;
            const it = INTENT_LABEL[p.intent];
            return (
              <div role="row" key={p.text + i} className={`dv-qrow${on ? ' sel' : ''}`} data-testid="prompt-row">
                <span role="cell" className="dv-qchk">
                  <button type="button" className="dv-qbox" aria-label={`Choose: ${p.text}`} aria-pressed={on} onClick={() => togglePrompt(p.text)}>
                    <span className={`b${on ? ' on' : ''}`}><Icon name="check" size={13} /></span>
                  </button>
                </span>
                <span role="cell" className="dv-qtext">
                  <span className="t">{p.text}</span>
                  {p.earlier ? (
                    <span className="m">
                      <span className="dv-qint" style={{ background: '#f3f3f8', color: MUTE }}>Chosen earlier</span>
                      <span>Not in your latest results. Untick it if you no longer want content for it.</span>
                    </span>
                  ) : (
                    <span className="m">
                      <span className="dv-qint" title={it ? it[3] : 'Worked out in your next analysis'} style={{ background: it ? it[1] : '#f3f3f8', color: it ? it[2] : MUTE }}>{it ? it[0] : 'New question'}</span>
                      {p.volume_estimate ? <span title={searchesTitle(p)}>{num(p.volume_estimate)} Google searches a month</span> : null}
                      {p.custom && <><span className="dv-tag y">Yours</span><button type="button" className="dv-link sm dv-nopr" onClick={() => removePrompt(p.text)}>Remove</button></>}
                      {realRun && real && <RealAnswersButton prompt={p.text} />}
                    </span>
                  )}
                </span>
                {names.map((n, j) => (
                  <span role="cell" key={n} className="dv-qcell">{!p.earlier && <><small>{n}</small><EngineCell x={p.engines[j]} name={n} /></>}</span>
                ))}
                <span role="cell" className="dv-qscore">
                  {p.earlier ? <span className="na">—</span>
                    : vis == null ? <span className="na">Next analysis</span>
                    : <><b>{vis}%</b><span className="dv-meter sm"><div style={{ width: vis + '%', background: '#4f46e5' }} /></span></>}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {locked.length > 0 && (
        <div className="dv-qlock dv-nopr">
          <div className="dv-qlock-blur" aria-hidden="true">
            {[40, 52, 34].map(w => <div key={w}><span className="bx" /><span className="ln" style={{ width: w + '%' }} /><span className="c" /><span className="c" /><span className="c" /><span className="c" /></div>)}
          </div>
          <div className="dv-qlock-msg">
            <b><Icon name="lock" size={16} />{plural(locked.length, 'more question')} {locked.length === 1 ? 'is' : 'are'} locked</b>
            <span>See every question your customers ask AI, and which ones you're missing.</span>
            <button type="button" className="dv-btn primary" onClick={unlock}>{pass?.eligible ? `Unlock with the Starter Pass${passPrice ? ` · ${passPrice.label}` : ''}` : 'Upgrade to see all'}</button>
          </div>
        </div>
      )}
      {moreCount > 0 && (
        <button type="button" className="dv-qmore dv-nopr" onClick={goTo(setPage, 'aeoPrompts')} data-testid="all-questions">
          See all {checked.length} questions →
        </button>
      )}

      <div className="dv-add dv-nopr">
        <label htmlFor="dv-add-q" className="dv-sr">Add a question your customers ask</label>
        <div className="dv-addbox"><Icon name="plus" size={16} /><input id="dv-add-q" value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={e => e.key === 'Enter' && add()} maxLength={200}
          placeholder="Add a question your customers ask, e.g. best [your service] in [your city]" /></div>
        <button type="button" className="dv-btn" onClick={add}>Add question</button>
        <span className="dv-tiny">Checked in your next analysis.</span>
      </div>
      <p className="dv-tiny" style={{ margin: 0, display: 'block' }}>{realRun ? `${checkedLine(analysis)} AI answers change over time, so we check them again every month.` : 'Positions are AI estimates, not live checks of these tools.'}</p>

      <RankMeBar count={count} onRank={rank} onClear={clearSelection} watchRef={ref} />
    </section>
  );
}
