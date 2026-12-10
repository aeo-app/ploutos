import React, { useCallback, useEffect, useState } from 'react';
import { teamApi } from '../api/teamApi';
import { useAccount } from '../context/AccountContext';
import './TeamPage.css';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
const initials = (m) => (m.name || m.email || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();

export function TeamPage() {
  const { isEmployee } = useAccount();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState(null);

  const load = useCallback(() => {
    teamApi.list().then(d => { setData(d); setError(''); }).catch(e => setError(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);

  const members = data?.members || [];
  const isOwner = !!data?.is_owner && !isEmployee;
  const full = data ? members.length >= data.limit : false;
  const valid = name.trim().length > 0 && EMAIL_RE.test(email.trim());

  const invite = async (e) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true); setError('');
    try {
      const d = await teamApi.invite(name.trim(), email.trim());
      setData(d); setName(''); setEmail('');
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  const remove = async (id) => {
    setBusy(true); setError('');
    try { setData(await teamApi.remove(id)); setConfirmId(null); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  return (
    <div className="tm-page" data-testid="team-page">
      <p className="tm-sub">
        {isOwner
          ? 'Give a colleague access to your account. They sign in with their own email and password and work in all of your domains. Billing, the team list and the company profile stay with you.'
          : 'These are the people working in this account. Only the account owner can add or remove people.'}
      </p>

      {error && <div className="tm-err" role="alert">{error}</div>}

      {isOwner && (
        <form className="tm-card tm-form" onSubmit={invite} data-testid="team-form">
          <h3>Add a team member</h3>
          <div className="tm-fields">
            <label>Full name<input className="tm-in" value={name} onChange={e => setName(e.target.value)} maxLength={100} placeholder="Sam Taylor" disabled={full} /></label>
            <label>Email<input className="tm-in" type="email" value={email} onChange={e => setEmail(e.target.value)} maxLength={254} placeholder="sam@company.com" disabled={full} /></label>
          </div>
          <div className="tm-row">
            <button type="submit" className="tm-btn primary" disabled={!valid || busy || full}>{busy ? 'Adding…' : 'Add team member'}</button>
            <span className="tm-hint">{full ? `You have reached the limit of ${data.limit} team members.` : 'We email them a link to set their password.'}</span>
          </div>
        </form>
      )}

      <div className="tm-card">
        <h3>Team{data ? <span className="tm-count">{members.length} of {data.limit}</span> : null}</h3>
        {!data && !error && <div className="tm-empty">Loading…</div>}
        {data && members.length === 0 && <div className="tm-empty">No team members yet.</div>}
        <ul className="tm-list">
          {members.map(m => (
            <li key={m.id} className="tm-item" data-testid="team-member">
              <span className="tm-av">{initials(m)}</span>
              <span className="tm-who"><b>{m.name || m.email}</b><small>{m.email}</small></span>
              {isOwner && (confirmId === m.id
                ? (
                  <span className="tm-confirm">
                    <span>Remove access?</span>
                    <button type="button" className="tm-btn danger" disabled={busy} onClick={() => remove(m.id)}>Remove</button>
                    <button type="button" className="tm-btn" onClick={() => setConfirmId(null)}>Cancel</button>
                  </span>
                )
                : <button type="button" className="tm-btn" onClick={() => setConfirmId(m.id)}>Remove</button>)}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Shown instead of Billing to team members: the plan belongs to the account owner. */
export function OwnerOnlyNotice({ what = 'Billing & Plans' }) {
  return (
    <div className="tm-page">
      <div className="tm-card"><h3>{what}</h3><p className="tm-sub" style={{ margin: 0 }}>Only the account owner can manage this. Ask them if something needs to change.</p></div>
    </div>
  );
}
