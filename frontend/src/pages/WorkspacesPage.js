import React, { useState } from 'react';
import { useWorkspaces } from '../context/WorkspaceContext';
import { useAuth } from '../context/AuthContext';
import { CountrySearch, countryName } from './auth/CountrySearch';
import Logo from '../assets/screens/aeo-icon.png';
import './WorkspacesPage.css';

function SlotCard({ n, ws, onOpen, onAdd }) {
  const [domain, setDomain] = useState('');
  const [name, setName] = useState('');
  const [country, setCountry] = useState('');
  const [email, setEmail] = useState('');
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);

  if (!ws) {
    const submit = async (e) => {
      e.preventDefault();
      setErr(''); setSaving(true);
      try { await onAdd(domain.trim(), name.trim(), country, email.trim()); setDomain(''); setName(''); setCountry(''); setEmail(''); }
      catch (ex) { setErr(ex.message); }
      finally { setSaving(false); }
    };
    return (
      <form className="ws-card empty" onSubmit={submit} data-testid={`ws-slot-${n}`}>
        <span className="ws-num">Domain {n}</span>
        <label className="ws-lbl" htmlFor={`ws-dom-${n}`}>Website domain</label>
        <input id={`ws-dom-${n}`} className="ws-in" placeholder="example.com" value={domain} onChange={e => setDomain(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck="false" disabled={saving} />
        <label className="ws-lbl" htmlFor={`ws-nm-${n}`}>Company name</label>
        <input id={`ws-nm-${n}`} className="ws-in" placeholder="Acme Pte Ltd" value={name} onChange={e => setName(e.target.value)} disabled={saving} maxLength={120} />
        <label className="ws-lbl" htmlFor={`ws-em-${n}`}>Email</label>
        <input id={`ws-em-${n}`} type="email" className="ws-in" placeholder="name@company.com" value={email} onChange={e => setEmail(e.target.value)} disabled={saving} maxLength={254} autoComplete="off" autoCapitalize="none" />
        <label className="ws-lbl">Country</label>
        <div className="ws-country"><CountrySearch value={country} onChange={setCountry} disabled={saving} /></div>
        {err && <div className="ws-err" role="alert">{err}</div>}
        <button type="submit" className="ws-btn primary" disabled={saving || !domain.trim() || !name.trim() || !email.trim() || !country}>{saving ? 'Adding…' : 'Add domain'}</button>
      </form>
    );
  }

  return (
    <div className="ws-card" data-testid={`ws-slot-${n}`}>
      <div className="ws-top">
        <span className="ws-num">Domain {n}</span>
        <span className="ws-pill on">Active</span>
      </div>
      <h3 className="ws-name" title={ws.name}>{ws.name}</h3>
      <div className="ws-dom">{ws.domain}{ws.country ? ` · ${countryName(ws.country)}` : ''}</div>
      {ws.email && <div className="ws-dom">{ws.email}</div>}
      <div className="ws-actions">
        <button type="button" className="ws-btn primary" onClick={() => onOpen(ws)}>Open dashboard</button>
      </div>
    </div>
  );
}

/** Domain management: the slots in the customer's plan, where each domain is added, then opened one at a time. */
export function WorkspacesPage() {
  const { items, slotsTotal, active, select, add, closePicker } = useWorkspaces();
  const { logout } = useAuth();
  const [note, setNote] = useState('');

  const byNumber = Object.fromEntries(items.map(w => [w.number, w]));
  const slots = Array.from({ length: slotsTotal }, (_, i) => i + 1);
  // A plan that has lapsed keeps its existing domains but cannot add more.
  const extra = items.filter(w => w.number > slotsTotal).map(w => w.number);
  const shown = [...slots, ...extra].sort((a, b) => a - b);

  const open = (ws) => select(ws.id);
  const onAdd = async (domain, name, country, email) => {
    const w = await add(domain, name, country, email);
    setNote(`${w.domain} was added. Open it when you are ready.`);
  };
  const used = items.length;
  return (
    <div className="ae-app ws-page" data-testid="workspaces-page">
      <header className="ws-head">
        <div className="ws-brand"><img src={Logo} alt="" /><span>AEO-APP<span>.ai</span></span></div>
        <div className="ws-head-r">
          {active && <button type="button" className="ws-btn" onClick={closePicker}>Back to {active.domain}</button>}
          <button type="button" className="ws-btn quiet" onClick={logout}>Sign out</button>
        </div>
      </header>
      <main className="ws-main">
        <h1>Your domains</h1>
        <p className="ws-sub">
          Your Agency plan includes {slotsTotal} domains ({used} of {slotsTotal} added). Each domain has its own dashboard,
          SEO strategy, social media calendar and analytics, so nothing is shared between them. Pick one to open it, and switch any time.
        </p>
        {note && <div className="ws-note" role="status">{note}</div>}
        <div className="ws-grid">
          {shown.map(n => (
            <SlotCard key={n} n={n} ws={byNumber[n]} onOpen={open} onAdd={onAdd} />
          ))}
        </div>
      </main>
    </div>
  );
}
