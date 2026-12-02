import React, { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { usePayment } from '../../context/PaymentContext';
import { useAeo } from '../AeoContext';
import { EmptyAnalysis } from '../parts';
import { num } from '../utils';
import { BrandKitCard } from '../BrandKit';
import { CompanyPhotos } from '../CompanyPhotos';

const joinNames = (list) => {
  const l = (list || []).filter(Boolean);
  if (l.length < 2) return l[0] || 'a competitor';
  return `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`;
};

/* ── Domain authority ───────────────────────────────────────────────────── */
// Only real backlink data (DataForSEO) from the latest analysis is shown; older analyses have none.
export function DomainAuthorityAeoPage() {
  const { requirePayment } = useApp();
  const { analysis } = useAeo();
  const { isPaid } = usePayment();
  const [rival, setRival] = useState('');

  const site = analysis?.website;
  if (!site) {
    return <EmptyAnalysis title="Measure your website strength"
      text="Run a new AI visibility analysis to measure your website strength and find real websites that could link to you." />;
  }

  const links = analysis.link_opportunities || [];
  const moreLocked = !isPaid && (analysis.link_opportunities_total || 0) > links.length;
  const rivals = [...new Set(links.flatMap(o => o.links_to || []))];
  const shownLinks = rival ? links.filter(o => (o.links_to || []).includes(rival)) : links;

  return (
    <>
      <section className="ae-kpis" data-testid="da-summary">
        <div className="ae-kpi">
          <span className="ae-eyebrow">Website strength</span>
          <b style={{ fontSize: 34, fontWeight: 800, color: 'var(--ae-primary)', lineHeight: 1.1 }}>{site.score}<small style={{ fontSize: 14, color: 'var(--ae-faint)', marginLeft: 3 }}>/100</small></b>
          <div className="ae-bar" style={{ height: 6 }}><i style={{ width: `${Math.min(100, Math.max(0, site.score))}%`, background: 'var(--ae-primary)' }} /></div>
          <span className="ae-sub">Measured from real backlink data</span>
        </div>
        <div className="ae-kpi">
          <span className="ae-eyebrow">Websites linking to you</span>
          <b style={{ fontSize: 34, fontWeight: 800, lineHeight: 1.1 }}>{num(site.linking_sites)}</b>
          <span className="ae-sub">{num(site.backlinks)} link{site.backlinks === 1 ? '' : 's'} in total</span>
        </div>
      </section>

      <section className="ae-card" data-testid="link-opportunities">
        <div className="ae-row" style={{ alignItems: 'flex-start' }}>
          <div className="ae-col" style={{ gap: 4, maxWidth: 720 }}>
            <h2>Backlink opportunities</h2>
            <span className="ae-sub">Real websites that link to your competitors but not to you yet. The ones linking to the most competitors come first. Open each one, find where it mentions your competitor, and ask to be listed the same way.</span>
          </div>
          {rivals.length > 1 && (
            <label className="ae-da-filter"><span>Linking to</span>
              <select value={rival} onChange={e => setRival(e.target.value)} data-testid="rival-filter">
                <option value="">All competitors</option>
                {rivals.map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          )}
        </div>
        {!links.length && <span className="ae-note">Your latest analysis found no websites that link to your competitors but not to you.</span>}
        {shownLinks.length > 0 && (
          <div className="ae-da-list">
            {shownLinks.map((o, i) => (
              <div key={o.site} className="ae-da-opp" data-testid="link-opp">
                <span className="ae-da-rank">{i + 1}</span>
                <div className="ae-col ae-da-main">
                  <a className="ae-da-name" href={`https://${o.site}`} target="_blank" rel="noreferrer">{o.site}</a>
                  <span className="ae-da-links">Links to {joinNames(o.links_to)}</span>
                </div>
                <a className="ae-btn sm" href={`https://${o.site}`} target="_blank" rel="noreferrer">Visit ↗</a>
              </div>
            ))}
          </div>
        )}
        {moreLocked && (
          <button type="button" className="ae-da-more" onClick={() => requirePayment('domainAuthority')}>🔒 Paid plans show up to 25 of these websites. <b>Upgrade to see more</b></button>
        )}
      </section>
    </>
  );
}

/* ── Company profile ────────────────────────────────────────────────────── */
const SOCIAL_NAMES = {
  facebook: 'Facebook', instagram: 'Instagram', linkedin: 'LinkedIn', youtube: 'YouTube', google_business: 'Google Business Profile',
  twitter: 'X (Twitter)', x: 'X', tiktok: 'TikTok', pinterest: 'Pinterest', whatsapp: 'WhatsApp',
};
const safeLink = (u) => {
  const s = String(u || '').trim();
  if (!s) return '';
  try {
    const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch (_) { return ''; }
};

function BrandKitShowcase({ onEdit }) {
  const { toast } = useApp();
  const { brand, uploadLogo } = useAeo();
  const d = brand.data || {};
  const [busy, setBusy] = useState(false);
  const onLogo = async (file) => {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) { toast({ type: 'error', message: 'Please choose a logo under 8 MB.' }); return; }
    setBusy(true);
    try { await uploadLogo(file); toast({ type: 'success', message: 'Logo saved.' }); }
    catch (e) { if (e.code !== 'TokenExpired') toast({ type: 'error', message: e.message || 'Could not save the logo.' }); }
    finally { setBusy(false); }
  };
  const fields = [['📞', 'Phone', d.phone], ['✉️', 'Email', d.email], ['🌐', 'Website', d.website], ['📍', 'Address', d.address]];
  const socials = Object.entries(d.socials || {}).map(([k, u]) => [SOCIAL_NAMES[k] || k, safeLink(u)]).filter(([, u]) => u);

  return (
    <section className="ae-card" data-testid="brand-kit-full">
      <div className="ae-row" style={{ alignItems: 'flex-start' }}>
        <div className="ae-col" style={{ gap: 4 }}>
          <span className="ae-eyebrow p">Brand kit · ready ✓</span>
          <h2>Your logo and contact details</h2>
          <span className="ae-sub">Printed on every poster and Short, and used on the website pages we build for you.</span>
        </div>
        <button type="button" className="ae-btn sm" onClick={onEdit} data-testid="edit-brand">✏️ Edit brand kit</button>
      </div>
      <div className="ae-bk">
        <div className="ae-bk-logo">
          <div className="ae-bk-logobox">{d.logo_view_url ? <img src={d.logo_view_url} alt="Your logo" /> : <span className="ae-note">No logo yet</span>}</div>
          <label className="ae-btn sm" style={{ cursor: 'pointer', textAlign: 'center' }}>{busy ? 'Uploading…' : 'Replace logo'}
            <input type="file" accept="image/png,image/jpeg,image/webp" style={{ display: 'none' }} disabled={busy}
              onChange={e => { onLogo(e.target.files && e.target.files[0]); e.target.value = ''; }} />
          </label>
        </div>
        <div className="ae-col" style={{ gap: 18, minWidth: 0 }}>
          <div className="ae-bk-fields">
            {fields.map(([ico, label, v]) => (
              <div key={label} className="ae-bk-field">
                <span className="ae-bk-ico" aria-hidden="true">{ico}</span>
                <div className="ae-col" style={{ gap: 2, minWidth: 0 }}>
                  <span className="ae-eyebrow">{label}</span>
                  {v ? <b>{v}</b> : <b className="empty">Not added</b>}
                </div>
              </div>
            ))}
          </div>
          {socials.length > 0 && (
            <div className="ae-col" style={{ gap: 8 }}>
              <span className="ae-eyebrow">Social profiles found on your website</span>
              <div className="ae-bk-chips">{socials.map(([n, u]) => <a key={n} href={u} target="_blank" rel="noreferrer">{n} ↗</a>)}</div>
            </div>
          )}
          <div className="ae-col" style={{ gap: 8 }}>
            <span className="ae-eyebrow">Where we use it</span>
            <div className="ae-bk-chips plain"><span>🖼 Posters</span><span>🎬 Reels &amp; Shorts</span><span>📄 Website pages</span></div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function CompanyAeoPage() {
  const { brand } = useAeo();
  const [editing, setEditing] = useState(false);
  return (
    <>
      {brand.loaded && (editing || !brand.complete
        ? <BrandKitCard defaultOpen onClose={() => setEditing(false)} />
        : <BrandKitShowcase onEdit={() => setEditing(true)} />)}
      <CompanyPhotos />
    </>
  );
}
