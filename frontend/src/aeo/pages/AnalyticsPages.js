import React, { useRef, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useAeo, usePromptRows } from '../AeoContext';
import { EmptyAnalysis, useCompetitorRows } from '../parts';
import { checkedLine } from '../dashParts';
import { OverviewCard, NextStepsCard, QuestionsCard } from '../dashHome';
import { Icon } from '../Icon';
import { PromptsView } from '../PromptsView';
import { ManageAccounts } from '../ManageAccounts';
import { useSocialChannels } from '../social';
import { usePayment } from '../../context/PaymentContext';
import { isActingAs } from '../../api/seoApi';
import { ENGINES, hostOf } from '../utils';
import { TrialStrip } from './TrialPage';

const ENG_COLOR = ['#10a37f', '#1f8a9e', '#4f7cf7', '#ea4335'];

/** The signed-in customer's company: logo, website, country, industry, the AI tools checked and the plan. */
function CompanyStrip() {
  const { state, setPage } = useApp();
  const { isPaid, passActive, planName } = usePayment();
  const { brand, analysis } = useAeo();
  const r = state.request;
  const domain = hostOf(r.url);
  const logo = brand.data?.logo_view_url;
  const tools = analysis?.checked_engines?.length ? analysis.checked_engines : ENGINES;
  return (
    <div className="dv-card dv-strip" data-print-card data-testid="company-strip">
      {logo ? <img className="dv-logo" src={logo} alt={`${r.company_name || 'Company'} logo`} /> : <div className="dv-logo ph" aria-hidden="true">{(r.company_name || 'A').trim()[0]?.toUpperCase()}</div>}
      <span className="dv-strip-id">
        <b>{r.company_name || 'Your business'}</b>
        <span className="dv-strip-meta">
          {domain && <a href={`https://${domain}`} target="_blank" rel="noreferrer"><Icon name="globe" size={14} />{domain}</a>}
          {r.market && <span><Icon name="map-pin" size={14} />{r.market}</span>}
          {r.industry && <span><Icon name="briefcase" size={14} />{r.industry}</span>}
        </span>
      </span>
      <span className="dv-strip-r">
        <span className="dv-strip-eng">
          <span className="lbl">{checkedLine(analysis) ? 'Checked on' : 'Tracking'}</span>
          {tools.map(t => <span key={t} className="dv-echip"><i style={{ background: ENG_COLOR[ENGINES.indexOf(t)] || '#8e8da6' }} />{t}</span>)}
        </span>
        {isPaid
          ? <span className="dv-plan paid">{planName || 'Paid'} plan</span>
          : passActive
            ? <span className="dv-plan">Starter Pass</span>
            : <button type="button" className="dv-plan btn dv-nopr" onClick={() => { setPage('billing'); window.scrollTo(0, 0); }}>Free plan · Upgrade</button>}
      </span>
    </div>
  );
}

function RunningCard() {
  return (
    <div className="dv-card dv-state" data-testid="running">
      <div className="dv-col" style={{ flex: 1, gap: 16, maxWidth: 520 }}>
        <div className="dv-tile pulse"><Icon name="sparkles" size={24} /></div>
        <h2>Analysing how AI sees your business…</h2>
        <p className="dv-lead">We're asking each AI tool your questions for real and reading their answers. This takes 2–3 minutes.</p>
        <div className="dv-loader"><div /></div>
      </div>
      <div className="dv-col" style={{ flex: 1, gap: 10 }}>
        {ENGINES.map(e => <div key={e} className="dv-eline"><span className="dv-etick">…</span><span style={{ flex: 1, fontWeight: 600 }}>{e}</span><span style={{ fontSize: 12, color: '#4f46e5', fontWeight: 600 }}>Checking</span></div>)}
      </div>
    </div>
  );
}

function FirstRun() {
  const { state, setPage, toast } = useApp();
  const { runAnalysis, quota, trial, startTrial } = useAeo();
  const [starting, setStarting] = useState(false);
  const locked = !!quota && quota.can_run === false;
  const co = state.request.company_name || 'your business';
  // New accounts are offered the free guided trial first; once it exists, the full analysis comes next.
  const offerTrial = trial?.status === 'none' && trial.eligible && !isActingAs();
  const hadTrial = !!trial && !['none', 'unknown'].includes(trial.status);
  const openTrial = () => { setPage('trial'); window.scrollTo(0, 0); };
  const beginTrial = async () => {
    setStarting(true);
    try {
      await startTrial(false);
      openTrial();
    } catch (e) {
      if (e.code !== 'TokenExpired') toast({ type: 'error', message: e.message || 'Could not start the trial. Please try again.' });
    } finally {
      setStarting(false);
    }
  };
  const gets = offerTrial
    ? [['eye', 'Your AI visibility score'], ['users', 'Who AI recommends instead of you'], ['lightbulb', 'A content plan and a blog'], ['sparkles', 'A poster and a reel with your logo']]
    : [['eye', 'AI visibility score'], ['users', 'Competitors AI recommends'], ['lightbulb', 'Ideas to improve']];
  const lead = offerTrial
    ? 'Start with a free, guided trial on your own website. We ask ChatGPT, Claude, Gemini and Google AI Overviews real questions your customers ask. You pick one, and we make a content plan, a blog, a poster and a reel for it.'
    : hadTrial
      ? 'Your trial results are saved. Now run your full analysis: it checks more of the questions your customers ask, measures your website strength and opens your whole dashboard.'
      : "We'll ask ChatGPT, Claude, Gemini and Google AI Overviews the questions people ask about businesses like yours, check whether they recommend you, show who they suggest instead, and give you simple ideas to get mentioned more.";
  return (
    <div className="dv-card dv-state" data-testid="first-run">
      <div className="dv-col" style={{ flex: 1, gap: 16, maxWidth: 540 }}>
        <div className="dv-tile"><Icon name={offerTrial ? 'sparkles' : 'search'} size={24} /></div>
        <h2>Let's see how AI tools talk about {co}</h2>
        <p className="dv-lead">{lead}</p>
        {/* Hidden, not removed, until we know about the trial: the buttons appear once, in place. */}
        <div className="dv-row-c" style={{ paddingTop: 8, gap: 16, flexWrap: 'wrap', visibility: trial ? 'visible' : 'hidden' }}>
          {offerTrial ? (
            <>
              <button type="button" className="dv-btn primary xl" disabled={starting} onClick={beginTrial} data-testid="start-trial"><Icon name="sparkles" size={16} />{starting ? 'Starting…' : 'Start my free trial'}</button>
              <span className="dv-tiny"><Icon name="clock" size={14} /> About 5 minutes</span>
            </>
          ) : (
            <>
              <button type="button" className="dv-btn primary xl" disabled={locked} onClick={runAnalysis} data-testid="run-first"><Icon name="play" size={16} />{hadTrial ? 'Run my full analysis' : 'Run my first analysis'}</button>
              {hadTrial
                ? <button type="button" className="dv-btn" style={{ height: 46 }} onClick={openTrial} data-testid="see-trial">{trial.status === 'running' || trial.waiting_for ? 'Continue my trial' : 'See trial results'}</button>
                : <span className="dv-tiny"><Icon name="clock" size={14} /> Takes 2–3 minutes</span>}
            </>
          )}
        </div>
        {offerTrial && <button type="button" className="dv-link" style={{ alignSelf: 'flex-start' }} disabled={locked} onClick={runAnalysis} data-testid="run-first">Skip the trial and run my full analysis</button>}
        {locked && <span className="dv-tiny">An analysis can be run once every {quota.interval_days || 30} days.</span>}
      </div>
      <div className="dv-col" style={{ flex: 1, gap: 12 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: '#6b6a85' }}>What you'll get</span>
        {gets.map(([ic, t]) => <div key={t} className="dv-get"><div className="dv-ico"><Icon name={ic} size={17} /></div><span>{t}</span></div>)}
      </div>
    </div>
  );
}

function SocialCard({ soc, onManage }) {
  const { setPage } = useApp();
  const { saved } = useAeo();
  const scheduled = Object.values(saved.post_state || {}).filter(s => s && s.sched_id && !s.published).length;
  const on = soc.channels.filter(c => c.key === 'connected').length;
  return (
    <section className="dv-card" aria-labelledby="dv-soc-h" data-print-card data-testid="social-card">
      <div className="dv-row-t dv-shd" style={{ flexWrap: 'wrap', gap: '14px 24px' }}>
        <div className="dv-col" style={{ gap: 6, flex: '1 1 360px' }}>
          <h2 id="dv-soc-h" className="dv-h2 lg dv-soc-h">Your social media<span className={`dv-chip-s${on ? ' ok' : ''}`}>{on} of {soc.channels.length} connected</span></h2>
          <p className="dv-sub" style={{ margin: 0, maxWidth: '64ch' }}>Connect your accounts once. Each week we make posters and reels for you. You check them, then schedule them or publish them straight away.</p>
          {scheduled > 0 && <span className="dv-sub"><b style={{ color: '#14132b' }}>{scheduled} post{scheduled === 1 ? '' : 's'} scheduled to go out</b> · <button type="button" className="dv-link sm dv-nopr" style={{ fontSize: 14 }} onClick={() => { setPage('aeoCalendar'); window.scrollTo(0, 0); }}>Open the calendar</button></span>}
        </div>
        <div className="dv-nopr dv-social-act">
          <button type="button" className="dv-link" onClick={onManage} data-testid="manage-btn">Manage accounts</button>
        </div>
      </div>
      <ul className="dv-chips">
        {soc.channels.map(c => (
          <li key={c.id} className="dv-chip" data-testid={`chip-${c.id}`}>
            <div className="dv-row-c" style={{ gap: 12, minWidth: 0 }}>
              <div className="dv-ico lg" style={{ background: c.bg, color: c.fg }} aria-hidden="true"><Icon name={c.icon} size={18} /></div>
              <div className="dv-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <span style={{ fontSize: 14, fontWeight: 700, lineHeight: 1.2 }}>{c.name}</span>
                {c.key === 'connected' && <span className="dv-st b" style={{ color: '#067647' }}>{c.account}</span>}
                {c.key === 'connected' && c.profileUrl && <a href={c.profileUrl} target="_blank" rel="noopener noreferrer" className="dv-st" data-testid={`profile-link-${c.id}`} title="Open this page to check it is the right one" style={{ color: '#4338ca', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>View page ↗</a>}
                {c.key === 'connect' && (c.foundUrl
                  ? <span className="dv-st b" style={{ color: '#4338ca' }} title={c.foundUrl}>Found on your website</span>
                  : <span className="dv-st" style={{ color: '#5f5e78' }}>Not connected</span>)}
                {c.key === 'reconnect' && <span className="dv-st b" style={{ color: '#b45309' }}>Reconnect needed</span>}
                {c.key === 'progress' && <span className="dv-st b" style={{ color: '#4f46e5' }}>In progress</span>}
              </div>
            </div>
            {c.key === 'connect' && <button type="button" className="dv-chip-btn dv-nopr" disabled={soc.connecting === c.id} onClick={() => soc.connect(c)}>{soc.connecting === c.id ? 'Opening…' : 'Connect'}</button>}
            {c.key === 'reconnect' && <button type="button" className="dv-chip-btn warn dv-nopr" disabled={soc.connecting === c.id} onClick={() => soc.connect(c)}>Reconnect</button>}
            {c.key === 'progress' && <button type="button" className="dv-chip-btn dv-nopr" disabled={soc.connecting === c.id} onClick={() => soc.connect(c)}>Try again</button>}
            {c.key === 'connected' && <span className="dv-chip-ok"><Icon name="check" size={15} />Connected</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function DashboardPage() {
  const { analysis, loading } = useAeo();
  const soc = useSocialChannels();
  const [manage, setManage] = useState(false);
  const questionsRef = useRef(null);
  // "Choose questions" in the next steps scrolls to the questions list.
  const chooseQuestions = () => {
    const reduce = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    questionsRef.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <div className="dv-page">
      <CompanyStrip />
      {(loading || analysis) && <TrialStrip />}
      {loading ? <RunningCard /> : !analysis ? <FirstRun /> : (
        <>
          <OverviewCard />
          <NextStepsCard soc={soc} onManage={() => setManage(true)} onChoose={chooseQuestions} />
          <QuestionsCard sectionRef={questionsRef} />
          <SocialCard soc={soc} onManage={() => setManage(true)} />
        </>
      )}
      {manage && <ManageAccounts soc={soc} onClose={() => setManage(false)} />}
    </div>
  );
}

export function PromptsPage() {
  const { analysis } = useAeo();
  const { pendingCount } = usePromptRows();
  return analysis || pendingCount ? <PromptsView /> : <EmptyAnalysis />;
}

export function CompetitorsAeoPage() {
  const { analysis, addCompetitor, removeCompetitor } = useAeo();
  const { state } = useApp();
  const { rows, max, cap, canAdd, plan } = useCompetitorRows();
  const [name, setName] = useState('');
  const [dom, setDom] = useState('');
  const add = () => { if (!canAdd) return; addCompetitor(name, dom); setName(''); setDom(''); };
  if (!analysis && !rows.length) return <EmptyAnalysis />;
  const total = analysis?.prompts_total || (analysis?.prompts || []).filter(p => !p.locked).length;
  return (
    <section className="ae-card" style={{ gap: 16 }}>
      <div className="ae-col"><h2>Who AI recommends instead of you</h2><span className="ae-sub">Across the {total ? `Top ${total}` : 'tracked'} prompts in {state.request.market || 'your market'}</span></div>
      <div className="ae-scroll">
        <div className="ae-cthead"><span>COMPANY</span><span>SHARE OF VOICE</span><span style={{ textAlign: 'right' }} title="Website strength (0-100): measured from real backlink data in analyses with real answers; an estimate in older ones. — means not measured.">DA</span><span style={{ textAlign: 'right' }}>PROMPTS CITED</span><span>STRONGEST ENGINE</span><span /></div>
        {rows.map(c => (
          <div key={c.name} className="ae-ctrow">
            <div className="ae-col" style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span style={{ fontWeight: 700, color: c.is_you ? '#3730a3' : 'inherit' }}>{c.name}{c.is_you ? ' (you)' : ''}</span>{c.custom && <span className="ae-chip">ADDED</span>}</div>
              <span style={{ fontSize: 12, color: 'var(--ae-faint)' }}>{c.domain}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div className="ae-bar" style={{ flex: 1 }}><i style={{ width: (c.share_of_voice / max * 100) + '%', background: c.is_you ? '#4f46e5' : '#c7c9e8' }} /></div>
              <span className="ae-mono" style={{ fontSize: 12.5, fontWeight: 700, width: 36, textAlign: 'right' }}>{c.pending ? '…' : c.share_of_voice + '%'}</span>
            </div>
            <span className="ae-mono" style={{ textAlign: 'right', fontWeight: 700 }}>{c.pending ? '…' : c.domain_authority ?? '—'}</span>
            <span className="ae-mono" style={{ textAlign: 'right' }}>{c.pending ? '…' : `${c.prompts_cited}/${total}`}</span>
            <span style={{ fontWeight: 600 }}>{c.pending ? 'Pending next run' : c.top_engine || '—'}</span>
            <span style={{ textAlign: 'right' }}>{!c.is_you && <button className="ae-linkbtn" onClick={() => removeCompetitor(c.name)}>Remove</button>}</span>
          </div>
        ))}
      </div>
      <div className="ae-add" style={{ gap: 8 }}>
        <input className="ae-input" style={{ minWidth: 160 }} value={name} onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && add()} placeholder="Competitor name" maxLength={120} />
        <input className="ae-input" style={{ minWidth: 160 }} value={dom} onChange={e => setDom(e.target.value)} onKeyDown={e => e.key === 'Enter' && add()} placeholder="website.com" maxLength={120} />
        <button className="ae-btn primary" onClick={add} disabled={!canAdd} data-testid="add-competitor">Add competitor</button>
        <span className="ae-note" style={{ flexBasis: '100%' }}>{cap ? `Your ${String(plan || '').replace(/^./, c => c.toUpperCase())} plan covers ${cap} competitors${canAdd ? '' : ', so you have added the most you can. Remove one to add another'}. ` : ''}Added competitors are included in share of voice on the next run.</span>
      </div>
      {analysis?.disclaimer && <span className="ae-note">{analysis.disclaimer}</span>}
    </section>
  );
}
