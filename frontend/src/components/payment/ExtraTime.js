import React, { useState } from 'react';
import { usePayment } from '../../context/PaymentContext';
import { useApp } from '../../context/AppContext';

export const planDay = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};
export const daysLeftText = (n) => `${n} day${n === 1 ? '' : 's'} left`;
export const renewFromText = (paidUntil) => `If you renew now, your new plan period starts from ${planDay(paidUntil)}, the day your last one ended.`;

/** Dashboard message after a plan ends: first the days left on the same plan, then that the account is on the Free plan. */
export function PlanEndedBanner() {
  const { extraTime, movedToFree, paidUntil, planName } = usePayment();
  const { state, setPage } = useApp();
  const [hidden, setHidden] = useState(false);
  if (state.page === 'billing' || !(extraTime || (movedToFree && !hidden))) return null;
  const plan = planName ? `${planName} plan` : 'plan';
  const toBilling = () => { setPage('billing'); window.scrollTo(0, 0); };

  if (extraTime) {
    return (
      <div className="ae-banner" role="status" data-testid="extra-time-banner">
        <span>⏳ <b>Your {plan} ended on {planDay(paidUntil)}.</b> You can keep using it until {planDay(extraTime.until)} ({daysLeftText(extraTime.days_left)}). After that, your account moves to the Free plan.</span>
        <button type="button" className="ae-btn sm" onClick={toBilling}>Renew now</button>
      </div>
    );
  }
  return (
    <div className="ae-banner" role="status" data-testid="moved-to-free-banner">
      <span><b>Your {plan} has ended and you are now on the Free plan.</b> Your saved work is still here.</span>
      <div style={{ display: 'flex', gap: 10 }}>
        <button type="button" className="ae-btn sm" onClick={toBilling}>Choose a plan</button>
        <button type="button" className="ae-btn sm" onClick={() => setHidden(true)} aria-label="Dismiss">✕</button>
      </div>
    </div>
  );
}

/** Above the card form: says from which day the new period is counted. Empty unless the plan is in its extra time. */
export function ExtraTimeNotice() {
  const { extraTime, paidUntil } = usePayment();
  if (!extraTime) return null;
  return (
    <div data-testid="extra-time-notice" style={{ fontSize: 12.5, color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '9px 12px', lineHeight: 1.5 }}>
      {renewFromText(paidUntil)}
    </div>
  );
}
