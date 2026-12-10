import React, { useState } from 'react';
import { useWorkspaces } from '../context/WorkspaceContext';
import { useAuth } from '../context/AuthContext';
import { CountrySearch, countryName } from './auth/CountrySearch';
import Logo from '../assets/screens/aeo-icon.png';
import './WorkspacesPage.css';

const DOTS = ['#5b2ff0', '#0f8b7f', '#d9620b', '#c2255c'];     // one colour per slot, so a domain is recognisable at a glance
const dotOf = (n) => DOTS[(n - 1) % DOTS.length];
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');

function Usage({ label, used, limit }) {
  if (used == null || limit == null) return null;
  return <div className="ws-use">{label} {used} of {limit}</div>;
}

function DomainCard({ ws, selected, onSelect }) {
  const st = ws.stats || {};
  return (
    <button type="button" className={`ws-card${selected ? ' sel' : ''}`} onClick={() => onSelect(ws.id)} aria-pressed={selected} data-testid={`ws-slot-${ws.number}`}>
      <div className="ws-dm"><i style={{ background: dotOf(ws.number) }} />{ws.domain}</div>
      {ws.name && ws.name !== ws.domain && <div className="ws-co">{ws.name}{ws.country ? ` · ${countryName(ws.country)}` : ''}</div>}
      <Usage label="Prompts" used={st.prompts_used} limit={st.prompts_limit} />
      <Usage label="Posters" used={st.posters_made} limit={st.posters_limit} />
      <span className={`ws-tag ${selected ? 'sel' : st.setup_done ? 'done' : 'todo'}`}>
        {selected ? 'Selected' : st.setup_done ? 'Setup completed' : 'Setup needed'}
      </span>
    </button>
  );
}

function AddCard({ free, total, slot, onAdded, add }) {
  const [open, setOpen] = useState(false);
  const [domain, setDomain] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [country, setCountry] = useState('');
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);

  if (!open) {
    return (
      <button type="button" className="ws-card add" onClick={() => setOpen(true)} data-testid={`ws-slot-${slot}`}>
        <div className="ws-plus">+ Add a domain</div>
        <div className="ws-use">Slot {slot} of {total} is free{free > 1 ? ` (${free} free)` : ''}</div>
      </button>
    );
  }
  const submit = async (e) => {
    e.preventDefault();
    setErr(''); setSaving(true);
    try { const w = await add(domain.trim(), name.trim(), country, email.trim()); onAdded(w); }
    catch (ex) { setErr(ex.message); setSaving(false); }
  };
  return (
    <form className="ws-card add form" onSubmit={submit} data-testid={`ws-slot-${slot}`}>
      <label className="ws-lbl" htmlFor="ws-dom">Website domain</label>
      <input id="ws-dom" className="ws-in" placeholder="example.com" value={domain} onChange={e => setDomain(e.target.value)} autoFocus autoComplete="off" autoCapitalize="none" spellCheck="false" disabled={saving} />
      <label className="ws-lbl" htmlFor="ws-nm">Company name</label>
      <input id="ws-nm" className="ws-in" placeholder="Acme Pte Ltd" value={name} onChange={e => setName(e.target.value)} disabled={saving} maxLength={120} />
      <label className="ws-lbl" htmlFor="ws-em">Email</label>
      <input id="ws-em" type="email" className="ws-in" placeholder="name@company.com" value={email} onChange={e => setEmail(e.target.value)} disabled={saving} maxLength={254} autoComplete="off" autoCapitalize="none" />
      <label className="ws-lbl">Country</label>
      <div className="ws-country"><CountrySearch value={country} onChange={setCountry} disabled={saving} /></div>
      {err && <div className="ws-err" role="alert">{err}</div>}
      <div className="ws-row">
        <button type="button" className="ws-btn" onClick={() => setOpen(false)} disabled={saving}>Cancel</button>
        <button type="submit" className="ws-btn primary" disabled={saving || !domain.trim() || !name.trim() || !email.trim() || !country}>{saving ? 'Adding…' : 'Add domain'}</button>
      </div>
    </form>
  );
}

/** Domain switcher: every domain in the plan is a card. Select one, press Open, and the whole app loads for that domain. */
export function WorkspacesPage() {
  const { items, slotsTotal, plan, active, select, add, closePicker } = useWorkspaces();
  const { logout } = useAuth();
  const usable = items.filter(w => w.status !== 'archived');
  const [sel, setSel] = useState(() => (active && active.id) || (usable[0] && usable[0].id) || '');
  const chosen = usable.find(w => w.id === sel) || null;
  const free = Math.max(0, slotsTotal - items.length);
  const nextSlot = (() => { const taken = new Set(items.map(w => w.number)); for (let n = 1; n <= slotsTotal; n++) if (!taken.has(n)) return n; return slotsTotal; })();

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
        <p className="ws-eyebrow">Domain switcher</p>
        <h1>Select a domain card</h1>
        <p className="ws-sub">Each domain is a card. Select one and press Open: the sidebar and every page then load for that domain.</p>
        <section className="ws-panel" aria-label="Your domains">
          <div className="ws-bar">
            <span className="ws-chip">{chosen ? <><i style={{ background: dotOf(chosen.number) }} />{chosen.domain}</> : 'No domain selected'}</span>
            <span className="ws-plan">{cap(plan) || 'Your plan'} · {items.length} of {slotsTotal} domains</span>
          </div>
          <div className="ws-grid">
            {usable.map(w => <DomainCard key={w.id} ws={w} selected={w.id === sel} onSelect={setSel} />)}
            {free > 0 && <AddCard free={free} total={slotsTotal} slot={nextSlot} add={add} onAdded={(w) => setSel(w.id)} />}
          </div>
          <div className="ws-foot">
            <button type="button" className="ws-btn primary big" disabled={!chosen} onClick={() => chosen && select(chosen.id)} data-testid="ws-open">
              {chosen ? `Open ${chosen.domain}` : 'Select a domain'}
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
