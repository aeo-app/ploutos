import React, { useCallback, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { aeoApi } from '../../api/aeoApi';
import { Icon } from '../Icon';
import { DASH_CHANNELS } from '../social';
import { CHANNELS, fmtDate, fmtWhen, num } from '../utils';
import '../activity.css';

const PAGE = 40;
const PLATFORMS = DASH_CHANNELS.map(d => { const c = CHANNELS.find(x => x.id === d.id); return { ...d, platform: c.platform, name: c.name }; });
const MADE = [
  ['blogs', 'Blogs', 'Written this month', 'pen-line', '#eef0ff', '#4f46e5'],
  ['contents', 'Prompt content', 'Written for your prompts', 'message-square-text', '#e8f6f0', '#047857'],
  ['posters', 'Posters', 'Created for your posts', 'image', '#fff4e6', '#b45309'],
  ['reels', 'Reels', 'Short videos created', 'video', '#fdeef4', '#be185d'],
];
const ALSO = [
  ['calendars', 'Social media calendars', 'calendar-days'],
  ['seo_strategies', 'SEO strategies', 'lightbulb'],
  ['pages', 'Website pages written', 'globe'],
  ['uploads', 'Your own images and videos added', 'upload'],
  ['analyses', 'AI analyses run', 'chart-column'],
];
const SOCIAL = new Set(['posted', 'scheduled', 'failed', 'cancelled']);
const FILTERS = [['all', 'Everything'], ['made', 'Created'], ['social', 'Social posts']];
const MADE_TEXT = {
  blog: ['pen-line', 'Blog written'], content: ['message-square-text', 'Prompt content written'], poster: ['image', 'Poster created'],
  reel: ['video', 'Reel created'], page: ['globe', 'Website page written'], calendar: ['calendar-days', 'Social media calendar created'],
  seo_strategy: ['lightbulb', 'SEO strategy created'], analysis: ['chart-column', 'AI analysis run'],
};

const count = (n, word) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;
const monthOf = (d) => ({ y: d.getFullYear(), m: d.getMonth() });
const monthStart = ({ y, m }) => new Date(y, m, 1);
const sameMonth = (a, b) => a.y === b.y && a.m === b.m;
const monthName = (x) => fmtDate(monthStart(x), { month: 'long', year: 'numeric' });
const platformNames = (list) => list.map(p => (PLATFORMS.find(x => x.platform === p) || { name: p }).name).join(', ');

/** Newest first: from this month back to the month the log began. */
function monthsSince(firstAt) {
  const now = monthOf(new Date());
  const first = firstAt ? monthOf(new Date(firstAt)) : now;
  const out = [];
  for (let d = monthStart(now); d >= monthStart(first); d = new Date(d.getFullYear(), d.getMonth() - 1, 1)) out.push(monthOf(d));
  return out.length ? out : [now];
}

function describe(e) {
  const media = e.media === 'reel' ? 'Reel' : 'Image';
  const on = platformNames(e.platforms);
  switch (e.kind) {
    case 'posted': return { icon: 'check', tone: 'good', text: `${media} posted on ${on}`, sub: e.title, tag: e.by_hand ? 'Marked as posted by you' : '' };
    case 'scheduled': return { icon: 'clock', tone: 'plan', text: `${media} scheduled for ${on}`, sub: [e.for_time && `Goes out ${fmtWhen(e.for_time)}`, e.title].filter(Boolean).join(' · ') };
    case 'failed': return { icon: 'x', tone: 'bad', text: `${media} could not be posted on ${on}`, sub: [e.reconnect && 'The account needs to be reconnected', e.title].filter(Boolean).join(' · ') };
    case 'cancelled': return { icon: 'x', tone: 'off', text: `Schedule cancelled for ${on}`, sub: e.title };
    case 'upload': return { icon: 'upload', text: `Your own ${e.media === 'reel' ? 'video' : 'image'} added`, sub: '' };
    default: {
      const [icon, text] = MADE_TEXT[e.kind] || ['activity', e.kind];
      const sub = e.kind === 'calendar'
        ? [e.month && `Month ${e.month}`, e.posters && count(e.posters, 'poster'), e.reels && count(e.reels, 'reel')].filter(Boolean).join(' · ')
        : e.kind === 'analysis' ? (e.prompts ? `${count(e.prompts, 'prompt')} checked` : '') : e.title;
      return { icon, text: e.again ? `${text} again` : text, sub, tag: e.trial ? 'Free trial' : '' };
    }
  }
}

function Entry({ e }) {
  const d = describe(e);
  const at = new Date(e.at);
  return (
    <li className="ae-log-item">
      <span className={`ae-log-ic ${d.tone || ''}`}><Icon name={d.icon} size={15} /></span>
      <span className="ae-log-what">
        <b>{d.text}{d.tag ? <em>{d.tag}</em> : null}</b>
        {d.sub ? <small>{d.sub}</small> : null}
      </span>
      <time dateTime={e.at}>{at.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase()}</time>
    </li>
  );
}

function Entries({ entries }) {
  const [filter, setFilter] = useState('all');
  const [shown, setShown] = useState(PAGE);
  // "Export PDF" prints the page, so the whole month has to be on it, not only the part shown so far.
  useEffect(() => {
    const all = () => flushSync(() => setShown(entries.length));
    window.addEventListener('beforeprint', all);
    return () => window.removeEventListener('beforeprint', all);
  }, [entries]);
  const list = entries.filter(e => filter === 'all' || SOCIAL.has(e.kind) === (filter === 'social'));
  const days = [];
  list.slice(0, shown).forEach(e => {
    const day = fmtDate(new Date(e.at), { weekday: 'long', day: 'numeric', month: 'long' });
    if (!days.length || days[days.length - 1].day !== day) days.push({ day, items: [] });
    days[days.length - 1].items.push(e);
  });
  return (
    <section className="ae-card" data-testid="activity-list">
      <div className="ae-row">
        <h2>What was done, day by day</h2>
        <div className="ae-seg" role="group" aria-label="Show">
          {FILTERS.map(([id, label]) => <button key={id} type="button" className={filter === id ? 'on' : ''} aria-pressed={filter === id} onClick={() => { setFilter(id); setShown(PAGE); }}>{label}</button>)}
        </div>
      </div>
      {!list.length && <p className="ae-note" style={{ margin: 0 }}>{filter === 'social' ? 'Nothing was posted or scheduled this month.' : 'Nothing was created this month.'}</p>}
      {days.map(g => (
        <div key={g.day} className="ae-log-day">
          <h3>{g.day}</h3>
          <ul>{g.items.map(e => <Entry key={e.id} e={e} />)}</ul>
        </div>
      ))}
      {list.length > shown && <button type="button" className="ae-btn" style={{ alignSelf: 'center' }} onClick={() => setShown(n => n + PAGE)}>Show more ({list.length - shown} left)</button>}
    </section>
  );
}

function Posted({ totals }) {
  const rows = PLATFORMS.map(p => ({ ...p, ...(totals.platforms.find(x => x.platform === p.platform) || { images: 0, reels: 0 }) }));
  return (
    <section className="ae-card" data-testid="activity-posted">
      <div className="ae-row" style={{ flexWrap: 'nowrap' }}><h2>Posted on your social accounts</h2><b className="ae-log-total">{num(totals.posted)}</b></div>
      <ul className="ae-log-rows">
        {rows.map(p => {
          const n = p.images + p.reels;
          return (
            <li key={p.id} className={n ? '' : 'zero'}>
              <span className="ae-log-ic" style={{ background: p.bg, color: p.fg }}><Icon name={p.icon} size={15} /></span>
              <span>{p.name}</span>
              <small>{[p.images && count(p.images, 'image'), p.reels && count(p.reels, 'reel')].filter(Boolean).join(' · ')}</small>
              <b>{num(n)}</b>
            </li>
          );
        })}
      </ul>
      <div className="ae-log-foot">
        <span>Waiting to go out: <b>{num(totals.waiting)}</b></span>
        <span>Could not be posted: <b className={totals.failed ? 'bad' : ''}>{num(totals.failed)}</b></span>
      </div>
    </section>
  );
}

function Skeleton() {
  return (
    <div className="ae-log" aria-hidden="true">
      <div className="ae-kpis">{MADE.map(([id]) => <div key={id} className="ae-skel" style={{ height: 124, borderRadius: 20 }} />)}</div>
      <div className="ae-grid2"><div className="ae-skel" style={{ height: 320, borderRadius: 20 }} /><div className="ae-skel" style={{ height: 320, borderRadius: 20 }} /></div>
    </div>
  );
}

/* ── Activity Log ──────────────────────────────────────────────────────────────
   Everything done for this domain in one calendar month. The month runs in the customer's own time zone. */
export function ActivityPage() {
  const [month, setMonth] = useState(() => monthOf(new Date()));
  const [firstAt, setFirstAt] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let off = false;
    setData(null); setError('');
    aeoApi.activity(monthStart(month).toISOString(), new Date(month.y, month.m + 1, 1).toISOString())
      .then(d => { if (!off) { setData(d); setFirstAt(d.first_at || null); } })
      .catch(e => { if (!off && e.code !== 'TokenExpired') setError(e.message || 'Could not load the activity log.'); });
    return () => { off = true; };
  }, [month, tries]);

  const months = monthsSince(firstAt);
  const at = months.findIndex(x => sameMonth(x, month));
  const go = useCallback((i) => { if (months[i]) setMonth(months[i]); }, [months]);
  const t = data?.totals;
  const isNow = sameMonth(month, monthOf(new Date()));
  const startedHere = firstAt && sameMonth(monthOf(new Date(firstAt)), month);

  return (
    <div className="ae-log" data-testid="activity-page">
      <div className="ae-row">
        <div className="ae-log-month">
          <button type="button" className="ae-btn sm" aria-label="Previous month" disabled={at < 0 || at >= months.length - 1} onClick={() => go(at + 1)}><Icon name="arrow-left" size={15} /></button>
          <select value={Math.max(at, 0)} onChange={e => go(Number(e.target.value))} aria-label="Month" data-testid="activity-month">
            {months.map((x, i) => <option key={`${x.y}-${x.m}`} value={i}>{monthName(x)}</option>)}
          </select>
          <button type="button" className="ae-btn sm" aria-label="Next month" disabled={at <= 0} onClick={() => go(at - 1)}><Icon name="arrow-right" size={15} /></button>
        </div>
        {data && startedHere && <span className="ae-note">Your log started on {fmtDate(new Date(firstAt), { day: 'numeric', month: 'long', year: 'numeric' })}. Anything done before that is not counted here.</span>}
      </div>

      {error && (
        <div className="ae-empty">
          <h2>We could not load your activity log</h2><p>{error}</p>
          <button type="button" className="ae-btn primary" onClick={() => setTries(n => n + 1)}>Try again</button>
        </div>
      )}
      {!data && !error && <Skeleton />}
      {data && (
        <>
          <div className="ae-kpis">
            {MADE.map(([id, label, sub, icon, bg, fg]) => (
              <div key={id} className="ae-kpi" data-testid={`activity-${id}`}>
                <div className="ae-log-kh"><span className="ae-eyebrow">{label}</span><span className="ae-log-ic" style={{ background: bg, color: fg }}><Icon name={icon} size={15} /></span></div>
                <div className="ae-kpi-v"><b>{num(t[id])}</b></div>
                <span className="ae-sub">{sub}</span>
              </div>
            ))}
          </div>
          <div className="ae-grid2">
            <Posted totals={t} />
            <section className="ae-card">
              <h2>Also done this month</h2>
              <ul className="ae-log-rows">
                {ALSO.map(([id, label, icon]) => (
                  <li key={id} className={t[id] ? '' : 'zero'}><span className="ae-log-ic"><Icon name={icon} size={15} /></span><span>{label}</span><small /><b>{num(t[id])}</b></li>
                ))}
              </ul>
            </section>
          </div>
          {data.entries.length
            ? <Entries key={`${month.y}-${month.m}`} entries={data.entries} />
            : (
              <div className="ae-empty">
                <h2>{isNow ? 'Nothing here yet this month' : `Nothing was done in ${monthName(month)}`}</h2>
                {isNow && <p>Every blog, poster, reel and post you make from now on is added here by itself.</p>}
              </div>
            )}
        </>
      )}
    </div>
  );
}
