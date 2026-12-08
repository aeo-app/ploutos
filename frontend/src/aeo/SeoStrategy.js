import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useAeo } from './AeoContext';
import { pageKey } from './pageTemplates';
import { Part, useCopy, ContentView } from './ContentStudio';
import { exportPdf, exportWord } from './blogExport';

const INTENT = {
  informational: ['Informational', 'People want to learn', '#eef2ff', '#3730a3'],
  commercial: ['Commercial', 'People are comparing options', '#fff7ed', '#9a3412'],
  transactional: ['Transactional', 'People are ready to buy or book', '#ecfdf5', '#047857'],
  local: ['Local', 'People want something nearby', '#fdf2f8', '#9d174d'],
};
const Pill = ({ children, bg = '#f3f4f8', fg = '#3a3957' }) => <span className="ae-pill" style={{ background: bg, color: fg }}>{children}</span>;

// Same mapping as the server (seo_page_template): an idea's format picks the page layout the text is written for. The customer never chooses it.
const FORMAT_TEMPLATE = { 'service page': 'service', guide: 'guide', 'faq page': 'faq', comparison: 'comparison', 'local page': 'location', checklist: 'how_to', 'case study outline': 'guide' };
const suggestedTemplate = (format) => FORMAT_TEMPLATE[String(format || '').trim().toLowerCase()] || 'guide';

/** The written page as plain content, laid out like Content Strategy: address, meta, page text, FAQ. */
const toContent = (a, keyword) => ({
  prompt: keyword,
  headline: a.headline || a.title,
  answer: a.intro || '',
  link: a.link || '', slug: a.slug || '',
  meta_title: a.page_title || '', meta_description: a.meta_description || '',
  sections: [
    ...(a.highlights || []).map(h => ({ h: h.title, p: h.text })),
    ...(a.steps || []).map((x, i) => ({ h: `Step ${i + 1}: ${x.title}`, p: x.text })),
    ...(a.sections || []),
    ...(a.table?.headers?.length ? [{ h: 'Comparison', p: [a.table.headers.join(' | '), ...(a.table.rows || []).map(r => r.join(' | '))].join('\n') }] : []),
    ...(a.areas?.length ? [{ h: 'Areas we cover', p: a.areas.join(', ') }] : []),
    ...(a.cta && (a.cta.headline || a.cta.text) ? [{ h: a.cta.headline || 'Next step', p: a.cta.text }] : []),
  ].filter(x => x.h && x.p),
  faqs: a.faqs || [],
});

/** The content for one SEO page, in the same layout as Content Strategy (no template or style to pick). */
function SeoPageContent({ asset, keyword, idea, onClose }) {
  return (
    <div className="ae-reader-bg" onClick={onClose}>
      <article className="ae-reader wide" onClick={e => e.stopPropagation()} data-testid="seo-content">
        <div className="ae-reader-h">
          <Pill bg="#eef2ff" fg="#3730a3">{idea.format || 'SEO page'}</Pill><Pill>Targets “{keyword}”</Pill>
          <button className="ae-btn sm" style={{ border: 'none', background: 'none', marginLeft: 'auto' }} onClick={onClose}>Close ✕</button>
        </div>
        <div className="ae-reader-b" style={{ padding: '22px 26px', gap: 16 }}>
          <ContentView c={toContent(asset, keyword)} />
        </div>
      </article>
    </div>
  );
}

const SUPPORT_EMAIL = 'Support@aeo-app.ai';
const STEPS = ['Reading your website', 'Checking live Google data for this keyword', 'Choosing the pages and articles to publish'];
const GOOGLE_SC = 'https://search.google.com/search-console';
const BING_WMT = 'https://www.bing.com/webmasters';
const ext = { target: '_blank', rel: 'noreferrer' };
const kwKey = (k) => String(k || '').trim().toLowerCase();

function Idea({ idea, keyword, n }) {
  const { content, busy, loadSeoPage } = useAeo();
  const doCopy = useCopy();
  const tpl = suggestedTemplate(idea.format);
  const done = Object.values(content.seopage || {}).filter(a => a && String(a.prompt).trim().toLowerCase() === keyword.trim().toLowerCase() && a.title === idea.title);
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(null);
  const writing = !!busy[`seopage|${pageKey(keyword.trim().toLowerCase(), tpl, idea.title.replace(/\s+/g, ' ').trim())}`];
  const it = INTENT[idea.intent] || INTENT.informational;
  const write = async () => {
    const a = done[0] || await loadSeoPage(keyword, idea, tpl);
    if (a) setShown(a);
  };
  return (
    <div className="seo-idea" data-testid="seo-idea">
      <div className="seo-n">{n}</div>
      <div className="ae-col" style={{ gap: 6, minWidth: 0, flex: 1 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <Pill bg={it[2]} fg={it[3]}>{it[0]}</Pill><Pill>{idea.format}</Pill>{!!done.length && <Pill bg="#ecfdf5" fg="#047857">✓ Content ready</Pill>}
        </div>
        <b style={{ fontSize: 15 }}>{idea.title}</b>
        {idea.target_query && <span className="ae-sub" style={{ fontSize: 12.5 }}>Goes after the search: <b>“{idea.target_query}”</b></span>}
        {idea.why && <span style={{ fontSize: 13, lineHeight: 1.5 }}>{idea.why}</span>}
        {open && <div className="seo-idea-more">
          {!!(idea.outline || []).length && <div><b>Outline</b><ol>{idea.outline.map((h, i) => <li key={i}>{h}</li>)}</ol></div>}
          {idea.meta_title && <div><b>Page title</b><span>{idea.meta_title}</span></div>}
          {idea.meta_description && <div><b>Description</b><span>{idea.meta_description}</span></div>}
          {idea.link && <div><b>Suggested address</b><span className="ae-mono">{idea.link}</span></div>}
        </div>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="ae-btn sm" onClick={() => setOpen(o => !o)}>{open ? 'Hide outline' : 'Show outline & SEO details'}</button>
          {open && <button type="button" className="ae-btn sm" onClick={() => doCopy(ideaText(idea))}>Copy</button>}
          <button type="button" className="ae-btn sm primary" disabled={writing} onClick={write} data-testid="seo-write">
            {writing ? 'Writing the content…' : done.length ? 'Open the content' : 'Write the content'}</button>
        </div>
      </div>
      {shown && <SeoPageContent asset={shown} keyword={keyword} idea={idea} onClose={() => setShown(null)} />}
    </div>
  );
}

const ideaText = (i) => [i.title, i.format && `Format: ${i.format}`, i.target_query && `Search: ${i.target_query}`, i.why,
  (i.outline || []).length && `Outline:\n${i.outline.map((h, n) => `${n + 1}. ${h}`).join('\n')}`,
  i.meta_title && `Page title: ${i.meta_title}`, i.meta_description && `Description: ${i.meta_description}`, i.link && `Suggested address: ${i.link}`].filter(Boolean).join('\n');

const diffLabel = (d) => d < 30 ? ['Easy', '#047857', '#ecfdf5'] : d < 60 ? ['Moderate', '#92400e', '#fffbeb'] : ['Hard', '#b91c1c', '#fef2f2'];
const num = (n) => Number(n).toLocaleString();

/** Real Google figures for the keyword (monthly searches, difficulty, who ranks now, where the customer is). */
function RealData({ keyword, md, limited }) {
  if (!md || !md.source) return <div className="ae-note" data-testid="seo-nodata">Live Google numbers (searches, difficulty and who ranks now) are not available for this keyword yet. The strategy below is based on your website.</div>;
  const dl = md.difficulty != null ? diffLabel(md.difficulty) : null;
  const when = md.checked_at ? new Date(md.checked_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const Stat = ({ label, value, sub, tone }) => <div className="seo-stat" style={tone ? { background: tone[2] } : undefined}><span>{label}</span><b style={tone ? { color: tone[1] } : undefined}>{value}</b>{sub && <small>{sub}</small>}</div>;
  const mine = md.your_position ? (md.your_position <= 10 ? ['', '#047857', '#ecfdf5'] : ['', '#92400e', '#fffbeb']) : ['', '#b91c1c', '#fef2f2'];
  return (
    <div className="ae-col" style={{ gap: 14 }} data-testid="seo-realdata">
      <span className="ae-sub" style={{ fontSize: 12.5 }}>Real Google data{md.market ? ` · ${md.market}` : ''}{when ? ` · checked ${when}` : ''}</span>
      <div className="seo-stats">
        {md.monthly_searches != null && <Stat label="Searches per month" value={num(md.monthly_searches)} sub={`for “${keyword}”`} />}
        {dl && <Stat label="Difficulty" value={`${md.difficulty}/100`} sub={dl[0]} tone={dl} />}
        {md.competition && <Stat label="Advertiser competition" value={md.competition} sub={md.cpc != null ? `about $${md.cpc} per click` : ''} />}
        {md.your_site && <Stat label="Your site on Google" value={md.your_position ? `#${md.your_position}` : 'Not in top 20'} sub={md.your_site} tone={mine} />}
      </div>
      {!!(md.serp || []).length && <div className="ae-col" style={{ gap: 6 }}>
        <span style={{ fontSize: 13, fontWeight: 700 }}>Who ranks on Google right now</span>
        <div className="seo-serp">{md.serp.map(r => (
          <div key={r.position + r.url} className={'seo-serp-row' + (md.your_site && r.domain === md.your_site ? ' mine' : '')}>
            <span className="seo-n">{r.position}</span>
            <div className="ae-col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
              <a href={r.url} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 600, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.title || r.url}</a>
              <span className="ae-sub" style={{ fontSize: 12 }}>{r.domain} · {r.page_type}</span>
            </div>
            {md.your_site && r.domain === md.your_site && <span className="ae-cs-st done">You</span>}
          </div>))}</div>
      </div>}
      {!!(md.related || []).length && <div className="ae-col" style={{ gap: 6 }}>
        <span style={{ fontSize: 13, fontWeight: 700 }}>Related searches people really make</span>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{md.related.map(r => <Pill key={r.keyword} bg="#f3f4f8">{r.keyword} · {num(r.monthly_searches)}/mo{r.difficulty != null ? ` · ${r.difficulty}` : ''}</Pill>)}</div>
      </div>}
      <span className="ae-sub" style={{ fontSize: 11.5 }}>Source: Google Ads data and Google results through {md.source}. Difficulty is 0-100: how hard it is to reach page one.{limited ? ' The preview shows the first results only.' : ''}</span>
    </div>
  );
}

/** The whole strategy as plain text / a document for Copy all, Word and PDF. */
const strategyText = (kw, d) => [
  `Google SEO strategy for "${kw}"`,
  d.intent_note && `What people want: ${d.intent_note}`,
  (d.topics || []).length && `Topics to cover:\n${d.topics.map(x => `- ${x}`).join('\n')}`,
  (d.content || []).length && `Content to publish:\n\n${d.content.map((c, i) => `${i + 1}. ${ideaText(c)}`).join('\n\n')}`,
  (d.related_searches || []).length && `Related searches to win:\n${d.related_searches.map(x => `- ${x}`).join('\n')}`,
  (d.on_page || []).length && `On-page checklist:\n${d.on_page.map(x => `- ${x}`).join('\n')}`,
].filter(Boolean).join('\n\n');
const strategyDoc = (kw, d) => ({
  title: `Google SEO strategy: ${kw}`, type: 'SEO strategy', prompt: kw, intro: d.intent_note || '',
  sections: [
    (d.topics || []).length && { h: 'Topics your page must cover', p: d.topics.map(x => `- ${x}`).join('\n') },
    (d.content || []).length && { h: 'Content to publish', p: d.content.map((c, i) => `${i + 1}. ${ideaText(c)}`).join('\n\n') },
    (d.related_searches || []).length && { h: 'Related searches to win', p: d.related_searches.map(x => `- ${x}`).join('\n') },
    (d.on_page || []).length && { h: 'On-page checklist', p: d.on_page.map(x => `- ${x}`).join('\n') },
  ].filter(Boolean),
});

function Writing({ keyword }) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setStep(n => Math.min(n + 1, STEPS.length - 1)), 10000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="ae-col" role="status" aria-live="polite" style={{ alignItems: 'center', gap: 12, padding: '28px 8px', textAlign: 'center' }} data-testid="seo-working">
      <div className="ae-dots"><i /><i /><i /></div>
      <span style={{ fontSize: 16, fontWeight: 800 }}>Building your Google SEO strategy for “{keyword}”</span>
      <span className="ae-sub">This takes about a minute.</span>
      <div className="ae-bar ind" aria-hidden="true" style={{ width: '100%', maxWidth: 420 }}><i /></div>
      <ol className="ae-steps">
        {STEPS.map((x, n) => <li key={x} className={n < step ? 'done' : n === step ? 'now' : ''}><b>{n < step ? '✓' : n + 1}</b>{x}</li>)}
      </ol>
    </div>
  );
}

function AfterPublish() {
  return (
    <div className="ae-cs-next" data-testid="seo-after-publish">
      <h3>After you publish</h3>
      <ol>
        <li><span><b>Put it live.</b> Add each page at its suggested address and link to it from your menu or homepage so Google can find it.</span></li>
        <li><span><b>Tell Google.</b> In <a href={GOOGLE_SC} {...ext}>Google Search Console</a>, open URL Inspection, paste the page link and click “Request indexing”.</span></li>
        <li><span><b>Tell Bing.</b> In <a href={BING_WMT} {...ext}>Bing Webmaster Tools</a>, open URL Submission and paste the link.</span></li>
        <li><span><b>Give it time.</b> Rankings move slowly. Check your position here again after 4 to 8 weeks with “Refresh with live data”.</span></li>
      </ol>
      <p className="ae-cs-note">Google rankings depend on many things we do not control. This plan shows the content that gives your site the best chance, and does not promise a position.</p>
    </div>
  );
}

function HelpBox({ keyword }) {
  const { state } = useApp();
  const site = state.request.url || '';
  const body = `Hi,\n\nI would like your team to publish the pages from my Google SEO strategy for "${keyword}"${site ? ` on my website (${site})` : ''}.\n\nPlease let me know the time and the price.\n\nThanks`;
  const href = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Help publishing my SEO pages')}&body=${encodeURIComponent(body)}`;
  return (
    <div className="ae-cs-help" data-testid="seo-help">
      <div><b>Need help publishing these pages?</b><span>Our team can write, design and add them to your website. Contact us and we will share the time and price.</span></div>
      <a className="ae-btn" href={href}>Contact us</a>
    </div>
  );
}

function StrategyView({ keyword, data, working, onRefresh }) {
  const { toast } = useApp();
  const doCopy = useCopy();
  const it = INTENT[data.intent] || INTENT.informational;
  const pdf = () => { if (!exportPdf(strategyDoc(keyword, data))) toast({ type: 'info', message: 'Your browser blocked the print window. Allow pop-ups for this site and try again.' }); };
  const parts = [
    { title: 'Real Google data', body: <RealData keyword={keyword} md={data.market_data} limited={data.limited} /> },
    { title: 'What people want when they search this', copy: data.intent_note, body: <>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}><Pill bg={it[2]} fg={it[3]}>{it[0]} intent</Pill><span className="ae-sub" style={{ fontSize: 12.5 }}>{it[1]}</span></div>
      <p className="ae-cs-lead">{data.intent_note}</p></> },
    (data.topics || []).length > 0 && { title: 'Topics your page must cover', copy: data.topics.join('\n'), body: <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{data.topics.map(x => <Pill key={x} bg="#eef0ff" fg="#3730a3">{x}</Pill>)}</div> },
    (data.content || []).length > 0 && { title: 'Content to publish', copy: data.content.map((c, i) => `${i + 1}. ${ideaText(c)}`).join('\n\n'), plain: true, body: <div className="ae-col" style={{ gap: 10 }}>{data.content.map((c, i) => <Idea key={c.title} idea={c} keyword={keyword} n={i + 1} />)}</div> },
    (data.related_searches || []).length > 0 && { title: 'Related searches to win (long-tail)', copy: data.related_searches.join('\n'), body: <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{data.related_searches.map(x => <Pill key={x}>{x}</Pill>)}</div> },
    (data.on_page || []).length > 0 && { title: `On-page checklist for “${keyword}”`, copy: data.on_page.map(x => `- ${x}`).join('\n'), body: <ul className="seo-check">{data.on_page.map((x, i) => <li key={i}>{x}</li>)}</ul> },
  ].filter(Boolean);
  return (
    <div className="ae-cs-doc" data-testid="seo-strategy">
      <div className="ae-cs-strip">
        <span>Google SEO strategy for “{keyword}”</span>
        <div className="ae-cs-tools">
          <button type="button" className="ae-btn sm" disabled={working} onClick={onRefresh} data-testid="seo-refresh" title="Fetch today's Google numbers and rebuild the plan">{working ? 'Updating…' : '↻ Refresh with live data'}</button>
          <button type="button" className="ae-btn sm" onClick={() => doCopy(strategyText(keyword, data))}>Copy all</button>
          <button type="button" className="ae-btn sm" title="Opens in Word or Google Docs" onClick={() => exportWord(strategyDoc(keyword, data))}>⬇ Word</button>
          <button type="button" className="ae-btn sm" title="Choose “Save as PDF” in the print window" onClick={pdf}>⬇ PDF</button>
        </div>
      </div>
      {data.limited && <div className="ae-note">You see a short preview: one page idea. The full set of pages and articles, and writing them for you, are part of a paid plan.</div>}
      {parts.map((p, i) => (
        p.plain
          ? <div key={p.title} className="ae-cs-part"><div className="ae-cs-part-h"><h3>{String.fromCharCode(65 + i)}. {p.title}</h3>{p.copy && <button type="button" className="ae-cs-copy" onClick={() => doCopy(p.copy)}>Copy</button>}</div>{p.body}</div>
          : <Part key={p.title} letter={String.fromCharCode(65 + i)} title={p.title} copy={p.copy}>{p.body}</Part>
      ))}
      <AfterPublish />
      <HelpBox keyword={keyword} />
    </div>
  );
}

/** Google SEO strategy for the keyword the customer selected. Added next to the AI-answer strategy, which is unchanged. */
export function SeoStrategyBlock({ keyword }) {
  const { content, busy, loadSeoStrategy, peekSeoStrategy, loadSavedSeoPages, savedLoaded } = useAeo();
  const data = content.seo[keyword];
  const working = !!busy['seo|' + keyword];
  useEffect(() => { if (keyword && savedLoaded && !data) peekSeoStrategy(keyword); if (keyword && savedLoaded) loadSavedSeoPages(keyword); /* eslint-disable-next-line */ }, [keyword, savedLoaded]);
  if (!keyword) return null;
  return (
    <section className="ae-card" style={{ padding: 24 }}>
      {data ? <StrategyView keyword={keyword} data={data} working={working} onRefresh={() => loadSeoStrategy(keyword, true)} />
        : working ? <Writing keyword={keyword} />
        : <div className="ae-cs-start" data-testid="seo-start">
            <span className="ae-eyebrow p">Google SEO strategy</span>
            <h2 className="lg" style={{ margin: 0 }}>Rank higher on Google for “{keyword}”</h2>
            <p className="ae-sub" style={{ fontSize: 14 }}>We work out what people want when they search this keyword, check the live Google numbers, and give you the pages and articles to publish, with titles and outlines. Then we can write and design the pages for you.</p>
            <div className="ae-cs-go">
              <button type="button" className="ae-btn primary" onClick={() => loadSeoStrategy(keyword)} data-testid="seo-generate">Generate Google SEO strategy</button>
              <span className="ae-note">Created once for each keyword. Refresh it any time for today’s Google numbers.</span>
            </div>
          </div>}
    </section>
  );
}

/** Its own page: pick a keyword (from your website, or type one) and get the Google SEO strategy for that keyword. */
export function SeoStrategyPage() {
  const { siteKeywords, saved, content } = useAeo();
  const { state, toast, setPage } = useApp();
  const [site, setSite] = useState(null);            // keywords read from the website; null = loading
  const [own, setOwn] = useState([]);                // keywords typed on this page
  const [typed, setTyped] = useState('');
  const [active, setActive] = useState('');
  const url = state.request.url;
  useEffect(() => {
    if (!url) { setSite([]); return; }
    let live = true;
    siteKeywords().then(d => { if (live) setSite(d?.keywords || []); }).catch(() => { if (live) setSite([]); });
    return () => { live = false; };
    // eslint-disable-next-line
  }, [url]);
  const list = useMemo(() => {
    const seen = new Set(), out = [];
    [...own, ...(site || []), ...((saved && saved.calendar_keywords) || [])].forEach(k => { const t = String(k || '').trim(); if (t && !seen.has(kwKey(t))) { seen.add(kwKey(t)); out.push(t); } });
    return out;
  }, [own, site, saved]);
  const current = list.includes(active) ? active : list[0] || '';
  const add = () => {
    const t = typed.replace(/\s+/g, ' ').trim();
    if (t.length < 2) { toast({ type: 'info', message: 'Type a keyword of at least 2 characters.' }); return; }
    setOwn(o => [t, ...o.filter(x => kwKey(x) !== kwKey(t))]); setActive(t); setTyped('');
  };
  return (
    <div className="ae-col" style={{ gap: 18 }} data-testid="seo-page">
      <section className="ae-card" style={{ gap: 12 }}>
        <div className="ae-col" style={{ gap: 4 }}>
          <span className="ae-eyebrow p">Target keywords</span>
          <h2 className="lg" style={{ margin: 0 }}>Choose a keyword to build its Google SEO strategy</h2>
          <span className="ae-sub">Pick one keyword from the list at a time, or type your own. For each one you get the search intent, live Google data, and the pages and articles to publish.</span>
        </div>
        {site === null && <div className="ae-dots"><i /><i /><i /></div>}
        {!!list.length && <div className="seo-kw-pick" data-testid="seo-keywords">
          <label htmlFor="seo-kw-select" className="seo-kw-label">Keyword</label>
          <select id="seo-kw-select" className="ae-input seo-kw-select" value={current} onChange={e => setActive(e.target.value)} data-testid="seo-kw-select">
            {list.map(k => <option key={k} value={k}>{k}{content.seo && content.seo[k] ? '' : ''}</option>)}
          </select>
          <span className={`ae-cs-st ${content.seo && content.seo[current] ? 'done' : ''}`}>{content.seo && content.seo[current] ? '✓ Strategy ready' : 'Not created yet'}</span>
        </div>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input className="ae-input" style={{ flex: '1 1 260px', minWidth: 0 }} value={typed} maxLength={120} placeholder="Type your own keyword, e.g. office removals singapore" aria-label="Your own keyword"
            onChange={e => setTyped(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} data-testid="seo-input" />
          <button type="button" className="ae-btn" onClick={add} data-testid="seo-add">Use this keyword</button>
        </div>
      </section>
      {current ? <SeoStrategyBlock keyword={current} />
        : site !== null && <section className="ae-card" style={{ padding: 24 }}><span className="ae-sub">{url ? 'We could not read keywords from your website yet. Type a keyword above to start.' : 'Add your company website in your profile so we can suggest keywords, or type a keyword above to start.'}</span></section>}
    </div>
  );
}
