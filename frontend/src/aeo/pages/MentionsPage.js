import React, { useCallback, useEffect, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { aeoApi } from '../../api/aeoApi';
import { useAeo } from '../AeoContext';
import { fmtDate, num } from '../utils';

const FILTERS = [
  ['all', 'All'], ['forum', 'Discussions'], ['social', 'Social media posts'], ['list', 'Best-of lists'], ['directory', 'Directories & reviews'],
];
const KIND_BADGE = { forum: 'Discussion', social: 'Social post', list: 'Best-of list', directory: 'Directory' };
// Same order the server sends them in: discussions and posts first, then lists, then directories.
const GROUPS = [
  ['Discussions & posts', 'Join in where people ask about what you do', ['forum', 'social']],
  ['Best-of lists', 'Ask to be added next to your competitors', ['list']],
  ['Directories & reviews', 'Create or complete your listing', ['directory']],
];

function youStatus(named) {
  if (named === true) return ['yes', "You're named ✓"];
  if (named === false) return ['no', "You're not named"];
  return ['unknown', 'Open to check'];
}

function PageCard({ p }) {
  const [youClass, youLabel] = youStatus(p.you_named);
  const used = `${p.questions} of your question${p.questions === 1 ? '' : 's'}`;
  return (
    <article className="ae-mn">
      <div className="ae-mn-top">
        <div className="ae-col" style={{ gap: 3, minWidth: 0 }}>
          <a className="ae-mn-title" href={p.url} target="_blank" rel="noopener noreferrer">{p.title}</a>
          <span className="ae-mn-meta">
            <span>{p.site}</span>
            <span>Used by AI for {used}</span>
            {p.engines.length > 0 && <span>{p.engines.join(', ')}</span>}
          </span>
        </div>
        <div className="ae-mn-badges">
          <span className="ae-pill ae-mn-kind">{KIND_BADGE[p.kind] || 'Page'}</span>
          <span className={`ae-pill ae-mn-you ${youClass}`}>{youLabel}</span>
        </div>
      </div>

      {p.checked && p.competitors.length > 0 && (
        <div className="ae-col" style={{ gap: 5 }}>
          <span className="ae-eyebrow">Competitors named on this page</span>
          <div className="ae-tags">{p.competitors.map(c => <span key={c}>{c}</span>)}</div>
        </div>
      )}
      {p.question_examples[0] && <span className="ae-mn-q">For example: “{p.question_examples[0]}”</span>}

      <div className="ae-mn-foot">
        <span className="ae-mn-action"><b>What to do:</b> {p.action}</span>
        <div className="ae-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {p.site_only && p.search_url && (
            <a className="ae-btn sm" href={p.search_url} target="_blank" rel="noopener noreferrer">Find pages on this site</a>
          )}
          <a className="ae-btn sm primary" href={p.url} target="_blank" rel="noopener noreferrer">{p.site_only ? 'Open website' : 'Open page'}</a>
        </div>
      </div>
    </article>
  );
}

export function MentionsPage() {
  const { setPage, requirePayment } = useApp();
  const { analysis, lastRun } = useAeo();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState('all');
  const checkedAt = analysis?.checked_at;

  const load = useCallback(() => {
    setLoading(true);
    setError('');
    aeoApi.mentions()
      .then(setData)
      .catch(e => setError(e.message || 'We could not load these pages. Please try again.'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { if (checkedAt || lastRun) load(); }, [checkedAt, lastRun, load]);

  if (!analysis) {
    return (
      <div className="ae-empty">
        <h2>Run your analysis first</h2>
        <p>We look at the web pages AI tools use to answer your customers' questions, and show where your competitors are mentioned but you are not.</p>
        <button className="ae-btn primary" onClick={() => { setPage('home'); window.scrollTo(0, 0); }}>Go to the dashboard</button>
      </div>
    );
  }
  if (loading && !data) {
    return (
      <div className="ae-empty">
        <h2>Checking the pages AI uses…</h2>
        <p>The first time, this can take up to a minute.</p>
        <div className="ae-dots"><i /><i /><i /></div>
      </div>
    );
  }
  if (error && !data) {
    return (
      <div className="ae-empty">
        <h2>Something went wrong</h2>
        <p>{error}</p>
        <button className="ae-btn primary" onClick={load}>Try again</button>
      </div>
    );
  }
  if (!data || data.total === 0) {
    return (
      <div className="ae-empty">
        <h2>No places found yet</h2>
        <p>The AI answers in your latest analysis did not use any discussions, social posts, best-of lists or directories. Run a new analysis to check again.</p>
      </div>
    );
  }

  const kinds = data.kinds || {};
  const filters = FILTERS.filter(([id]) => id === 'all' || kinds[id]);
  const pages = filter === 'all' ? data.pages : data.pages.filter(p => p.kind === filter);
  const when = new Date(data.checked_at || checkedAt || '');

  return (
    <>
      <section className="ae-kpis">
        <div className="ae-kpi"><span className="ae-eyebrow">Places to get listed</span>
          <div className="ae-kpi-v"><b>{num(data.total)}</b></div>
          <span className="ae-sub">{isNaN(when) ? 'From your latest analysis' : `From your analysis on ${fmtDate(when, { day: 'numeric', month: 'short', year: 'numeric' })}`}</span></div>
        <div className="ae-kpi"><span className="ae-eyebrow">Competitors there, not you</span>
          <div className="ae-kpi-v"><b style={{ color: '#b4232c' }}>{num(data.competitor_pages)}</b></div>
          <span className="ae-sub">Your best places to get listed</span></div>
        <div className="ae-kpi"><span className="ae-eyebrow">Already mention you</span>
          <div className="ae-kpi-v"><b style={{ color: '#0f7a55' }}>{num(data.named_pages)}</b></div>
          <span className="ae-sub">Keep these up to date</span></div>
      </section>

      <section className="ae-card">
        <div className="ae-col" style={{ gap: 4 }}>
          <h2>Where to get listed</h2>
          <span className="ae-sub">Discussions, posts, best-of lists and directories that AI tools read before they answer. Take part or get listed, and AI is more likely to recommend you.</span>
        </div>

        {filters.length > 2 && (
          <div className="ae-seg ae-mn-filters" role="tablist" aria-label="Type of page">
            {filters.map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={filter === id} className={filter === id ? 'on' : ''} onClick={() => setFilter(id)}>
                {label}{id !== 'all' && ` (${kinds[id]})`}
              </button>
            ))}
          </div>
        )}

        <div className="ae-mn-list">
          {filter === 'all'
            ? GROUPS.map(([title, hint, kindsInGroup]) => {
                const inGroup = pages.filter(p => kindsInGroup.includes(p.kind));
                if (!inGroup.length) return null;
                return (
                  <React.Fragment key={title}>
                    <div className="ae-mn-group"><b>{title}</b><span>{hint}</span></div>
                    {inGroup.map(p => <PageCard key={p.url} p={p} />)}
                  </React.Fragment>
                );
              })
            : pages.map(p => <PageCard key={p.url} p={p} />)}
          {pages.length === 0 && <span className="ae-sub">No pages of this type in what you can see.</span>}
          {data.locked > 0 && (
            <button type="button" className="ae-mn ae-mn-lock" onClick={() => requirePayment('mentions')}>
              <b>🔒 {num(data.locked)} more page{data.locked === 1 ? '' : 's'} AI uses</b>
              <span className="ae-sub">Upgrade to see every page, who it names and what to do there.</span>
            </button>
          )}
        </div>

        <p className="ae-note">We only share links and never post anything for you. Read each website's rules, say who you are, and be genuinely helpful.</p>
      </section>
    </>
  );
}
