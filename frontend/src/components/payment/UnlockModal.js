import React, { useState, useEffect, useCallback } from 'react';
import { usePayment } from '../../context/PaymentContext';
import { useAuth } from '../../context/AuthContext';
import { paymentApi } from '../../api/paymentApi';
import { withTokenExpiry } from '../../api/authApi';
import { PlanCards, PricingSectionHeader, PricingFooter } from './PlanCards';
import { PaymentDropIn } from './PaymentDropIn';
import { StarterPassOffer } from './StarterPass';
import { ExtraTimeNotice } from './ExtraTime';
import { useCurrencySwitch } from './useCurrencySwitch';
import { PaymentReceipt, PaymentFailure, PaymentPending, waitForPaymentOutcome } from './PaymentResult';
import s from './UnlockModal.module.css';

/**
 * A payment prompt triggered by attempting to access restricted content —
 * a locked teaser card (content-strategy/relocation-calendar) or a 402 from
 * a still-gated analysis endpoint (competitors/keywords/profile/domain-
 * authority/full-report) — never by simply logging in or navigating.
 *
 * Reuses the same PlanCards/PaymentDropIn as BillingPage.js — one plan
 * catalog, one checkout flow, shown either inline on the Billing page or as
 * this modal everywhere else content is actually gated.
 */
export function UnlockModal({
  onClose,
  onUnlocked,
  title = 'Unlock this content',
  subtitle = 'Choose a plan to view the full result.',
}) {
  const { refresh: refreshPayment } = usePayment();
  const { goScreen, logout } = useAuth();
  const authCtx = { goScreen, logout };

  const [catalog, setCatalog] = useState(null);
  const [catalogError, setCatalogError] = useState(null);
  const currencySwitch = useCurrencySwitch(catalog, setCatalog, authCtx);

  const [intent, setIntent] = useState(null);
  const [result, setResult] = useState(null);
  const [stage, setStage] = useState('plans'); // plans | loading | ready | confirming | pending | success | failed
  const [error, setError] = useState(null);

  useEffect(() => {
    withTokenExpiry(paymentApi.getPlans(), authCtx)
      .then(setCatalog)
      .catch(e => { if (e?.code !== 'TokenExpired') setCatalogError(e.message || 'Could not load plans.'); });
    // eslint-disable-next-line
  }, []);

  const selectPlan = useCallback(async (planId, billing = "monthly", currency) => {
    setStage('loading');
    setError(null);
    try {
      const data = await withTokenExpiry(paymentApi.createIntent(planId, billing, currency), authCtx);
      setIntent(data);
      setStage('ready');
    } catch (e) {
      if (e?.code !== 'TokenExpired') {
        setError(e.message || 'Could not start checkout.');
        setStage('plans');
      }
    }
    // eslint-disable-next-line
  }, []);

  const backToPlans = () => {
    setIntent(null);
    setStage('plans');
    setError(null);
  };

  const pollForConfirmation = async (paymentIntentId) => {
    setStage('confirming'); setError(null);
    // Judged on THIS payment only (not on whether the account already has access from an earlier one):
    // it unlocks only once Airwallex has confirmed it.
    const data = await waitForPaymentOutcome(paymentIntentId);
    if (!data) {
      setResult({ payment_intent_id: paymentIntentId, plan_name: intent?.plan_name, amount: intent?.amount, currency: intent?.currency });
      setStage('pending');
      return;
    }
    setResult(data.payment);
    if (data.payment.outcome === 'failed') { setStage('failed'); return; }
    setStage('success');
    refreshPayment();
  };

  return (
    <div className={s.overlay} onClick={onClose}>
      <div className={s.modal} onClick={e => e.stopPropagation()}>
        <button type="button" className={s.close} onClick={onClose}>×</button>

        {stage === 'plans' && (
          <>
            <PricingSectionHeader eyebrow="Pricing" title="Simple pricing," accent="priced by prompts." subtitle={subtitle} />
            <StarterPassOffer onDone={() => onUnlocked?.()} />
            {catalogError && <div className={s.errorBox}>{catalogError}</div>}
            {!catalog && !catalogError && <div className={s.loadingRow}><span className={s.spinner} /><span>Loading plans…</span></div>}
            {catalog && (
              <>
                <PlanCards plans={catalog.plans} onSelect={selectPlan} ctaLabel="Unlock now" currencySwitch={currencySwitch} />
                <PricingFooter />
              </>
            )}
            {error && <div className={s.errorBox}>{error}</div>}
          </>
        )}

        {stage !== 'plans' && (
          <div className={s.head}>
            <span className={s.icon}>🔒</span>
            <span className={s.title}>{title}</span>
          </div>
        )}

        {stage === 'loading' && (
          <div className={s.loadingRow}><span className={s.spinner} /><span>Preparing checkout…</span></div>
        )}

        {stage === 'confirming' && (
          <div className={s.loadingRow}><span className={s.spinner} /><span>Confirming your payment…</span></div>
        )}

        {stage === 'pending' && (
          <PaymentPending payment={result} onSettled={(data) => { setResult(data.payment); setStage(data.payment.outcome === 'failed' ? 'failed' : 'success'); if (data.payment.outcome !== 'failed') refreshPayment(); }} />
        )}

        {stage === 'success' && (
          <PaymentReceipt payment={result} onContinue={() => onUnlocked?.()} continueLabel="Continue" />
        )}

        {(stage === 'ready' || stage === 'failed') && intent && (
          <div className={s.checkoutBox}>
            <div className={s.checkoutHead}>
              <span className={s.checkoutPrice}>{intent.amount} {intent.currency} — {intent.plan_name}</span>
              <button type="button" className={s.cancelLink} onClick={backToPlans}>Choose a different plan</button>
            </div>
            <ExtraTimeNotice />
            <PaymentDropIn
              intent={intent}
              onSuccess={() => pollForConfirmation(intent.payment_intent_id)}
              onError={(msg) => { setResult(null); setStage('failed'); setError(msg); }}
              onCancel={backToPlans}
            />
            {error && stage !== 'failed' && <div className={s.errorBox}>{error}</div>}
            {stage === 'failed' && (
              <PaymentFailure message={result?.failure_reason || error} onRetry={() => selectPlan(intent.plan_id, intent.billing, intent.currency)} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
