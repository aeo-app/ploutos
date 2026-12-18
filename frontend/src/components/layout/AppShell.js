import React, { useState, useEffect } from 'react';
import { Sidebar } from './Sidebar';
import { TopBar }  from './TopBar';
import { useApp } from '../../context/AppContext';
import { usePayment } from '../../context/PaymentContext';
import { openPaywall, LAPSE_TEXT } from '../../utils/paywall';
import { UnlockModal } from '../payment/UnlockModal';
import { PlanEndedBanner } from '../payment/ExtraTime';
import { StarterPassStatus, usePassPrice } from '../payment/StarterPass';
import { PagePickerModal } from '../canva/PagePickerModal';
import { Icon } from '../../aeo/Icon';
import { historyApi } from '../../api/historyApi';
import { isActingAs } from '../../api/seoApi';
import { useAeo } from '../../aeo/AeoContext';
import { Guide } from '../../aeo/Guide';
import { useAuth } from '../../context/AuthContext';
import { consumeRememberedPage, peekAdminConnect, consumeConnectAttempt, markConnectInProgress, clearConnectInProgress } from '../../utils/oauthReturn';
import '../../aeo/aeo.css';
import '../../aeo/dashboard.css';
import '../../aeo/dashHome.css';
import { workspaceScope } from '../../utils/workspace';

const FEATURE_LABEL = {
  competitors: 'competitor analysis', keywords: 'keyword data', profile: 'company profiles',
  domainAuthority: 'domain authority strategy', fullReport: 'the full report',
  aeoPrompts: 'the full prompt list', aeoStrategy: 'content strategies', aeoBlog: 'blog drafts', aeoSocial: 'social posts',
  mentions: 'every place to get listed',
};

// Backend analysis_type (snake_case, saved to DynamoDB) -> frontend result
// key (camelCase, used in AppContext's state.results).
const ANALYSIS_TYPE_TO_RESULT_KEY = {
  competitors: 'competitors',
  keywords: 'keywords',
  profile: 'profile',
  domain_authority: 'domainAuthority',
  full_report: 'fullReport',
  content_strategy: 'contentStrategy',
  relocation_social_calendar: 'relocationCalendar',
  aeo_prompts: 'aeoPrompts',
};

const DASHBOARD_WAIT_MS = 10000;
const ranKey = (email) => `aeo_has_run:${email || ''}${workspaceScope()}`;

function rememberedRan(email) {
  try { return localStorage.getItem(ranKey(email)) === '1'; } catch { return false; }
}

const SKELETON_MENU = [120, 0, 150, 130, 0, 110, 140, 150, 120, 0, 170, 140, 130, 150, 160, 0, 120];

// Shown while we learn whether the account has results. Its shape follows what this browser saw last time,
// so the real screen replaces it in one go instead of the menu popping in or out.
function DashboardSkeleton({ withMenu }) {
  return (
    <div className={`ae-app ae-shell${withMenu ? '' : ' solo'}`}>
      {withMenu && (
        <aside className="ae-side ae-skel-side" aria-hidden="true">
          <div className="ae-row" style={{ gap: 10, justifyContent: 'flex-start', flexWrap: 'nowrap' }}><div className="ae-skel" style={{ width: 40, height: 40 }} /><div className="ae-skel" style={{ width: 130, height: 16 }} /></div>
          <div className="ae-skel" style={{ height: 64, borderRadius: 14 }} />
          {SKELETON_MENU.map((w, i) => w
            ? <div key={i} className="ae-skel" style={{ width: w, height: 14 }} />
            : <div key={i} style={{ height: 6 }} />)}
        </aside>
      )}
      <div className="ae-main">
        <div className="ae-skel-page" role="status" aria-busy="true" aria-label="Loading your dashboard">
          <div className="ae-skel-head">
            <div className="ae-col" style={{ gap: 12 }}>
              <div className="ae-skel" style={{ width: 260, height: 34 }} />
              <div className="ae-skel" style={{ width: 'min(420px, 70vw)', height: 14 }} />
            </div>
            <div className="ae-skel round" style={{ width: 44, height: 44 }} />
          </div>
          <div className="ae-skel" style={{ height: 78, borderRadius: 18 }} />
          <div className="ae-skel-card">
            <div className="ae-col" style={{ flex: 1, gap: 14 }}>
              <div className="ae-skel" style={{ width: 48, height: 48, borderRadius: 14 }} />
              <div className="ae-skel" style={{ width: '80%', height: 26 }} />
              <div className="ae-skel" style={{ width: '95%', height: 14 }} />
              <div className="ae-skel" style={{ width: '90%', height: 14 }} />
              <div className="ae-skel" style={{ width: '60%', height: 14 }} />
              <div className="ae-skel" style={{ width: 210, height: 46, borderRadius: 12, marginTop: 8 }} />
            </div>
            <div className="ae-col" style={{ flex: 1, gap: 14 }}>
              <div className="ae-skel" style={{ width: 120, height: 14 }} />
              {[0, 1, 2].map(i => <div key={i} className="ae-skel" style={{ height: 64, borderRadius: 14 }} />)}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AppShell({ children, profile, onEnterAdminView }) {
  const [open, setOpen] = useState(false);
  const [pagePickerToken, setPagePickerToken] = useState(null);
  const [disconnectedPlatforms, setDisconnectedPlatforms] = useState([]);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [passHidden, setPassHidden] = useState(false);   // the Starter Pass offer, hidden for this visit only
  const { state, setRequest, setResultKey, clearPaymentRequired, toast, setAdmin, setPage } = useApp();
  const { lapsed, lapseReason, pass } = usePayment();
  const { auth } = useAuth();
  const email = auth.user?.email;
  const { analysis, lastRun, hasRun } = useAeo();
  const [analysisRestored, setAnalysisRestored] = useState(false);
  const [waitedLong, setWaitedLong] = useState(false);
  const ran = !!analysis || !!lastRun || hasRun === true;
  // Known once the account turns out to have no analysis, or its latest one has been loaded back (or failed to).
  const ready = !!analysis || hasRun === false || analysisRestored || waitedLong;
  const onHome = state.page === 'home';
  // The free trial is part of that first step, so it is shown the same way.
  const onFirstStep = onHome || state.page === 'trial';
  // Before the first analysis every menu page would only say "run your analysis first", so the dashboard shows
  // just that step. The menu comes back once results exist; other pages (Billing via Upgrade) keep it as a way back.
  const firstVisit = onFirstStep && ready && !ran && !state.isAdmin && !isActingAs();

  useEffect(() => {
    const t = setTimeout(() => setWaitedLong(true), DASHBOARD_WAIT_MS);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (!ready || !email) return;
    try { localStorage.setItem(ranKey(email), ran ? '1' : '0'); } catch { /* storage blocked */ }
  }, [ready, ran, email]);
  const passPrice = usePassPrice();

  // Checked once on load — a SCHEDULED post can fail overnight when the
  // background scheduler runs, well after the user was last looking at
  // the calendar page, so this can't rely on them happening to open
  // SocialPublishPanel to notice. A dismissible banner rather than a
  // toast, since toasts auto-disappear and this needs to stay visible
  // until actually addressed.
  useEffect(() => {
    if (isActingAs()) return;   // an admin viewing a customer: connections are the customer's, not the admin's
    import('../../api/socialPublishApi').then(({ socialPublishApi }) => {
      socialPublishApi.status()
        .then(d => {
          const lost = (d?.platforms || []).filter(p => p?.needs_reconnect && ['facebook', 'instagram'].includes(p.platform));
          setDisconnectedPlatforms(lost);
        })
        .catch(() => {}); // non-critical — silently skip if the status check itself fails
    });
  }, []);

  useEffect(() => {
    setAdmin(!!profile?.is_admin);
  }, [profile, setAdmin]);

  // Canva's OAuth callback is a full-page redirect back into the app (see
  // routers/canva_router.py's /canva/callback) — there's no in-app state to
  // react to, just a query param confirming how it went. Surface it once,
  // then clean the URL so a refresh doesn't re-show the toast.
  //
  // Both this and the social_publish effect below restore whichever page
  // the user was on before the OAuth redirect (see components/canva/
  // CanvaPosterPanel.js and SocialPublishPanel.js, which stash it via
  // rememberPageBeforeOAuthRedirect right before navigating away) —
  // WHETHER the connection succeeded or failed. Without this, every OAuth
  // round-trip is a full browser navigation that reloads the app from
  // scratch, landing back on the default page instead of wherever the user
  // actually was.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const canvaResult = params.get('canva');
    if (!canvaResult) return;
    if (canvaResult === 'connected') {
      toast({ type: 'success', message: '✓ Canva connected — you can now create posters.' });
    } else if (canvaResult === 'error') {
      toast({ type: 'error', message: 'Could not connect Canva. Please try again.' });
    }
    const returnPage = consumeRememberedPage();
    if (returnPage) setPage(returnPage);
    params.delete('canva');
    const newSearch = params.toString();
    window.history.replaceState({}, '', window.location.pathname + (newSearch ? `?${newSearch}` : ''));
    // eslint-disable-next-line
  }, []);

  // Same pattern as Canva above, for the social publishing platforms
  // (Facebook/Instagram share one "meta" connect flow, LinkedIn and Google
  // Business each have their own — see routers/social_publish_router.py).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('social_publish');
    if (!result) return;
    if (peekAdminConnect()) {
      // An admin was connecting on a customer's behalf: the admin screen finishes it (it reopens that customer).
      ['social_publish', 'reason', 'invite_token'].forEach(k => params.delete(k));
      const q = params.toString();
      window.history.replaceState({}, '', window.location.pathname + (q ? `?${q}` : ''));
      return;
    }
    const attempted = consumeConnectAttempt();
    if (result === 'connected') {
      if (attempted.length) clearConnectInProgress(attempted);
      toast({ type: 'success', message: '✓ Social account connected.' });
    } else if (result === 'pages_ready') {
      const token = params.get('invite_token');
      if (token) setPagePickerToken(token);
    } else if (result === 'error') {
      // The customer can't fix a refused connection themselves, so show it as "in progress" rather than an error.
      if (attempted.length) markConnectInProgress(attempted);
      console.warn('[social connect]', params.get('reason') || 'connection did not complete');
      toast({ type: 'info', message: 'Your connection is in progress. We are finishing the setup — you can try again a little later.' });
    }
    const returnPage = consumeRememberedPage();
    if (returnPage) setPage(returnPage);
    params.delete('social_publish');
    params.delete('reason');
    params.delete('invite_token');
    const newSearch = params.toString();
    window.history.replaceState({}, '', window.location.pathname + (newSearch ? `?${newSearch}` : ''));
    // eslint-disable-next-line
  }, []);

  // Prepopulate the shared request form (company_name/url/market/industry —
  // used by every analysis page via AnalyseForm), so users aren't retyping
  // the same details every visit. Profile (set at signup or one-time
  // completion — see CompleteProfilePage) is the authoritative source and
  // takes priority; history is only a fallback for market/industry, which
  // aren't captured in the profile.
  useEffect(() => {
    if (state.request.company_name) return; // already filled (this session or by the user)

    if (profile?.company_name && profile?.domain) {
      setRequest({ company_name: profile.company_name, url: profile.domain, market: profile.country || 'Global' });
      // Still pull industry from history. Country from the profile is the
      // authoritative value for the sidebar and currency selection.
      historyApi.list({ limit: 1 })
        .then(data => {
          const latest = data?.items?.[0];
          if (latest) setRequest({ market: profile.country || latest.market || 'Global', industry: latest.industry || '' });
        })
        .catch(err => console.warn("[AppShell] market/industry prepopulation failed:", err?.message || err));
      return;
    }

    historyApi.list({ limit: 1 })
      .then(data => {
        const latest = data?.items?.[0];
        if (latest) {
          setRequest({
            company_name: latest.company_name || '',
            url: latest.url || '',
            market: latest.market || 'Global',
            industry: latest.industry || '',
          });
        }
      })
      .catch(err => console.warn("[AppShell] history prepopulation failed:", err?.message || err));
    // eslint-disable-next-line
  }, [profile]);

  // Rehydrate RESULTS (not just form fields) from history on every fresh
  // load/refresh. state.results only ever lives in memory — a full page
  // refresh wipes it, even though the analysis is safely saved server-side.
  // Without this, running a Full Report and then refreshing showed "no
  // analysis yet" everywhere despite the data existing in history.
  //
  // Fetches the latest record of EACH analysis type independently (not one
  // combined query) so a type with no recent activity doesn't get crowded
  // out by frequent activity in another type. Competitors/Keywords/Profile/
  // Domain-Authority pages already fall back to
  // `state.results.fullReport?.<section>` when their own slot is empty, so
  // rehydrating just `fullReport` alone is enough to light all 4 of those
  // pages back up too if that's the user's most recent activity.
  useEffect(() => {
    Object.entries(ANALYSIS_TYPE_TO_RESULT_KEY).forEach(([analysisType, resultKey]) => {
      historyApi.list({ analysisType, limit: 1 })
        .then(data => {
          const latest = data?.items?.[0];
          if (!latest) return null;
          return historyApi.getOne(latest.analysis_id);
        })
        .then(full => {
          if (full?.result) setResultKey(resultKey, full.result);
        })
        .catch(err => console.warn(`[AppShell] results rehydration failed for ${analysisType}:`, err?.message || err))
        .finally(() => { if (analysisType === 'aeo_prompts') setAnalysisRestored(true); });
    });
    // Runs once per fresh mount (i.e. once per page load/refresh) — safe to
    // fire-and-forget in parallel, and safe to only ever run once since a
    // real page refresh is the only thing that wipes state.results anyway.
    // eslint-disable-next-line
  }, []);

  if (onFirstStep && !ready) {
    return <DashboardSkeleton withMenu={state.isAdmin || isActingAs() || rememberedRan(email)} />;
  }

  return (
    <div className={`ae-app ae-shell${firstVisit ? ' solo' : ''}`}>
      <Guide />
      {!firstVisit && <Sidebar open={open} onClose={() => setOpen(false)} />}
      <div className="ae-main">
        <TopBar onMenu={firstVisit ? null : () => setOpen(v => !v)} onEnterAdminView={onEnterAdminView} />
        {pass?.eligible && !lapsed && !isActingAs() && !passHidden && (() => {
          const all = state.results.aeoPrompts?.prompts || [];
          const openN = all.filter(p => !p.locked).length;
          const partial = openN > 0 && all.length > openN;
          const gets = [
            partial ? `All ${all.length} questions unlocked` : 'Your full audit, every question',
            'Your full report',
            `Full content plans for ${pass.prompts || 5} questions you pick`,
            '1 website page and 1 blog',
            '1 week of posters and reels',
          ];
          return (
            <section className="ae-passbanner" aria-label="Starter Pass offer" data-testid="pass-banner">
              <span className="ae-passbanner-ico" aria-hidden="true"><Icon name="lock" size={20} /></span>
              <div className="ae-passbanner-txt">
                <strong>{partial ? `You're seeing ${openN} of your ${all.length} questions.` : "You're on the Free plan."}</strong>
                <ul>{gets.map(g => <li key={g}><Icon name="check" size={14} />{g}</li>)}</ul>
              </div>
              <div className="ae-passbanner-cta">
                <div className="ae-passbanner-col">
                  <button type="button" className="ae-passbanner-btn" data-testid="pass-banner-btn" onClick={() => openPaywall({ reason: 'pass' })}>Get the Starter Pass{passPrice ? ` · ${passPrice.label}` : ''}</button>
                  <span>One-time payment. No subscription.</span>
                </div>
                <button type="button" className="ae-passbanner-x" aria-label="Hide this offer for now" onClick={() => setPassHidden(true)}><Icon name="x" size={18} /></button>
              </div>
            </section>
          );
        })()}
        {pass?.active && !isActingAs() && <StarterPassStatus style={{ margin: '10px 20px 0' }} />}
        {lapsed && !isActingAs() && (
          <div className="ae-banner" role="alert" data-testid="lapsed-banner">
            <span>
              🔒 {LAPSE_TEXT[lapseReason] || LAPSE_TEXT.expired} Analysis, posters, calendars and blogs are paused until you choose a plan.
            </span>
            <button type="button" className="ae-btn sm" onClick={() => openPaywall({ reason: lapseReason })}>Choose a plan</button>
          </div>
        )}
        {!isActingAs() && <PlanEndedBanner />}
        {disconnectedPlatforms.length > 0 && !bannerDismissed && (
          <div className="ae-banner">
            <span>
              ⚠ {disconnectedPlatforms.map(p => p.platform).join(', ')} connection{disconnectedPlatforms.length > 1 ? 's have' : ' has'} expired
              or been revoked — posts to {disconnectedPlatforms.length > 1 ? 'these platforms' : 'this platform'} will fail until you reconnect.
            </span>
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" className="ae-btn sm" onClick={() => { setPage('publishCalendar'); setBannerDismissed(true); }}>Go reconnect</button>
              <button type="button" className="ae-btn sm" onClick={() => setBannerDismissed(true)} aria-label="Dismiss">✕</button>
            </div>
          </div>
        )}
        <main className="ae-body">{children}</main>
      </div>

      {state.paymentRequiredFor && (
        <UnlockModal
          title="Payment required"
          subtitle={`Unlock ${FEATURE_LABEL[state.paymentRequiredFor] || 'this feature'} by choosing a plan.`}
          onClose={clearPaymentRequired}
          onUnlocked={() => {
            clearPaymentRequired();
            toast({ type: 'success', message: '✓ Unlocked — click the button again to run it.' });
          }}
        />
      )}

      {pagePickerToken && (
        <PagePickerModal
          inviteToken={pagePickerToken}
          onDone={(result) => {
            setPagePickerToken(null);
            if (result?.success) {
              toast({ type: 'success', message: `✓ Connected — ${result.label}${result.meta ? (result.instagram ? ' (Facebook + Instagram)' : ' (Facebook only: no Instagram account is linked to this Page)') : ''}` });
              window.location.reload();
            }
          }}
        />
      )}
    </div>
  );
}
