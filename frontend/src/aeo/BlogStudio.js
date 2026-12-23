import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { aeoApi } from '../api/aeoApi';
import { useApp } from '../context/AppContext';
import { useAeo } from './AeoContext';
import { exportMarkdown, exportPdf, exportWord } from './blogExport';
import { BLOG_TAG, hkey, CONTENT_LANGUAGES, getSavedLanguage, saveLanguage } from './utils';

/* Blog Topics: pick one target prompt, then see everything for it in one place — its blog topics on the left,
   the chosen blog on the right (read, edit, download, approve). */

const keyOf = (p) => String(p || '').trim().toLowerCase();
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** The lengths a customer can choose: the blog is written to be at least this many words. */
export const BLOG_LENGTHS = [1000, 1500, 1500, 2000, 2500, 3000, 3500];
const readMins = (words) => Math.max(1, Math.ceil((words || 1000) / 230));
const draftKey = (prompt, title) => `${prompt}|${title}`;
const PLAN_NAME = { starter: 'Starter', growth: 'Growth', scale: 'Scale', agency: 'Agency' };
const fmtDay = (iso) => {
  const d = new Date(`${iso}T00:00:00`);
  return isNaN(d) ? 'next month' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};
const allowText = (a) => `${PLAN_NAME[a.plan] || 'Your'} plan: ${a.limit} blogs a ${a.period || 'month'} · ${a.used} of ${a.limit} written this ${a.period || 'month'} · resets ${fmtDay(a.resets_on)}`;
const ORIGIN_NOTE = {
  pending: 'Team review requested. Our team will check and edit this blog for you.',
  verified: 'Checked and finalised by our team.',
  edited: 'Written or edited by our team.',
  ai: 'Written by AI from your website. Give it a quick read before publishing.',
};

/** The topics for one prompt: the AI's topics, blogs our team added, and any blog already written for a topic the customer typed in earlier. */
function topicsFor(prompt, data, saved, team) {
  if (!data) return null;
  const list = [...(data.blog_topics || [])];
  const have = new Set(list.map(b => keyOf(b.title)));
  (saved.custom_blog_topics || []).forEach(x => {
    if (x.prompt !== prompt || have.has(keyOf(x.title))) return;
    const st = saved.blog_state[hkey('blog', prompt, x.title)] || {};
    if (st.drafted || st.team) { list.push({ type: x.type || 'Blog', title: x.title, words: 1000, mine: true }); have.add(keyOf(x.title)); }
  });
  const byTeam = new Map((team.blogs || []).filter(b => b.prompt === prompt).map(b => [keyOf(b.title), b.team === 'verified' ? 'verified' : 'edited']));
  return list.map(b => {
    const k = hkey('blog', prompt, b.title);
    const st = saved.blog_state[k] || {};
    const origin = st.team === 'verified' ? 'verified' : st.team === 'edited' ? 'edited' : st.pending ? 'pending'
      : st.drafted ? 'ai' : byTeam.get(keyOf(b.title)) || 'idea';
    return { ...b, words: (st.drafted && st.words) || b.words || 1000, k, origin, written: origin !== 'idea', approved: !!st.approved };
  });
}

function statusOf(topics, loading) {
  if (!topics) return loading ? ['Loading topics…', ''] : ['No topics yet', 'muted'];
  const n = topics.length;
  const written = topics.filter(b => b.written).length;
  const approved = topics.filter(b => b.approved).length;
  if (!n) return ['No topics yet', 'muted'];
  if (approved === n) return ['All approved', 'good'];
  if (!written) return [`${plural(n, 'topic')} · none written`, ''];
  return [`${written} of ${n} written`, written === n ? 'good' : ''];
}

/* ── Prompt picker: a dropdown that shows each prompt's progress ── */
function PromptSelect({ list, active, onPick, statuses }) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const wrap = useRef(null);
  const listRef = useRef(null);
  const idx = Math.max(0, list.indexOf(active));
  const [label, cls] = statuses[active] || ['', ''];

  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (wrap.current && !wrap.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  useEffect(() => {
    if (open) listRef.current?.querySelector(`[data-i="${hi}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, hi]);

  const show = () => { setHi(idx); setOpen(true); };
  const choose = (i) => { onPick(i); setOpen(false); };
  const onKey = (e) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); show(); }
      return;
    }
    if (e.key === 'Escape' || e.key === 'Tab') { setOpen(false); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi(h => Math.min(list.length - 1, h + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(0, h - 1)); }
    else if (e.key === 'Home') { e.preventDefault(); setHi(0); }
    else if (e.key === 'End') { e.preventDefault(); setHi(list.length - 1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(hi); }
  };

  return (
    <div className="ae-bs-select" ref={wrap}>
      <button type="button" role="combobox" className={`ae-bs-trigger ${open ? 'open' : ''}`} aria-haspopup="listbox" aria-expanded={open}
        aria-controls="ae-bs-prompts" aria-activedescendant={open ? `ae-bs-opt-${hi}` : undefined}
        onClick={() => (open ? setOpen(false) : show())} onKeyDown={onKey} data-testid="blog-prompt-select">
        <span className="n">{idx + 1}</span>
        <span className="tx"><small>Prompt {idx + 1} of {list.length}</small>{active}</span>
        {label && <span className={`ae-bs-chip ${cls}`}>{label}</span>}
        <svg className="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open && (
        <ul className="ae-bs-pop" role="listbox" id="ae-bs-prompts" ref={listRef} aria-label="Your target prompts">
          {list.map((p, i) => {
            const [l, c] = statuses[p] || ['', ''];
            return (
              <li key={p} id={`ae-bs-opt-${i}`} data-i={i} role="option" aria-selected={p === active}
                className={`ae-bs-opt ${i === hi ? 'hi' : ''} ${p === active ? 'on' : ''}`}
                onMouseEnter={() => setHi(i)} onMouseDown={e => e.preventDefault()} onClick={() => choose(i)}>
                <span className="n">{i + 1}</span>
                <span className="tx">{p}</span>
                {l && <span className={`ae-bs-chip ${c}`}>{l}</span>}
                <span className="ck" aria-hidden="true">{p === active ? '✓' : ''}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ── One topic in the left list, with its progress: Topic → Written → Approved ── */
function TopicCard({ b, on, busy, onClick }) {
  const step = b.approved ? 2 : b.written ? 1 : 0;
  const state = busy ? 'Writing…' : b.approved ? 'Approved' : b.origin === 'pending' ? 'In team review'
    : b.origin === 'verified' ? 'Verified by our team' : b.origin === 'edited' ? 'Edited by our team' : b.written ? 'Ready to review' : 'Not written yet';
  return (
    <button type="button" className={`ae-bs-topic ${on ? 'on' : ''}`} aria-pressed={on} onClick={onClick} data-testid="blog-topic">
      <span className="ae-bs-type">{b.type}{b.mine && <span className="ae-bs-mine">Your topic</span>}</span>
      <span className="ae-bs-title">{b.title}</span>
      <span className="ae-bs-meta">{b.words.toLocaleString()} words · {readMins(b.words)} min read</span>
      <span className="ae-bs-track" aria-label={`Progress: ${state}`}>
        {['Topic', 'Written', 'Approved'].map((s, i) => <i key={s} className={i <= step ? 'on' : ''} />)}
        <em className={busy ? 'busy' : step === 2 ? 'good' : ''}>{state}</em>
      </span>
    </button>
  );
}

function Working({ title, text }) {
  return (
    <div className="ae-bs-working" role="status" aria-live="polite">
      <div className="ae-dots"><i /><i /><i /></div>
      <b>{title}</b>
      <span className="ae-sub">{text}</span>
      <div className="ae-bar ind" aria-hidden="true" style={{ width: '100%', maxWidth: 360 }}><i /></div>
    </div>
  );
}

const paras = (text) => String(text || '').split(/\n{2,}/).filter(x => x.trim());

/* ── The chosen blog, read in place: edit, download, request review, approve ── */
function BlogDoc({ b, draft, prompt, onSave, onApprove, onRequest }) {
  const { toast } = useApp();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [intro, setIntro] = useState('');
  const [secs, setSecs] = useState([]);
  useEffect(() => { setEditing(false); }, [b.k]);
  const tag = BLOG_TAG[b.origin] || BLOG_TAG.ai;
  const doc = { title: b.title, type: b.type, prompt, intro: draft.intro, sections: draft.sections };
  const startEdit = () => { setIntro(draft.intro || ''); setSecs((draft.sections || []).map(x => ({ h: x.h, p: x.p }))); setEditing(true); };
  const setSec = (i, k, v) => setSecs(l => l.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const save = async () => {
    setSaving(true);
    const ok = await onSave({ intro, sections: secs });
    setSaving(false);
    if (ok) { setEditing(false); toast({ type: 'success', message: 'Your changes are saved.' }); }
  };
  const pdf = () => { if (!exportPdf(doc)) toast({ type: 'info', message: 'Your browser blocked the print window. Allow pop-ups for this site and try again.' }); };

  return (
    <article className="ae-bs-doc" data-testid="blog-doc">
      <header className="ae-bs-doc-bar">
        <div className="ae-bs-pills">
          <span className="ae-pill" style={{ background: tag[1], color: tag[2] }}>{tag[0]}</span>
          {b.approved && <span className="ae-pill" style={{ background: '#10b981', color: '#fff' }}>Approved</span>}
        </div>
        {!editing && (
          <div className="ae-bs-tools">
            <button type="button" className="ae-btn sm" onClick={startEdit}>✎ Edit</button>
            <button type="button" className="ae-btn sm" title="Opens in Word or Google Docs" onClick={() => exportWord(doc)}>⬇ Word</button>
            <button type="button" className="ae-btn sm" onClick={() => exportMarkdown(doc)}>⬇ Markdown</button>
            <button type="button" className="ae-btn sm" title="Choose “Save as PDF” in the print window" onClick={pdf}>⬇ PDF</button>
          </div>
        )}
      </header>
      <div className="ae-bs-body">
        <span className="ae-bs-type">{b.type}</span>
        <h2>{b.title}</h2>
        <span className="ae-bs-meta">{b.words.toLocaleString()} words · {readMins(b.words)} min read · answers “{prompt}”</span>
        {!editing && <>
          {paras(draft.intro).map((x, i) => <p key={i} className="lead">{x}</p>)}
          {(draft.sections || []).map((s, i) => (
            <section key={i}><h3>{s.h}</h3>{paras(s.p).map((x, j) => <p key={j}>{x}</p>)}</section>
          ))}
        </>}
        {editing && <div className="ae-col" style={{ gap: 12 }}>
          <label className="ae-col" style={{ gap: 6 }}><span className="ae-eyebrow">Introduction</span>
            <textarea className="ae-input" rows={4} value={intro} onChange={e => setIntro(e.target.value)} style={{ lineHeight: 1.6, resize: 'vertical' }} /></label>
          {secs.map((x, i) => (
            <div key={i} className="ae-col" style={{ gap: 6, padding: 12, border: '1px solid var(--ae-line)', borderRadius: 12 }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <input className="ae-input" style={{ flex: 1, fontWeight: 700 }} value={x.h} placeholder="Section heading" maxLength={200} aria-label={`Section ${i + 1} heading`} onChange={e => setSec(i, 'h', e.target.value)} />
                <button type="button" className="ae-btn sm" onClick={() => setSecs(l => l.filter((_, j) => j !== i))}>Remove</button>
              </div>
              <textarea className="ae-input" rows={6} value={x.p} placeholder="Write this section…" aria-label={`Section ${i + 1} text`} onChange={e => setSec(i, 'p', e.target.value)} style={{ lineHeight: 1.6, resize: 'vertical' }} />
            </div>
          ))}
          <div><button type="button" className="ae-btn sm" onClick={() => setSecs(l => [...l, { h: '', p: '' }])}>+ Add section</button></div>
        </div>}
      </div>
      <footer className="ae-bs-doc-f">
        <span className="ae-note">{ORIGIN_NOTE[b.origin] || ORIGIN_NOTE.ai}</span>
        <div className="ae-bs-tools">
          {editing ? <>
            <button type="button" className="ae-btn" disabled={saving} onClick={() => setEditing(false)}>Cancel</button>
            <button type="button" className="ae-btn primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save changes'}</button>
          </> : <>
            {b.origin === 'ai' && !b.approved && <button type="button" className="ae-btn" onClick={onRequest}>Request team review</button>}
            <button type="button" className={`ae-btn ae-bs-approve ${b.approved ? 'done' : ''}`} onClick={onApprove}>{b.approved ? 'Approved ✓' : 'Approve blog'}</button>
          </>}
        </div>
      </footer>
    </article>
  );
}

/* ── A topic that has no blog yet ── */
function WritePanel({ b, prompt, limited, busy, onWrite, allow }) {
  const { requirePayment } = useApp();
  const [lang, setLangState] = useState(getSavedLanguage);
  const setLang = (v) => { setLangState(v); saveLanguage(v); };
  const [len, setLen] = useState(() => BLOG_LENGTHS.reduce((best, n) => (Math.abs(n - (b.words || 1200)) < Math.abs(best - (b.words || 1200)) ? n : best), 1200));
  useEffect(() => { setLen(BLOG_LENGTHS.reduce((best, n) => (Math.abs(n - (b.words || 1200)) < Math.abs(best - (b.words || 1200)) ? n : best), 1200)); }, [b.k]); // eslint-disable-line
  if (busy) return <Working title={`Writing “${b.title}”`} text="A complete, ready-to-publish blog. This takes about a minute." />;
  // Subscribers get a set number of blogs a week or a month, by plan; every new blog uses one.
  const full = !!allow && !allow.can_write_new;
  return (
    <div className="ae-bs-write" data-testid="blog-write">
      <span className="ae-bs-type">{b.type}</span>
      <h2>{b.title}</h2>
      <span className="ae-bs-meta">At least {len.toLocaleString()} words · {readMins(len)} min read</span>
      <p>We write the complete blog for this topic, ready to publish: an opening that answers “{prompt}”, clear sections and a closing call to action, using what your website says about you.</p>
      {limited ? (
        <div className="ae-cs-lock">
          <span>Blog topics are free. Writing the full blog is part of a paid plan.</span>
          <button type="button" className="ae-btn primary" onClick={() => requirePayment('aeoBlog')}>See plans</button>
        </div>
      ) : full ? (
        <div className="ae-cs-lock" data-testid="blog-limit">
          <span>{allow.plan === 'starter'
            ? `Your Starter plan includes ${allow.limit} blogs a month, and they are all written. Upgrade to Growth for 2 a week, or write more from ${fmtDay(allow.resets_on)}.`
            : `You have written the ${allow.limit} blogs your plan includes this ${allow.period || 'month'}. You can write more from ${fmtDay(allow.resets_on)}.`}</span>
          {allow.plan === 'starter' && <button type="button" className="ae-btn primary" onClick={() => requirePayment('aeoBlog')}>See plans</button>}
        </div>
      ) : (
        <div className="ae-bs-tools" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span className="ae-note">Minimum length</span>
            <select className="ae-input" style={{ width: 'auto' }} value={len} onChange={e => setLen(Number(e.target.value))} aria-label="Minimum blog length in words" data-testid="blog-length">
              {BLOG_LENGTHS.map(n => <option key={n} value={n}>{n.toLocaleString()} words (about {readMins(n)} min read)</option>)}
            </select>
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span className="ae-note">Language</span>
            <select className="ae-input" style={{ width: 'auto' }} value={lang} onChange={e => setLang(e.target.value)} aria-label="Language of the blog" data-testid="blog-language">
              {CONTENT_LANGUAGES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
            </select>
          </label>
          <button type="button" className="ae-btn primary" onClick={() => onWrite(len, lang)} data-testid="write-blog">Write this blog</button>
          {allow && <span className="ae-note">{`This uses 1 of your ${allow.limit} blogs for this ${allow.period || 'month'} (${allow.used} written, ${allow.left} left).`}</span>}
        </div>
      )}
    </div>
  );
}

export function BlogStudio({ t }) {
  const { content, busy, saved, savedLoaded, team, loadStrategy, loadBlogDraft, openBlogDraft, editBlog, setBlogState } = useAeo();
  const { toast } = useApp();
  const [selTitle, setSelTitle] = useState({});
  const [openFailed, setOpenFailed] = useState({});
  const [allow, setAllow] = useState(null);
  const loadAllow = useCallback(() => aeoApi.blogAllowance().then(a => setAllow(a || null)).catch(() => {}), []);
  useEffect(() => { loadAllow(); }, [loadAllow]);
  const readerRef = useRef(null);
  const prompt = t.active;

  // A prompt whose topics were made before (by the customer or our team) reloads them for free from the saved copy.
  const known = (p) => !!(saved.blog_state[hkey('gen', 'strategy', p)] || {}).drafted || team.strategy.includes(p) || team.blogs.some(b => b.prompt === p);
  const tried = useRef(new Set());
  useEffect(() => {
    if (!savedLoaded) return;
    const queue = t.list.filter(p => !content.strategy[p] && known(p) && !tried.current.has(p));
    queue.forEach(p => tried.current.add(p));
    const worker = async () => { while (queue.length) { await loadStrategy(queue.shift()); } };
    Promise.all([worker(), worker()]);
  }, [t.list, savedLoaded, team]); // eslint-disable-line

  const topicsBy = useMemo(() => Object.fromEntries(t.list.map(p => [p, topicsFor(p, content.strategy[p], saved, team)])), [t.list, content.strategy, saved, team]);
  // Still loading = being fetched now, or saved topics that have not been asked for yet. A failed load falls back to "Find blog topics".
  const loadingTopics = (p) => !!busy['strategy|' + p] || (known(p) && !tried.current.has(p));
  const statuses = useMemo(() => Object.fromEntries(t.list.map(p => [p, statusOf(topicsBy[p], loadingTopics(p))])), [topicsBy, busy, t.list]); // eslint-disable-line

  const data = content.strategy[prompt];
  const topics = topicsBy[prompt];
  const hasTopics = !!topics && topics.length > 0;
  const findingTopics = !savedLoaded || loadingTopics(prompt);
  const sel = topics && (topics.find(b => b.title === selTitle[prompt]) || topics[0]);
  const selBusy = sel && !!busy['blog|' + draftKey(prompt, sel.title)];
  const draft = sel && content.blog[draftKey(prompt, sel.title)];

  // Written blogs open by themselves (the chosen one first) so they can be read and downloaded. This only opens saved
  // blogs: it never writes, or charges for, a new one.
  const openKey = (topics || []).filter(b => b.written).map(b => b.k).join(',');
  useEffect(() => {
    if (!topics) return;
    const queue = [sel, ...topics].filter((b, i, l) => b && b.written && l.indexOf(b) === i
      && !content.blog[draftKey(prompt, b.title)] && !openFailed[draftKey(prompt, b.title)]);
    let live = true;
    (async () => {
      for (const b of queue) {
        if (!live) return;
        const d = await openBlogDraft(prompt, b);
        if (d === null) setOpenFailed(m => ({ ...m, [draftKey(prompt, b.title)]: true }));   // false = already opening
      }
    })();
    return () => { live = false; };
  }, [prompt, openKey, sel?.k, openFailed]); // eslint-disable-line
  const retryOpen = (b) => setOpenFailed(m => { const n = { ...m }; delete n[draftKey(prompt, b.title)]; return n; });
  const opening = sel && !!busy['open|' + draftKey(prompt, sel.title)];
  const openFail = sel && !!openFailed[draftKey(prompt, sel.title)];

  const totals = useMemo(() => {
    const all = Object.values(topicsBy).filter(Boolean).flat();
    return { written: all.filter(b => b.written).length, approved: all.filter(b => b.approved).length };
  }, [topicsBy]);

  const findTopics = async () => {
    const d = await loadStrategy(prompt, !!data);   // saved topics come back free; a saved result without topics is made again
    if (d) setBlogState(hkey('gen', 'strategy', prompt), { drafted: true });
  };
  const write = async (b, len, language) => {
    if (data?.limited) return null;
    const words = len || b.words || 1200;
    const d = await loadBlogDraft(prompt, { ...b, words, language: language || getSavedLanguage() });
    if (d) { setBlogState(b.k, { drafted: true, words }); loadAllow(); }
    return d;
  };
  const pickTopic = (b) => {
    setSelTitle(m => ({ ...m, [prompt]: b.title }));
    if (window.matchMedia('(max-width: 900px)').matches) setTimeout(() => readerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };
  const writtenHere = (topics || []).filter(b => b.written).map(b => content.blog[draftKey(prompt, b.title)]).filter(d => d && d.sections);
  const exportAll = (fn) => {
    if (fn === exportPdf) { if (!exportPdf(writtenHere)) toast({ type: 'info', message: 'Your browser blocked the print window. Allow pop-ups for this site and try again.' }); }
    else fn(writtenHere, 'blogs');
  };

  return (
    <div className="ae-col" style={{ gap: 18 }}>
      <section className="ae-card ae-bs-head">
        <div className="ae-row" style={{ alignItems: 'flex-start', gap: 12 }}>
          <div className="ae-col" style={{ gap: 4, minWidth: 0, flex: 1 }}>
            <span className="ae-eyebrow p">Blog topics</span>
            <h2 className="lg" style={{ margin: 0 }}>Blogs that answer your prompts</h2>
            <span className="ae-sub">{t.hasSelection ? 'Pick one of your prompts to see its blog topics and the blogs written for it.' : `You have not selected prompts yet, so we show your top ${t.list.length}. Pick one to see its blogs.`}</span>
          </div>
          <button type="button" className="ae-btn" onClick={() => { t.setPage('aeoPrompts'); window.scrollTo(0, 0); }}>Change prompts</button>
        </div>
        <PromptSelect list={t.list} active={prompt} statuses={statuses} onPick={(i) => t.setIdx(i)} />
        <span className="ae-note">{plural(t.list.length, 'prompt')} · {plural(totals.written, 'blog')} written · {totals.approved} approved</span>
        {allow && <span className="ae-note" data-testid="blog-allowance">{allowText(allow)}</span>}
      </section>

      <section className="ae-card ae-bs-work">
        {!hasTopics ? (
          findingTopics
            ? <Working title="Finding blog topics" text="Matching topics to what people ask AI tools about this…" />
            : (
              <div className="ae-bs-empty" data-testid="blog-empty">
                <span className="ae-bs-empty-i" aria-hidden="true">✍</span>
                <h2>No blog topics for this prompt yet</h2>
                <p>We suggest blog topics that answer “{prompt}”, matched to your website. Then write each blog with one click.</p>
                <button type="button" className="ae-btn primary" onClick={findTopics} data-testid="find-topics">Find blog topics</button>
              </div>
            )
        ) : (
          <>
            <div className="ae-bs-work-h">
              <div className="ae-col" style={{ gap: 2, minWidth: 0 }}>
                <span className="ae-eyebrow p">Blogs for this prompt</span>
                <b className="ae-bs-q">“{prompt}”</b>
              </div>
              <div className="ae-bs-tools">
                {writtenHere.length > 0 && <>
                  <span className="ae-note">Download all {writtenHere.length}:</span>
                  <button type="button" className="ae-btn sm" onClick={() => exportAll(exportWord)}>Word</button>
                  <button type="button" className="ae-btn sm" onClick={() => exportAll(exportMarkdown)}>Markdown</button>
                  <button type="button" className="ae-btn sm" onClick={() => exportAll(exportPdf)}>PDF</button>
                </>}
              </div>
            </div>
            <div className="ae-bs-grid">
              <div className="ae-bs-list" aria-label="Blog topics">
                <span className="ae-bs-list-h">{plural(topics.length, 'topic')}</span>
                {topics.map(b => <TopicCard key={b.k} b={b} on={sel && sel.k === b.k} busy={!!busy['blog|' + draftKey(prompt, b.title)]} onClick={() => pickTopic(b)} />)}
              </div>
              <div className="ae-bs-reader" ref={readerRef}>
                {sel && (sel.written
                  ? (draft ? <BlogDoc b={sel} draft={draft} prompt={prompt} onSave={(f) => editBlog(prompt, sel.title, f)}
                      onApprove={() => setBlogState(sel.k, { approved: !sel.approved })} onRequest={() => setBlogState(sel.k, { pending: true })} />
                    : openFail && !opening ? (
                      <div className="ae-bs-write" data-testid="blog-open-failed">
                        <h2>{sel.title}</h2>
                        <p>We could not open this blog right now. Please try again. If it still does not open, it may have been removed, and you can write it again.</p>
                        <div className="ae-bs-tools">
                          <button type="button" className="ae-btn primary" onClick={() => retryOpen(sel)}>Try again</button>
                          {!data?.limited && <button type="button" className="ae-btn" disabled={selBusy} onClick={() => write(sel)}>{selBusy ? 'Writing…' : 'Write it again'}</button>}
                        </div>
                      </div>
                    ) : <Working title="Opening your blog" text="One moment…" />)
                  : <WritePanel b={sel} prompt={prompt} limited={!!data?.limited} busy={selBusy} onWrite={(len, language) => write(sel, len, language)} allow={allow} />)}
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
