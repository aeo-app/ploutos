import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useAeo } from './AeoContext';
import { exportPdf, exportWord } from './blogExport';

/* Content Strategy: the target prompts, one "Generate content" button, and the content for the chosen prompt
   laid out as ready-to-copy parts (address, meta, page text, FAQ). */

const SUPPORT_EMAIL = 'Support@aeo-app.ai';
const STEPS = ['Reading your website', 'Writing the content for this question', 'Adding the meta title, description and FAQ'];
const PLAN_NAME = { free: 'Free plan', starter_pass: 'Starter Pass', starter: 'Starter plan', growth: 'Growth plan', scale: 'Scale plan' };

const keyOf = (p) => String(p || '').trim().toLowerCase();
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const fmtDay = (iso) => {
  const d = new Date(`${iso}T00:00:00`);
  return isNaN(d) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

function allowanceText(a) {
  const name = PLAN_NAME[a.plan] || 'Your plan';
  if (a.period === 'month') {
    return `${name}: content for ${plural(a.limit, 'prompt')} a month · ${a.used} of ${a.limit} used this month${a.resets_on ? ` · resets ${fmtDay(a.resets_on)}` : ''}`;
  }
  // Someone who moved here from a bigger plan has already made more than this one includes.
  return `${name}: content for ${plural(a.limit, 'prompt')} · ${Math.min(a.used, a.limit)} of ${a.limit} used`;
}

function leftText(a) {
  if (a.plan === 'free') return 'Your free plan includes content for 1 prompt.';
  if (a.period === 'month') return `${a.left} left this month.`;
  return `You can create content for ${plural(a.left, 'more prompt')}.`;
}

function lockedText(a) {
  if (a.plan === 'free') return 'Your free plan includes content for 1 prompt, and you have used it. Choose a plan to create content for more prompts.';
  if (a.plan === 'starter_pass') return `Your Starter Pass includes content for ${a.limit} prompts, and they are all used. Choose a plan to create more.`;
  if (a.plan === 'starter') return `Your Starter plan includes content for ${a.limit} prompts a month. Upgrade to Growth for 15 a month, or create more from ${fmtDay(a.resets_on)}.`;
  return `You have used this month's content for ${a.limit} prompts. You can create more from ${fmtDay(a.resets_on)}.`;
}

const addressOf = (c) => c.link || (c.slug ? `/${c.slug}` : '');
const pageText = (c) => [c.headline, c.answer, ...(c.sections || []).map(s => `${s.h}\n\n${s.p}`)].filter(Boolean).join('\n\n');
const faqText = (c) => (c.faqs || []).map(f => `${f.q}\n${f.a}`).join('\n\n');
const allText = (c) => [
  addressOf(c) && `Suggested page address: ${addressOf(c)}`,
  c.meta_title && `Meta title: ${c.meta_title}`,
  c.meta_description && `Meta description: ${c.meta_description}`,
  pageText(c),
  c.faqs?.length ? `FAQ\n\n${faqText(c)}` : '',
].filter(Boolean).join('\n\n');

/** The same content as a document for Word / PDF: the text first, the website settings at the end. */
const asDoc = (c) => ({
  title: c.headline || c.prompt, type: 'Website content', prompt: c.prompt, intro: c.answer,
  sections: [
    ...(c.sections || []),
    ...(c.faqs?.length ? [{ h: 'FAQ', p: faqText(c) }] : []),
    { h: 'Suggested page address', p: addressOf(c) },
    { h: 'Meta title', p: c.meta_title },
    { h: 'Meta description', p: c.meta_description },
  ].filter(s => s.p),
});

function Paras({ text }) {
  return String(text || '').split(/\n{2,}/).filter(x => x.trim()).map((x, i) => (
    <p key={i}>{x.split('\n').map((line, j) => <React.Fragment key={j}>{j > 0 && <br />}{line}</React.Fragment>)}</p>
  ));
}

export function useCopy() {
  const { toast } = useApp();
  return async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ type: 'success', message: 'Copied.' });
    } catch (_) {
      toast({ type: 'info', message: 'Your browser blocked copying. Select the text and copy it instead.' });
    }
  };
}

export function Part({ letter, title, copy, children }) {
  const doCopy = useCopy();
  return (
    <div className="ae-cs-part">
      <div className="ae-cs-part-h">
        <h3>{letter}. {title}</h3>
        {copy && <button type="button" className="ae-cs-copy" onClick={() => doCopy(copy)}>Copy</button>}
      </div>
      <div className="ae-cs-box">{children}</div>
    </div>
  );
}

function Field({ label, value, limit }) {
  const doCopy = useCopy();
  return (
    <div className="ae-cs-field">
      <div className="ae-cs-field-h">
        <span>{label}{limit ? ` · ${value.length} characters` : ''}</span>
        <button type="button" className="ae-cs-copy" onClick={() => doCopy(value)}>Copy</button>
      </div>
      <div>{value}</div>
    </div>
  );
}

function HelpBox({ prompt }) {
  const { state } = useApp();
  const site = state.request.url || '';
  const body = `Hi,\n\nI would like your team to add the content for "${prompt}" to my website${site ? ` (${site})` : ''}.\n\nPlease let me know the time and the price.\n\nThanks`;
  const href = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Help adding content to my website')}&body=${encodeURIComponent(body)}`;
  return (
    <div className="ae-cs-help" data-testid="content-help">
      <div>
        <b>Need help adding this to your website?</b>
        <span>Our team can add it for you. Contact us and we will share the time and price.</span>
      </div>
      <a className="ae-btn" href={href}>Contact us</a>
    </div>
  );
}

const GOOGLE_SC = 'https://search.google.com/search-console';
const BING_WMT = 'https://www.bing.com/webmasters';
const ext = { target: '_blank', rel: 'noreferrer' };

/** What to do once the content is on the website, so search engines (and the AI tools that use them) find it. */
function AfterPublish() {
  return (
    <div className="ae-cs-next" data-testid="after-publish">
      <h3>After you publish</h3>
      <ol>
        <li><span><b>Put it live.</b> Add it at the suggested page address, or to your existing page about this, and link to it from your menu or homepage so search engines can find it.</span></li>
        <li><span><b>Tell Google.</b> In <a href={GOOGLE_SC} {...ext}>Google Search Console</a>, open URL Inspection, paste the page link and click “Request indexing”.</span></li>
        <li><span><b>Tell Bing.</b> In <a href={BING_WMT} {...ext}>Bing Webmaster Tools</a>, open URL Submission and paste the link. ChatGPT’s web search partly relies on Bing, so this matters. If you use Google Search Console, Bing lets you import your site in one click.</span></li>
        <li><span><b>Give it 2 to 4 weeks.</b> Your next analysis shows whether AI tools have started mentioning you for this question.</span></li>
      </ol>
      <p className="ae-cs-note">Haven’t set up Search Console or Bing Webmaster Tools? Your developer can do it in about 10 minutes, or contact us below and we will do it for you.</p>
    </div>
  );
}

export function ContentView({ c }) {
  const { toast } = useApp();
  const doCopy = useCopy();
  const address = addressOf(c);
  const meta = [c.meta_title && ['Meta title', c.meta_title, 60], c.meta_description && ['Meta description', c.meta_description, 155]].filter(Boolean);
  const parts = [
    address && { title: 'Suggested page address', copy: address, body: <span className="ae-mono" style={{ fontSize: 13.5 }}>{address}</span>,
      note: 'A suggestion. If you already have a page about this, keep its current address and add the content there.' },
    meta.length && { title: meta.length > 1 ? 'Meta title and description' : meta[0][0],
      body: meta.map(([label, value, limit]) => <Field key={label} label={label} value={value} limit={limit} />) },
    { title: 'Page content', copy: pageText(c), body: <>
      {c.headline && <h3 className="ae-cs-hl">{c.headline}</h3>}
      {c.answer && <p className="ae-cs-lead">{c.answer}</p>}
      {(c.sections || []).map((s, i) => <div key={i}><h4>{s.h}</h4><Paras text={s.p} /></div>)}
    </> },
    c.faqs?.length > 0 && { title: 'FAQ', copy: faqText(c), body: c.faqs.map((f, i) => <div key={i} className="ae-cs-faq"><b>{f.q}</b><span>{f.a}</span></div>) },
  ].filter(Boolean);
  const pdf = () => { if (!exportPdf(asDoc(c))) toast({ type: 'info', message: 'Your browser blocked the print window. Allow pop-ups for this site and try again.' }); };

  return (
    <div className="ae-cs-doc" data-testid="prompt-content">
      <div className="ae-cs-strip">
        <span>Content for “{c.prompt}”</span>
        <div className="ae-cs-tools">
          <button type="button" className="ae-btn sm" onClick={() => doCopy(allText(c))}>Copy all</button>
          <button type="button" className="ae-btn sm" title="Opens in Word or Google Docs" onClick={() => exportWord(asDoc(c))}>⬇ Word</button>
          <button type="button" className="ae-btn sm" title="Choose “Save as PDF” in the print window" onClick={pdf}>⬇ PDF</button>
        </div>
      </div>
      {parts.map((p, i) => (
        <React.Fragment key={p.title}>
          <Part letter={String.fromCharCode(65 + i)} title={p.title} copy={p.copy}>{p.body}</Part>
          {p.note && <p className="ae-cs-note">{p.note}</p>}
        </React.Fragment>
      ))}
      <p className="ae-cs-note" style={{ marginTop: 4 }}>Written by AI from your website. Give it a quick read before publishing.</p>
      <AfterPublish />
      <HelpBox prompt={c.prompt} />
    </div>
  );
}

function Writing({ prompt }) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setStep(n => Math.min(n + 1, STEPS.length - 1)), 12000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="ae-col" role="status" aria-live="polite" style={{ alignItems: 'center', gap: 12, padding: '28px 8px', textAlign: 'center' }}>
      <div className="ae-dots"><i /><i /><i /></div>
      <span style={{ fontSize: 16, fontWeight: 800 }}>Writing the content for “{prompt}”</span>
      <span className="ae-sub">This takes about a minute.</span>
      <div className="ae-bar ind" aria-hidden="true" style={{ width: '100%', maxWidth: 420 }}><i /></div>
      <ol className="ae-steps">
        {STEPS.map((x, n) => <li key={x} className={n < step ? 'done' : n === step ? 'now' : ''}><b>{n < step ? '✓' : n + 1}</b>{x}</li>)}
      </ol>
    </div>
  );
}

function GeneratePanel({ prompt, allowance, ready, onMake }) {
  const { requirePayment } = useApp();
  const locked = allowance && !allowance.can_generate;
  const canUpgrade = locked && allowance.plan !== 'growth' && allowance.plan !== 'scale';
  return (
    <div className="ae-cs-start" data-testid="content-start">
      <span className="ae-eyebrow p">Content</span>
      <h2 className="lg" style={{ margin: 0 }}>Create content for “{prompt}”</h2>
      <p className="ae-sub" style={{ fontSize: 14 }}>
        We write ready-to-use content for this question: a suggested page address, the meta title and description, the page text and an FAQ.
        Add it to your website to help AI tools recommend you.
      </p>
      {locked ? (
        <div className="ae-cs-lock" data-testid="content-locked">
          <span>{lockedText(allowance)}</span>
          {canUpgrade && <button type="button" className="ae-btn primary" onClick={() => requirePayment('aeoStrategy')}>See plans</button>}
        </div>
      ) : (
        <div className="ae-cs-go">
          <button type="button" className="ae-btn primary" disabled={!ready} onClick={onMake} data-testid="generate-content">Generate content</button>
          <span className="ae-note">Content is created once for each prompt.{allowance ? ` ${leftText(allowance)}` : ''}</span>
        </div>
      )}
    </div>
  );
}

function PromptPicker({ t, items, allowance, active, earlier, onPick, onPickEarlier }) {
  const n = t.list.length;
  return (
    <section className="ae-card" style={{ gap: 12 }}>
      <div className="ae-row" style={{ alignItems: 'flex-start' }}>
        <div className="ae-col" style={{ gap: 4, minWidth: 0, flex: 1 }}>
          <span className="ae-eyebrow p">Target prompts</span>
          <h2 className="lg" style={{ margin: 0 }}>Choose a prompt to create its content</h2>
          <span className="ae-sub">{t.hasSelection ? `The ${plural(n, 'prompt')} you selected.` : `You have not selected prompts yet, so we show your top ${n}.`}</span>
        </div>
        <button type="button" className="ae-btn" onClick={() => { t.setPage('aeoPrompts'); window.scrollTo(0, 0); }}>Change prompts</button>
      </div>
      <div className="ae-cs-list" role="radiogroup" aria-label="Target prompts">
        {t.list.map((p, i) => {
          const done = !!items[keyOf(p)];
          const on = p === active;
          return (
            <button key={p} type="button" role="radio" aria-checked={on} className={`ae-cs-prompt ${on ? 'on' : ''}`} onClick={() => onPick(i)}>
              <span className="n">{i + 1}</span>
              <span className="tx">{p}</span>
              <span className={`ae-cs-st ${done ? 'done' : ''}`}>{done ? '✓ Content ready' : 'Not created yet'}</span>
            </button>
          );
        })}
      </div>
      {earlier.length > 0 && (
        <div className="ae-col" style={{ gap: 8 }} data-testid="other-content">
          <span className="ae-sub">Content you made for prompts that are not in your list now:</span>
          <div className="ae-cs-list" role="radiogroup" aria-label="Other prompts with content">
            {earlier.map(c => {
              const on = keyOf(c.prompt) === keyOf(active);
              return (
                <button key={c.prompt} type="button" role="radio" aria-checked={on} className={`ae-cs-prompt ${on ? 'on' : ''}`} onClick={() => onPickEarlier(c.prompt)}>
                  <span className="n">•</span>
                  <span className="tx">{c.prompt}</span>
                  <span className="ae-cs-st done">✓ Content ready</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {allowance && <span className="ae-note" data-testid="content-allowance">{allowanceText(allowance)}</span>}
    </section>
  );
}

export function ContentStudio({ t }) {
  const { promptContent, loadContents, makeContent, busy } = useAeo();
  const [other, setOther] = useState(null);
  useEffect(() => { loadContents(); }, []); // eslint-disable-line
  const targetKeys = new Set(t.list.map(keyOf));
  // Content made for a prompt that was later removed from the list stays visible, so a used credit is never hidden.
  const earlier = Object.values(promptContent.items).filter(c => !targetKeys.has(keyOf(c.prompt)));
  const active = other && promptContent.items[keyOf(other)] && !targetKeys.has(keyOf(other)) ? other : t.active;
  const content = promptContent.items[keyOf(active)];
  const writing = !!busy[`content|${active}`];
  const pick = (i) => { setOther(null); t.setIdx(i); };
  return (
    <div className="ae-col" style={{ gap: 18 }}>
      <PromptPicker t={t} items={promptContent.items} allowance={promptContent.allowance}
        active={active} earlier={earlier} onPick={pick} onPickEarlier={setOther} />
      <section className="ae-card" style={{ padding: 24 }}>
        {content ? <ContentView c={content} />
          : writing ? <Writing prompt={active} />
          : <GeneratePanel prompt={active} allowance={promptContent.allowance} ready={promptContent.loaded} onMake={() => makeContent(active)} />}
      </section>
    </div>
  );
}
