import { isActingAs, getActAs } from '../api/seoApi';
import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { socialPublishApi } from '../api/socialPublishApi';
import { rememberPageBeforeOAuthRedirect, rememberAdminConnect, rememberConnectAttempt, markConnectInProgress, clearConnectInProgress, platformsOfGroup } from '../utils/oauthReturn';
import { useConnectProgress } from './useConnectProgress';
import { useAeo, usePromptRows } from './AeoContext';
import { usePayment } from '../context/PaymentContext';
import { competitorLimit, ENG_SHORT, INTENT, SOCIAL_ORDER, CHANNELS, channelState, engCell, isReal, promptVis, num, hostOf, searchesTitle } from './utils';

export function EngCell({ x, j, names }) {
  const c = engCell(x, j, names);
  return <span className={`ae-eng ${c.cls}`} title={c.title}>{c.label}</span>;
}

export function Kpi({ label, value, color, delta, deltaColor, sub }) {
  return (
    <div className="ae-kpi">
      <span className="ae-eyebrow">{label}</span>
      <div className="ae-kpi-v"><b style={{ color: color || 'var(--ae-text)' }}>{value}</b>{delta ? <span style={{ color: deltaColor }}>{delta}</span> : null}</div>
      <span className="ae-sub">{sub}</span>
    </div>
  );
}

export function EmptyAnalysis({ title, text }) {
  const { runAnalysis, loading, quota } = useAeo();
  const locked = !!quota && quota.can_run === false;
  return (
    <div className="ae-empty">
      <h2>{loading ? 'Analysing how AI sees your business…' : (title || 'Run your first analysis')}</h2>
      <p>{loading ? 'This takes 2–3 minutes. We are asking each AI tool your questions for real and reading who they recommend.'
        : (text || 'We will build the list of questions people ask AI about your business, ask them to ChatGPT, Claude, Gemini and Google AI Overviews, and show where you appear and who they recommend instead.')}</p>
      {loading ? <div className="ae-dots"><i /><i /><i /></div>
        : locked ? <span className="ae-note">An analysis can be run once every {quota.interval_days || 30} days.{quota.next_available ? ` Your next one is available on ${new Date(quota.next_available).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}.` : ''}</span>
        : <button className="ae-btn primary" onClick={runAnalysis}>Run analysis</button>}
    </div>
  );
}

/* ── Top prompts ─────────────────────────────────────────────────────────── */
export function PromptsCard() {
  const { analysis, saved, addPrompt, removePrompt, togglePrompt, loading } = useAeo();
  const { rows, pendingCount } = usePromptRows();
  const { setPage, requirePayment } = useApp();
  const [topN, setTopN] = useState(10);
  const [draft, setDraft] = useState('');

  if (!analysis && !pendingCount) return <EmptyAnalysis />;

  const shown = [...rows.filter(r => r.pending), ...rows.filter(r => !r.pending).slice(0, topN)];
  const sel = saved.selected_prompts;
  const add = () => { addPrompt(draft); setDraft(''); };
  const rank = () => { if (sel.length) { setPage('aeoStrategy'); window.scrollTo(0, 0); } };

  return (
    <section className="ae-card" style={{ gap: 16 }}>
      <div className="ae-row">
        <div className="ae-col"><h2>Top prompts for your business</h2><span className="ae-sub">Select the prompts you want to win, then click Rank Me High</span></div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          <div className="ae-tabs">
            {[5, 10, 20].map(n => <button key={n} className={n === topN ? 'on' : ''} onClick={() => setTopN(n)}>Top {n}</button>)}
          </div>
          <button className="ae-btn primary" style={{ fontWeight: 800, padding: '10px 18px', ...(sel.length ? {} : { background: '#e8e8f0', color: '#9a99b0' }) }} onClick={rank} disabled={!sel.length}>Rank Me High</button>
        </div>
      </div>

      <div className="ae-add">
        <input className="ae-input" value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={e => e.key === 'Enter' && add()}
          placeholder="Add your own prompt, e.g. “Best [your service] near me?”" maxLength={200} />
        <button className="ae-btn primary" onClick={add}>Add prompt</button>
        <span className="ae-note" style={{ flexBasis: '100%' }}>Your prompts are tracked alongside the Top list and analysed on the next run{loading ? ' (running now…)' : ''}.</span>
      </div>

      <div className="ae-scroll">
        <div className="ae-phead">
          <span /><span>#</span><span>PROMPT</span><span>INTENT</span><span style={{ textAlign: 'right' }}>VOL/MO</span>
          <div className="ae-eng4">{ENG_SHORT.map(e => <span key={e}>{e}</span>)}</div>
          <span style={{ textAlign: 'right' }}>VISIBILITY</span>
        </div>
        {shown.map((p, i) => {
          const on = sel.includes(p.text);
          const real = isReal(p);
          const vis = real ? promptVis(p) : null;
          const ic = INTENT[p.intent] || ['#f1f1f7', '#4a4966'];
          return (
            <div key={p.text + i} className={`ae-prow ${on ? 'sel' : ''} ${p.locked ? 'locked' : ''}`}
              onClick={() => (p.locked ? requirePayment('aeoPrompts') : togglePrompt(p.text))}>
              <span className="ae-box">{on ? '✓' : ''}</span>
              <span className="ae-mono" style={{ fontSize: 12, color: 'var(--ae-faint)' }}>{p.pending || p.custom ? '★' : String(p.rank || i + 1).padStart(2, '0')}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span style={{ fontWeight: 600 }}>{p.text}</span>
                {p.custom && <span className="ae-chip">YOURS</span>}
                {p.locked && <span className="ae-chip" style={{ background: '#b45309' }}>🔒 UNLOCK</span>}
                {p.custom && <button className="ae-linkbtn" onClick={e => { e.stopPropagation(); removePrompt(p.text); }}>Remove</button>}
              </div>
              <span><span className="ae-pill" style={{ background: ic[0], color: ic[1] }}>{p.intent}</span></span>
              <span className="ae-mono" style={{ textAlign: 'right', fontSize: 12.5, color: '#4a4966' }} title={searchesTitle(p)}>{p.volume_estimate ? num(p.volume_estimate) : '—'}</span>
              <div className="ae-eng4">{(p.locked ? [null, null, null, null] : p.engines).map((x, j) => <EngCell key={j} x={x} j={j} />)}</div>
              <div className="ae-vis"><i><s style={{ width: (vis || 0) + '%' }} /></i><b style={{ fontSize: 12.5, width: 34, textAlign: 'right' }}>{vis == null ? '—' : vis + '%'}</b></div>
            </div>
          );
        })}
      </div>

      <div className="ae-legend">
        <span><em style={{ background: '#d1fae5' }} />Cited (position shown)</span>
        <span><em style={{ background: '#fef3c7' }} />Mentioned, not linked</span>
        <span><em style={{ background: '#f1f1f7' }} />Absent</span>
        <span><em style={{ border: '1px dashed #a5a4c4' }} />Pending next run</span>
      </div>
      {analysis?.disclaimer && <span className="ae-note">{analysis.disclaimer}</span>}
      <SelectionBar />
    </section>
  );
}

export function SelectionBar() {
  const { saved, clearSelection } = useAeo();
  const { setPage } = useApp();
  const n = saved.selected_prompts.length;
  if (!n) return null;
  return (
    <div className="ae-selbar">
      <span style={{ fontSize: 14, fontWeight: 600 }}>{n} {n === 1 ? 'prompt' : 'prompts'} selected</span>
      <button className="clr" onClick={clearSelection}>Clear</button>
      <button className="go" onClick={() => { setPage('aeoStrategy'); window.scrollTo(0, 0); }}>Rank Me High →</button>
    </div>
  );
}

/* ── Competitors ─────────────────────────────────────────────────────────── */
export function useCompetitorRows() {
  const { analysis, saved } = useAeo();
  const { isPaid, plan } = usePayment();
  const base = analysis?.competitors || [];
  const have = new Set(base.map(c => c.name.toLowerCase()));
  const pending = saved.custom_competitors.filter(c => !have.has(c.name.toLowerCase()))
    .map(c => ({ name: c.name, domain: c.domain || 'Domain pending', share_of_voice: 0, domain_authority: 0, prompts_cited: 0, top_engine: '', is_you: false, custom: true, pending: true }));
  let rows = [...base, ...pending];
  // The plan covers 2 (Starter), 3 (Growth) or 5 (Scale) competitors; the ones you added come first.
  const cap = isPaid ? competitorLimit(plan) : null;
  const addedCount = saved.custom_competitors.length;
  if (cap) {
    const others = rows.filter(r => !r.is_you);
    const chosen = new Set([...others.filter(r => r.custom), ...others.filter(r => !r.custom)].slice(0, cap));
    rows = rows.filter(r => r.is_you || chosen.has(r));
  }
  const max = Math.max(1, ...rows.map(r => r.share_of_voice));
  return { rows, max, cap, canAdd: !cap || addedCount < cap, plan };
}

export function CompetitorsMini() {
  const { setPage } = useApp();
  const { analysis } = useAeo();
  const { rows, max } = useCompetitorRows();
  return (
    <section className="ae-card">
      <div className="ae-row" style={{ alignItems: 'baseline' }}><h2>Competitors</h2><a onClick={() => { setPage('aeoCompetitors'); window.scrollTo(0, 0); }} style={{ fontSize: 13, fontWeight: 700 }}>View all →</a></div>
      {!analysis && !rows.length && <span className="ae-sub">Run an analysis to see who AI recommends in your category.</span>}
      {rows.map(c => (
        <div key={c.name} className="ae-crow">
          <div className="ae-col" style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontWeight: 700, fontSize: 14, color: c.is_you ? '#3730a3' : 'inherit' }}>{c.name}{c.is_you ? ' (you)' : ''}</span>{c.custom && <span className="ae-chip">ADDED</span>}
            </div>
            <span style={{ fontSize: 12, color: 'var(--ae-faint)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.domain}</span>
          </div>
          <div className="ae-bar"><i style={{ width: (c.share_of_voice / max * 100) + '%', background: c.is_you ? '#4f46e5' : '#c7c9e8' }} /></div>
          <span className="ae-mono" style={{ textAlign: 'right', fontWeight: 700, fontSize: 13, color: c.pending ? '#a5a4c4' : 'inherit' }}>{c.pending ? '…' : c.share_of_voice + '%'}</span>
        </div>
      ))}
    </section>
  );
}

/* ── Social channels ─────────────────────────────────────────────────────── */
const FOUND_KEY = { fb: 'facebook', ig: 'instagram', li: 'linkedin', yt: 'youtube', gbp: 'google_business' };
const OTHER_NETWORKS = { x: 'X (Twitter)', tiktok: 'TikTok', pinterest: 'Pinterest', threads: 'Threads', whatsapp: 'WhatsApp' };
const shortLink = (u) => String(u || '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');

/** Connecting accounts belongs to the customer: an admin viewing a customer sees the customer's channels and links
 *  (and can re-scan the website) but never connects or disconnects an account. */
export function SocialChannelsCard() {
  return <SocialChannelsCardInner />;
}

function SocialChannelsCardInner() {
  const acting = isActingAs();
  const { setPage, state, toast } = useApp();
  const { brand, detecting, detectBrand } = useAeo();
  const found = (brand.data && brand.data.socials) || {};
  const foundCount = Object.keys(found).length;
  const rescan = async () => { try { await detectBrand(); toast({ type: 'success', message: 'We checked your website again.' }); } catch (e) { if (e.code !== 'TokenExpired') toast({ type: 'info', message: 'We could not read your website just now. Please try again in a moment.' }); } };
  const [status, setStatus] = useState({});
  const [connecting, setConnecting] = useState(null);
  const progress = useConnectProgress();
  const GROUP = { facebook: 'meta', instagram: 'meta', linkedin: 'linkedin', google_business: 'google_business', youtube: 'youtube' };
  const connect = async (ch) => {
    setConnecting(ch.id);
    const group = GROUP[ch.platform] || ch.platform;
    try {
      const { authorize_url } = await socialPublishApi.connect(group);
      if (!authorize_url) throw new Error('no authorize url');
      if (acting) rememberAdminConnect(getActAs(), state.page); else rememberPageBeforeOAuthRedirect(state.page);
      rememberConnectAttempt(group);
      window.location.href = authorize_url;
    } catch (e) {
      if (acting) { toast({ type: 'error', message: `Could not start the ${ch.name} connection: ${e.message || 'please try again'}` }); setConnecting(null); return; }
      // Not an error the customer can act on — show the connection as in progress.
      markConnectInProgress(platformsOfGroup(group));
      toast({ type: 'info', message: `Your ${ch.name} connection is in progress. We are finishing the setup — try again a little later.` });
      setConnecting(null);
    }
  };
  const disconnect = async (ch) => {
    try { await socialPublishApi.disconnect(ch.platform); setStatus(m => ({ ...m, [ch.platform]: { ...m[ch.platform], connected: false } })); }
    catch (e) { toast({ type: 'info', message: 'We could not disconnect just now. Please try again in a moment.' }); }
  };

  useEffect(() => {
    let off = false;
    socialPublishApi.statusForView().then(d => {
      if (off) return;
      const m = {}; (d?.platforms || []).forEach(p => { m[p.platform] = p; });
      setStatus(m);
      Object.values(m).forEach(p => { if (!acting && p.connected && !p.needs_reconnect) clearConnectInProgress(p.platform); });
    }).catch(() => {});
    return () => { off = true; };
  }, []);

  return (
    <section className="ae-card" style={{ gap: 12 }}>
      <div className="ae-row" style={{ alignItems: 'baseline' }}><h2>Social media channels</h2><a onClick={() => { setPage('aeoCalendar'); window.scrollTo(0, 0); }} style={{ fontSize: 13, fontWeight: 700 }}>Open calendar →</a></div>
      <div className="ae-note" style={{ background: '#f3f4ff', border: '1px solid #dcdcf7', color: '#3730a3', padding: '9px 12px', borderRadius: 10, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>{detecting ? <b>Reading your website for social accounts…</b>
          : foundCount ? <><b>We found {foundCount} social account{foundCount > 1 ? 's' : ''} on {hostOf(state.request.url) || 'your website'}.</b> {acting ? 'Connect each one below on their behalf.' : 'Connect each one below so we can publish for you.'}</>
          : brand.data?.detected ? <>We did not find social account links on {hostOf(state.request.url) || 'your website'}. You can still connect your accounts below.</> : <>We will look for your social accounts on your website.</>}</span>
        <button type="button" className="ae-btn sm" disabled={detecting || !state.request.url} onClick={rescan}>{detecting ? 'Reading…' : '🔎 Scan website again'}</button>
      </div>
      {SOCIAL_ORDER.map(id => {
        const ch = CHANNELS.find(c => c.id === id);
        const st = status[ch.platform];
        const cs = channelState(ch, st, !!progress[ch.platform]);
        const connected = cs.key === 'on';
        const handle = connected ? (st.account_label || 'Connected account') : cs.key === 'progress' ? 'Connection being set up' : 'Not connected yet';
        return (
          <div key={id} className="ae-social">
            <div className="ae-social-top">
              <div className="ae-ico" style={{ background: ch.bg, color: ch.fg }}>{ch.abbr}</div>
              <div className="ae-col" style={{ minWidth: 0 }}>
                <span style={{ fontWeight: 700, fontSize: 14 }}>{ch.name}</span>
                <span style={{ fontSize: 12, color: 'var(--ae-faint)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{handle}</span>
                {connected && st.profile_url && <a href={st.profile_url} target="_blank" rel="noopener noreferrer" data-testid={`profile-link-${id}`} title="Open this page to check it is the right one" style={{ fontSize: 11.5, fontWeight: 700, color: '#4338ca', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{st.profile_url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')} ↗</a>}
                {found[FOUND_KEY[id]] && <a href={found[FOUND_KEY[id]]} target="_blank" rel="noreferrer" style={{ fontSize: 11.5, fontWeight: 700, color: '#047857', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title="Found on your website">✓ Found on your website: {shortLink(found[FOUND_KEY[id]]).replace(/^[a-z]+\.com\//i, '')}</a>}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: cs.color }}>{cs.label.replace(/^[●○◐] /, '')}</span>
                {!connected && <button className="ae-btn sm primary" disabled={connecting === id} onClick={() => connect(ch)}>{connecting === id ? 'Opening…' : cs.key === 'reconnect' ? 'Reconnect' : cs.key === 'progress' ? 'Try again' : 'Connect account'}</button>}
                {connected && <button className="ae-btn sm" onClick={() => disconnect(ch)}>Disconnect</button>}
              </div>
            </div>
            {!acting && cs.key === 'progress' && <span className="ae-note" style={{ color: '#3730a3' }}>This connection is in progress. You can keep writing and approving {ch.name} posts — we will publish them once it is ready.</span>}
          </div>
        );
      })}
      {Object.keys(OTHER_NETWORKS).some(k => found[k]) && (
        <div className="ae-note" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <span>Also found on your website (we cannot publish to these yet):</span>
          {Object.keys(OTHER_NETWORKS).filter(k => found[k]).map(k => <a key={k} href={found[k]} target="_blank" rel="noreferrer" style={{ padding: '3px 10px', borderRadius: 999, background: '#eef0ff', color: '#3730a3', fontWeight: 700, fontSize: 12 }}>{OTHER_NETWORKS[k]}</a>)}
        </div>
      )}
    </section>
  );
}
