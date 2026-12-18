import React, { useState, useEffect, useCallback } from 'react';
import { usePayment } from '../context/PaymentContext';
import { useAuth } from '../context/AuthContext';
import { paymentApi } from '../api/paymentApi';
import { withTokenExpiry } from '../api/authApi';
import { PlanCards, PricingSectionHeader, PricingFooter } from '../components/payment/PlanCards';
import { useCurrencySwitch } from '../components/payment/useCurrencySwitch';
import { PaymentDropIn } from '../components/payment/PaymentDropIn';
import { PaymentReceipt, PaymentFailure, PaymentPending, AutoRenewNotice, waitForPaymentOutcome } from '../components/payment/PaymentResult';
import { PaymentDetailsModal } from '../components/payment/PaymentDetails';
import { StarterPassOffer, StarterPassStatus } from '../components/payment/StarterPass';
import { ExtraTimeNotice, daysLeftText, renewFromText } from '../components/payment/ExtraTime';
import { Card, Badge, SectionHeader, DataTable, SkeletonCard, ErrorCard } from '../components/ui/UI';
import s from './BillingPage.module.css';

function formatDate(iso) {
  if (!iso) return null;
  try {
    return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return iso;
  }
}

export function BillingPage() {
  const {
    isPaid, paidUntil, extraTime, movedToFree, freeSince, plan, planName, billing, refresh,
    autoRenew, paymentMethodSummary, renewalStatus, renewalFailureReason,
  } = usePayment();
  const { goScreen, logout } = useAuth();
  const authCtx = { goScreen, logout };
  const [detailPayment, setDetailPayment] = useState(null);

  const [catalog, setCatalog] = useState(null);
  const [history, setHistory] = useState(null);
  const [loadingPage, setLoadingPage] = useState(true);
  const [pageError, setPageError] = useState(null);

  const [checkoutIntent, setCheckoutIntent] = useState(null);
  const [checkoutStage, setCheckoutStage] = useState('idle'); // idle | loading | ready | confirming | pending | success | failed
  const [checkoutError, setCheckoutError] = useState(null);
  const [checkoutResult, setCheckoutResult] = useState(null);   // the settled payment (receipt or failure)

  // A payment that was made but is not confirmed yet (also found after a page reload, from the history).
  const pendingFromHistory = history?.items?.find(i => i.processing) || null;
  const pendingPayment = checkoutStage === 'pending' ? checkoutResult : (checkoutStage === 'idle' ? pendingFromHistory : null);
  const hasPending = !!pendingPayment;

  const settle = async (data) => {
    setCheckoutResult(data.payment);
    setCheckoutStage(data.payment.outcome === 'failed' ? 'failed' : 'success');
    if (data.payment.outcome !== 'failed') await refresh();
    load();
  };

  const load = useCallback(async () => {
    setLoadingPage(true);
    setPageError(null);
    try {
      const [plansData, historyData] = await Promise.all([
        withTokenExpiry(paymentApi.getPlans(), authCtx),
        withTokenExpiry(paymentApi.getHistory(), authCtx),
      ]);
      setCatalog(plansData);
      setHistory(historyData);
    } catch (e) {
      if (e?.code !== 'TokenExpired') setPageError(e.message || 'Could not load billing information.');
    } finally {
      setLoadingPage(false);
    }
    // eslint-disable-next-line
  }, []);

  useEffect(() => { load(); }, [load]);

  const selectPlan = async (planId, billing = "monthly", currency) => {
    setCheckoutStage('loading');
    setCheckoutError(null);
    setCheckoutResult(null);
    try {
      const data = await withTokenExpiry(paymentApi.createIntent(planId, billing, currency), authCtx);
      setCheckoutIntent(data);
      setCheckoutStage('ready');
    } catch (e) {
      if (e?.code !== 'TokenExpired') {
        setCheckoutError(e.message || 'Could not start checkout.');
        setCheckoutStage('idle');
      }
    }
  };

  const cancelCheckout = () => {
    setCheckoutIntent(null);
    setCheckoutStage('idle');
    setCheckoutError(null);
    setCheckoutResult(null);
  };

  const planCurrency = useCurrencySwitch(catalog, setCatalog, authCtx);
  const currencySwitch = {
    ...planCurrency,
    change: (code) => {
      if (checkoutStage === 'ready' || checkoutStage === 'failed') cancelCheckout();   // a payment form that is already open is in the old currency
      planCurrency.change(code);
    },
  };

  const pollForConfirmation = async (paymentIntentId) => {
    setCheckoutStage('confirming'); setCheckoutError(null);
    const data = await waitForPaymentOutcome(paymentIntentId);
    if (!data) {
      // Paid, but the bank / Airwallex has not confirmed yet: say so clearly and block paying again.
      setCheckoutResult(checkoutIntent ? { payment_intent_id: paymentIntentId, plan_name: checkoutIntent.plan_name, amount: checkoutIntent.amount, currency: checkoutIntent.currency } : { payment_intent_id: paymentIntentId });
      setCheckoutStage('pending');
      load();
      return;
    }
    await settle(data);
  };

  const cols = [
    { key: 'plan_id', label: 'Plan', render: v => <Badge variant="brand">{v || '—'}</Badge> },
    { key: 'amount', label: 'Amount', render: (v, row) => `${v} ${row.currency}` },
    { key: 'status', label: 'Status', render: (v, row) => (<div><Badge variant={v === 'SUCCEEDED' ? 'success' : ['FAILED', 'CANCELLED', 'EXPIRED'].includes(v) || row.failure_reason ? 'danger' : 'default'}>{row.failure_reason && !['FAILED', 'CANCELLED', 'EXPIRED'].includes(v) ? 'FAILED' : v}</Badge>{row.failure_reason && <div style={{ fontSize: 11.5, color: 'var(--c-danger)', marginTop: 3, maxWidth: 260 }}>{row.failure_reason}</div>}</div>) },
    { key: 'is_renewal', label: 'Type', render: v => v ? <Badge>Auto-renewal</Badge> : <Badge variant="brand">Checkout</Badge> },
    { key: 'created_at', label: 'Date', render: v => formatDate(v) || '—' },
    { key: 'credited', label: 'Credited', render: (v, row) => v ? <Badge variant="success">✓ Received</Badge> : <Badge variant={row.outcome === 'failed' ? 'danger' : 'default'}>{row.outcome === 'failed' ? '✕ Not received' : 'Pending'}</Badge> },
    { key: 'payment_intent_id', label: '', render: (v, row) => <button type="button" className={s.autoRenewToggleBtn} onClick={() => setDetailPayment(row)}>View details</button> },
  ];

  const currentName = (planName || catalog?.plans?.find(p => p.plan_id === plan)?.name || plan) + (isPaid && billing === 'yearly' ? ' (Yearly)' : '');

  return (
    <div className={s.page}>
      <div className={s.summary}>
        <Card className={s.summaryCard}>
          <span className={s.label}>Your plan</span>
          {extraTime ? (
            <>
              <div className={s.planLine}>
                <span className={s.planName}>{currentName}</span>
                <Badge variant="warning">{daysLeftText(extraTime.days_left)}</Badge>
              </div>
              <span className={s.statusText}>
                Your plan ended on {formatDate(paidUntil)}. You can keep using it until {formatDate(extraTime.until)}, then your account moves to the Free plan. {renewFromText(paidUntil)}
              </span>
            </>
          ) : movedToFree ? (
            <>
              <div className={s.planLine}><span className={s.planName}>Free plan</span></div>
              <span className={s.statusText}>
                Your {planName || plan || 'previous'} plan ended on {formatDate(paidUntil)} and your account moved to the Free plan on {formatDate(freeSince)}. Your saved work is still here. Pick a plan below to get all the features back.
              </span>
            </>
          ) : isPaid ? (
            <>
              <div className={s.planLine}>
                <span className={s.planName}>{currentName}</span>
                <Badge variant="success">✓ Active</Badge>
              </div>
              {paidUntil && (
                <span className={s.statusText}>
                  {autoRenew ? 'Auto-renews' : 'Expires'} {formatDate(paidUntil)}
                </span>
              )}
            </>
          ) : paidUntil ? (
            <>
              <div className={s.planLine}>
                <span className={s.planName}>{planName || plan || 'Previous plan'}</span>
                <Badge variant="warning">⚠ Plan expired</Badge>
              </div>
              <span className={s.statusText}>Your {planName || plan || 'previous'} plan expired on {formatDate(paidUntil)} — pick a plan below to renew and regain access.</span>
            </>
          ) : (
            <>
              <div className={s.planLine}><span className={s.planName}>No active plan</span></div>
              <span className={s.statusText}>Pick a plan below to get started.</span>
            </>
          )}

          {renewalStatus === 'failed' && (
            <div className={s.renewalFailedBox}>
              <span className={s.renewalFailedIcon}>⚠</span>
              <div>
                <div className={s.renewalFailedTitle}>Last auto-renewal attempt failed</div>
                <div className={s.renewalFailedReason}>{renewalFailureReason || 'Your payment method was declined.'}</div>
                <div className={s.renewalFailedNote}>
                  {extraTime
                    ? `You can keep using your plan until ${formatDate(extraTime.until)}. Pick your plan below and pay again to renew it.`
                    : movedToFree
                    ? 'Your account is now on the Free plan. Pick a plan below to renew.'
                    : paidUntil && new Date(paidUntil) > new Date()
                    ? "Your access is still active — we'll automatically retry before your plan expires. You can also update your payment method by starting a new checkout below."
                    : 'Your access has lapsed. Pick a plan below to renew.'}
                </div>
              </div>
            </div>
          )}
        </Card>

        <Card className={s.summaryCard}>
          <span className={s.label}>Payment method</span>
          {(paymentMethodSummary || autoRenew) ? (
            <div className={s.paymentMethodRow}>
              <span className={s.paymentMethodValue}>💳 {paymentMethodSummary || 'Card saved with Airwallex'}</span>
              {autoRenew && <span className={s.statusText}>Auto-renewal: On</span>}
            </div>
          ) : (
            <span className={s.statusText}>
              {extraTime
                ? 'No card is saved, so your plan did not renew by itself. Choose a plan below and keep “Save my card for future payments” ticked to turn on automatic renewal.'
                : isPaid
                ? `No card is saved, so this plan will not renew by itself${paidUntil ? ` — it ends on ${formatDate(paidUntil)}` : ''}. Choose a plan below and keep “Save my card for future payments” ticked to turn on automatic renewal.`
                : 'No saved payment method yet.'}
            </span>
          )}
        </Card>
      </div>

      <StarterPassOffer onDone={load} />
      <StarterPassStatus />

      {loadingPage && <SkeletonCard rows={4} />}
      {pageError && <ErrorCard message={pageError} />}

      {catalog && !loadingPage && (
        <Card>
          <PricingSectionHeader
            eyebrow="Pricing"
            title="Pricing built around"
            accent="how often you publish."
            subtitle="Every plan tracks your AI-search visibility and ships content automatically. Pick the cadence that matches your team."
          />
          <div className={s.plans}>
            <PlanCards
              plans={catalog.plans}
              currentPlanId={movedToFree ? null : plan}
              currentLabel={extraTime ? 'Your plan' : undefined}
              currentCtaLabel={extraTime ? 'Renew this plan' : undefined}
              defaultBilling={isPaid ? billing : 'monthly'}
              selectedPlanId={checkoutIntent?.plan_id}
              onSelect={selectPlan}
              disabled={checkoutStage === 'loading' || checkoutStage === 'confirming' || hasPending}
              ctaLabel={hasPending ? 'Payment pending…' : (isPaid ? 'Switch to this plan' : 'Choose plan')}
              currencySwitch={currencySwitch}
            />
            <PricingFooter />

            {checkoutStage === 'loading' && (
              <div className={s.loadingRow}><span className={s.spinner} /><span>Preparing checkout…</span></div>
            )}
            {checkoutError && checkoutStage !== 'failed' && <div className={s.errorBox} style={{ marginTop: 12 }}>{checkoutError}</div>}

            {hasPending && (
              <div style={{ marginTop: 14 }}><PaymentPending payment={pendingPayment} onSettled={settle} /></div>
            )}

            {checkoutStage === 'success' && checkoutResult && (
              <div style={{ marginTop: 14 }}><PaymentReceipt payment={checkoutResult} onContinue={cancelCheckout} continueLabel="Done" /></div>
            )}
            {checkoutStage === 'failed' && (checkoutResult || checkoutError) && (
              <div style={{ marginTop: 14 }}><PaymentFailure message={checkoutResult?.failure_reason || checkoutError} onRetry={() => selectPlan(checkoutIntent.plan_id, checkoutIntent.billing, checkoutIntent.currency)} /></div>
            )}

            {checkoutStage === 'ready' && checkoutIntent && (
              <div className={s.checkoutBox}>
                <div className={s.checkoutHead}>
                  <span className={s.checkoutPrice}>{checkoutIntent.amount} {checkoutIntent.currency} — {checkoutIntent.plan_name}</span>
                  <button type="button" className={s.cancelLink} onClick={cancelCheckout}>Cancel</button>
                </div>
                <AutoRenewNotice amount={checkoutIntent.amount} currency={checkoutIntent.currency} billing={checkoutIntent.billing} />
                <ExtraTimeNotice />
                <PaymentDropIn
                  intent={checkoutIntent}
                  onSuccess={() => pollForConfirmation(checkoutIntent.payment_intent_id)}
                  onError={(msg) => { setCheckoutResult(null); setCheckoutStage('failed'); setCheckoutError(msg); }}
                  onCancel={cancelCheckout}
                />
              </div>
            )}
          </div>
        </Card>
      )}

      {history && !loadingPage && (
        <Card padded={false}>
          <div style={{ padding: '18px 20px 0' }}><SectionHeader title="Payment history" /></div>
          {history.items.length === 0
            ? <div style={{ padding: '0 20px 20px', fontSize: 13, color: 'var(--c-slate-400)' }}>No payments yet.</div>
            : <DataTable cols={cols} rows={history.items} keyFn={r => r.payment_intent_id} />}
        </Card>
      )}

      {detailPayment && <PaymentDetailsModal payment={detailPayment} onClose={() => setDetailPayment(null)} />}
    </div>
  );
}
