import React, { useState } from 'react';
import { useApp }  from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useViewAs } from '../../context/ViewAsContext';
import { useAeo } from '../../aeo/AeoContext';
import { useWorkspaces } from '../../context/WorkspaceContext';
import { Icon } from '../../aeo/Icon';
import { fmtDate } from '../../aeo/utils';
import { HowItWorksModal } from '../../aeo/HowItWorks';

const META = {
  home:           ['Dashboard', 'How AI answer engines see your business'],
  aeoPrompts:     ['Prompts', 'What people ask AI about your business'],
  aeoCompetitors: ['Competitors', 'Who AI engines recommend in your category'],
  da:             ['Domain Authority', 'Your website strength and the websites that could link to you'],
  mentions:       ['Get Listed', 'Discussions, posts, lists and directories AI reads, and how to get on them'],
  trial:          ['Your free trial', 'A short, guided look at what AEO-APP does for your business'],
  insights:       ['Insights', 'Real measurements of your website, from Google'],
  profile:        ['Company Profile', 'Your logo, contact details and company photos'],
  aeoSeo:         ['SEO Strategy', 'Rank higher on Google for a keyword'],
  aeoStrategy:    ['Content Strategy', 'Ready-to-use website content for your selected prompts'],
  aeoBlogs:       ['Blog Topics', 'Blogs written to win your selected prompts'],
  aeoCalendar:    ['Social Media Calendar', 'A month of posters and reels for every channel, week by week'],
  compete:        ['Competitor Analysis', 'Visibility scores, DA estimates & keyword rankings'],
  keywords:       ['Keyword Intelligence', 'Volume, intent, competition & position data'],
  contentStrategy:['Keyword Content Strategy', 'Competitor-informed, SEO-optimised content per keyword'],
  articleGenerator:['Article Generator', 'Generate a full article for a keyword'],
  blogs:          ['Blogs', 'Your published and draft blogs'],
  blogTopics:     ['Blog Topics', 'Blogs written to win your selected prompts'],
  publishCalendar:['Publishing & Canva', 'Generate posters, connect accounts and schedule posts'],
  relocationCalendar: ['Publishing & Canva', 'Generate posters, connect accounts and schedule posts'],
  report:         ['Full Report', 'Everything about how you show up in AI search, on one page'],
  activity:       ['Activity Log', 'Everything created and posted for your business, month by month'],
  history:        ['History', 'Everything you have generated'],
  team:           ['Team', 'People who can work in this account'],
  billing:        ['Billing & Plans', 'Your plan, payment method and payment history'],
};
const RERUN_PAGES = new Set(['home', 'aeoPrompts', 'aeoCompetitors']);

export function TopBar({ onMenu, onEnterAdminView }) {
  const { state, setPage } = useApp();
  const { auth, logout } = useAuth();
  const { runAnalysis, loading, quota, analysis, lastRun } = useAeo();
  const ws = useWorkspaces();
  const locked = !!quota && quota.can_run === false;
  const lockedUntil = locked && quota.next_available ? new Date(quota.next_available).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
  const [menuOpen, setMenuOpen] = useState(false);
  const [howOpen, setHowOpen] = useState(false);     // the "How it works" explainer on the dashboard

  const [title, sub] = META[state.page] || META.home;
  const viewAs = useViewAs();               // admin inside a customer's app: show the customer, not the admin
  const user = viewAs || auth.user;
  const initials = user?.name
    ? user.name.split(' ').slice(0, 2).map(w => w[0]).join('').toUpperCase()
    : user?.email?.[0]?.toUpperCase() || 'U';

  const avatar = (
    <div className="ae-user">
      <button className="ae-avatar" onClick={() => setMenuOpen(v => !v)} aria-haspopup="true" aria-expanded={menuOpen} title={user?.email || ''}>{initials}</button>
      {menuOpen && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 55 }} onClick={() => setMenuOpen(false)} />
          <div className="ae-drop">
            {user?.name && <div style={{ color: 'var(--ae-text)', fontWeight: 700 }}>{user.name}</div>}
            {user?.email && <div>{user.email}</div>}
            {ws.multi && ws.active && !viewAs && <div style={{ fontSize: 12, marginTop: 4 }}>Domain: {ws.active.domain}</div>}
            {ws.multi && !viewAs && <button onClick={() => { setMenuOpen(false); ws.openPicker(); }}>⇄ Switch domain</button>}
            {!viewAs && <button onClick={() => { setMenuOpen(false); setPage('team'); }} data-testid="menu-team">Team</button>}
            {viewAs
              ? <div style={{ fontSize: 12, marginTop: 6 }}>Admin view of this customer</div>
              : <button onClick={() => { setMenuOpen(false); logout(); }}>↩ Sign out</button>}
          </div>
        </>
      )}
    </div>
  );

  if (state.page === 'home') {
    const day = (d) => fmtDate(d, { day: 'numeric', month: 'short' });
    const last = lastRun ? new Date(lastRun) : null;
    const next = quota?.next_available ? new Date(quota.next_available) : (last ? new Date(last.getTime() + (quota?.interval_days || 30) * 864e5) : null);
    const upd = analysis && last && !isNaN(last) ? `Updated ${day(last)}${next && !isNaN(next) ? ` · Next update ${day(next)}` : ''}` : '';
    const canRerun = !!analysis && !!quota && quota.can_run !== false;
    return (
      <header className="ae-head dash" data-testid="dash-head">
        <div className="dv-mbar dv-nopr">
          {onMenu
            ? <button type="button" className="m" onClick={onMenu} aria-label="Open menu" title="Menu"><Icon name="menu" size={22} /></button>
            : <span style={{ width: 44 }} aria-hidden="true" />}
          <span className="t">AEO-APP<span>.ai</span></span>
          <div className="av ae-user-wrap">{avatar}</div>
        </div>
        <div className="ae-head-l">
          <div className="ae-head-t">
            <div className="dv-title-row">
              <h1>Welcome back</h1>
              <button type="button" className="dv-howbtn dv-nopr" onClick={() => setHowOpen(true)} aria-haspopup="dialog" data-testid="how-it-works-btn"><Icon name="info" size={16} />How it works</button>
            </div>
            <span className="ae-head-sub">How {state.request.company_name || 'your business'} shows up in AI search, and what's going out on your social media.</span></div>
        </div>
        <div className="ae-head-r">
          {upd && <span className="dv-upd">{upd}</span>}
          {state.isAdmin && onEnterAdminView && <button className="dv-hbtn dv-nopr" onClick={onEnterAdminView}>Admin Dashboard</button>}
          {canRerun && <button type="button" className="dv-hbtn primary dv-nopr" disabled={loading} onClick={runAnalysis} data-testid="run-new"><Icon name="refresh-cw" size={15} />{loading ? 'Analysing…' : 'Run new analysis'}</button>}
          {analysis && <button type="button" className="dv-hbtn dv-nopr" onClick={() => window.print()} data-testid="dl-pdf-dash"><Icon name="download" size={15} />Download PDF</button>}
          <span className="dv-nopr dv-av-d">{avatar}</span>
        </div>
        {howOpen && <HowItWorksModal onClose={() => setHowOpen(false)} />}
      </header>
    );
  }

  return (
    <header className="ae-head">
      <div className="ae-head-l">
        {onMenu && <button className="ae-menu" onClick={onMenu} aria-label="Toggle menu">☰</button>}
        <div className="ae-head-t"><h1>{title}</h1><span className="ae-head-sub">{sub}</span></div>
      </div>
      <div className="ae-head-r">
        {state.isAdmin && onEnterAdminView && <button className="ae-btn" onClick={onEnterAdminView}>Admin Dashboard</button>}
        <button className="ae-btn" onClick={() => window.print()}>Export PDF</button>
        {RERUN_PAGES.has(state.page) && (
          <button className="ae-btn primary" disabled={loading || locked} title={locked ? `An analysis can be run once every ${quota.interval_days || 30} days.` : undefined} onClick={runAnalysis}>{loading ? 'Analysing…' : locked ? `Next analysis ${lockedUntil}` : 'Re-run analysis'}</button>
        )}
        <div className="ae-user">
          <button className="ae-avatar" onClick={() => setMenuOpen(v => !v)} aria-haspopup="true" aria-expanded={menuOpen} title={user?.email || ''}>{initials}</button>
          {menuOpen && (
            <>
              <div style={{ position: 'fixed', inset: 0, zIndex: 55 }} onClick={() => setMenuOpen(false)} />
              <div className="ae-drop">
                {user?.name && <div style={{ color: 'var(--ae-text)', fontWeight: 700 }}>{user.name}</div>}
                {user?.email && <div>{user.email}</div>}
                {ws.multi && ws.active && !viewAs && <div style={{ fontSize: 12, marginTop: 4 }}>Domain: {ws.active.domain}</div>}
                {ws.multi && !viewAs && <button onClick={() => { setMenuOpen(false); ws.openPicker(); }}>⇄ Switch domain</button>}
                {!viewAs && <button onClick={() => { setMenuOpen(false); setPage('team'); }} data-testid="menu-team">Team</button>}
                {viewAs
                  ? <div style={{ fontSize: 12, marginTop: 6 }}>Admin view of this customer</div>
                  : <button onClick={() => { setMenuOpen(false); logout(); }}>↩ Sign out</button>}
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
