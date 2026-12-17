import React, { useState } from 'react';
import s from './PlanCards.module.css';
import { priceView, YEARLY_DISCOUNT_PERCENT } from '../../utils/billing';
import { CURRENCIES } from '../../utils/currency';

const CHECK = (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M13.5 4L6 11.5L2.5 8" stroke="var(--aeo-check)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/**
 * Same visual design as the landing page's Pricing.jsx (adopted directly
 * from the uploaded AEOPricing.jsx component) — kept as a self-contained
 * inline <style> block here too, rather than converting to this file's
 * CSS Modules, so both instances stay visually identical by construction
 * instead of by two separately-maintained stylesheets drifting apart.
 * Extended with three states the marketing page's version doesn't need:
 * a selected-plan indicator (mid-checkout), a current-plan badge
 * (already subscribed), and a disabled button (checkout in progress).
 */
export function PlanCards({ plans, selectedPlanId, currentPlanId, onSelect, disabled, ctaLabel = 'Choose plan', currentLabel = '✓ Current plan', currentCtaLabel = 'Current plan', defaultBilling = 'monthly', currencySwitch }) {
  const [billing, setBilling] = useState(defaultBilling === 'yearly' ? 'yearly' : 'monthly');
  if (!plans || plans.length === 0) return null;
  const switching = !!currencySwitch?.switching;

  return (
    <div className="aeo-pricing">
      <style>{CARD_STYLES}</style>
      <div className="aeo-pricing__cycle-row">
        <div className="aeo-pricing__cycle" role="tablist" aria-label="Billing period">
          <button type="button" role="tab" aria-selected={billing === 'monthly'} disabled={disabled}
            className={'aeo-pricing__cycle-btn' + (billing === 'monthly' ? ' is-on' : '')} onClick={() => setBilling('monthly')}>Monthly</button>
          <button type="button" role="tab" aria-selected={billing === 'yearly'} disabled={disabled}
            className={'aeo-pricing__cycle-btn' + (billing === 'yearly' ? ' is-on' : '')} onClick={() => setBilling('yearly')}>
            Yearly <span className="aeo-pricing__save">Save {YEARLY_DISCOUNT_PERCENT}%</span>
          </button>
        </div>
        {currencySwitch && (
          <div className="aeo-pricing__cycle" role="group" aria-label="Currency">
            {CURRENCIES.map(code => (
              <button key={code} type="button" aria-pressed={currencySwitch.currency === code} disabled={disabled || switching}
                className={'aeo-pricing__cycle-btn aeo-pricing__cur-btn' + (currencySwitch.currency === code ? ' is-on' : '')} onClick={() => currencySwitch.change(code)}>{code}</button>
            ))}
          </div>
        )}
      </div>
      {currencySwitch?.error && <div className="aeo-pricing__cur-error" role="alert">{currencySwitch.error}</div>}
      <div className={'aeo-pricing__grid' + (switching ? ' is-switching' : '')} aria-busy={switching}>
        {plans.map(plan => {
          const v = priceView(plan, billing);
          const symbol = v.symbol;
          const price = v.perMonth;
          const isSelected = selectedPlanId === plan.plan_id;
          const isCurrent = currentPlanId === plan.plan_id;

          return (
            <div
              key={plan.plan_id}
              className={'aeo-pricing__card' + (plan.highlight ? ' aeo-pricing__card--pop' : '') + (isSelected ? ' aeo-pricing__card--selected' : '')}
            >
              {plan.highlight && <span className="aeo-pricing__badge">Most popular</span>}
              {isSelected && <span className="aeo-pricing__checkmark">✓</span>}

              <div className="aeo-pricing__tier-row">
                <div className="aeo-pricing__tier">{plan.name}</div>
                {v.yearly && <span className="aeo-pricing__off">{v.save}% OFF</span>}
              </div>
              <p className="aeo-pricing__desc">{plan.blurb}</p>

              <div className="aeo-pricing__price-row">
                <span className="aeo-pricing__currency">{symbol}</span>
                <span className="aeo-pricing__amount">{price}</span>
                <span className="aeo-pricing__period">/ month</span>
              </div>
              {plan.per_brand && (
                <div className="aeo-pricing__billed">From · {plan.brands_included} brands included{plan.extra_brand_price ? ` · +${symbol}${plan.extra_brand_price} per extra brand` : ''}</div>
              )}
              <div className="aeo-pricing__billed">{v.billed}</div>
              {v.yearly && (
                <div className="aeo-pricing__math">
                  {v.rows.map(r => <div key={r.label} className={'aeo-pricing__math-row' + (r.kind ? ' is-' + r.kind : '')}><span>{r.label}</span><span>{r.value}</span></div>)}
                </div>
              )}

              {isCurrent && <span className="aeo-pricing__current">{currentLabel}</span>}

              {plan.ranking_prompts != null && (
                <div className="aeo-pricing__prompts">
                  <div><b>{plan.ranking_prompts}</b> ranking prompts{plan.per_brand ? ' per brand' : ''}</div>
                  <div><b>{plan.tracked_prompts}</b> tracked prompts{plan.per_brand ? ' per brand' : ''}</div>
                </div>
              )}

              <ul className="aeo-pricing__features">
                {plan.features.map(f => <li key={f}>{CHECK}<span>{f}</span></li>)}
              </ul>

              <button
                type="button"
                disabled={disabled || switching}
                className={'aeo-pricing__cta' + (plan.highlight ? ' aeo-pricing__cta--primary' : '')}
                onClick={() => onSelect?.(plan.plan_id, billing, plan.currency)}
              >
                {isCurrent ? currentCtaLabel : ctaLabel}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const CARD_STYLES = `
.aeo-pricing {
  --aeo-card: #ffffff;
  --aeo-card-border: #e6e6f0;
  --aeo-ink: #12132b;
  --aeo-ink-soft: #5c5e79;
  --aeo-ink-faint: #8688a3;
  --aeo-accent: #5b52f0;
  --aeo-accent-ink: #ffffff;
  --aeo-badge-bg: #5b52f0;
  --aeo-badge-ink: #ffffff;
  --aeo-check: #5b52f0;
  --aeo-pill-bg: #efeeff;
  --aeo-pill-ink: #4038d6;
  --aeo-divider: #ececf5;
  --aeo-btn-border: #dcdce8;
  --aeo-btn-ink: #12132b;
  --aeo-shadow: 0 1px 2px rgba(18,19,43,0.04);
  --aeo-shadow-pop: 0 20px 40px -12px rgba(91,82,240,0.28);
  color: var(--aeo-ink);
}
.aeo-pricing * { box-sizing: border-box; }

.aeo-pricing__grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 18px; align-items: stretch; }
@media (max-width: 640px) { .aeo-pricing__grid { grid-template-columns: 1fr; } }

.aeo-pricing__card {
  background: var(--aeo-card);
  border: 1px solid var(--aeo-card-border);
  border-radius: 20px;
  padding: 28px 24px 24px;
  box-shadow: var(--aeo-shadow);
  display: flex;
  flex-direction: column;
  height: 100%;
  position: relative;
  text-align: left;
}
.aeo-pricing__card--pop { border-color: var(--aeo-accent); box-shadow: var(--aeo-shadow-pop); }
.aeo-pricing__card--selected { border-color: var(--aeo-accent); border-width: 2px; }

.aeo-pricing__badge, .aeo-pricing__checkmark {
  position: absolute; top: -14px; left: 50%; transform: translateX(-50%);
  background: var(--aeo-badge-bg); color: var(--aeo-badge-ink);
  font-size: 12.5px; font-weight: 700; padding: 6px 16px; border-radius: 999px; white-space: nowrap;
}
.aeo-pricing__checkmark { left: auto; right: 16px; top: 16px; transform: none; padding: 4px 9px; }

.aeo-pricing__tier { font-size: 19px; font-weight: 700; margin: 4px 0 10px; }
.aeo-pricing__quota {
  display: inline-block; font-size: 12.5px; font-weight: 600; color: var(--aeo-pill-ink);
  background: var(--aeo-pill-bg); padding: 4px 11px; border-radius: 999px; margin-bottom: 14px; width: fit-content;
}
.aeo-pricing__desc { color: var(--aeo-ink-soft); font-size: 13.5px; line-height: 1.5; margin: 0 0 18px; min-height: 38px; }

.aeo-pricing__price-row { display: flex; align-items: flex-start; gap: 2px; line-height: 1; }
.aeo-pricing__currency { font-size: 18px; font-weight: 700; margin-top: 7px; color: var(--aeo-ink); }
.aeo-pricing__amount { font-size: 40px; font-weight: 800; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.aeo-pricing__period { font-size: 14px; font-weight: 500; color: var(--aeo-ink-faint); align-self: flex-end; margin-bottom: 5px; }
.aeo-pricing__billed { font-size: 12.5px; color: var(--aeo-ink-faint); margin: 5px 0 16px; }
.aeo-pricing__was { margin-left: 8px; align-self: flex-end; margin-bottom: 5px; font-size: 14px; color: var(--aeo-ink-faint); text-decoration: line-through; }
.aeo-pricing__prompts { margin: 0 0 18px; padding: 12px 14px; background: #f5f5fa; border-radius: 12px; font-size: 13px; line-height: 1.7; color: var(--aeo-ink-soft); }
.aeo-pricing__prompts b { color: var(--aeo-accent); font-size: 16px; }
.aeo-pricing__tier-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.aeo-pricing__off { font-size: 12px; font-weight: 700; color: #0a6b47; background: #ddf6e9; border: 1.5px solid #7fd6aa; border-radius: 999px; padding: 3px 11px; white-space: nowrap; }
.aeo-pricing__math { font-size: 13px; color: var(--aeo-ink-soft); background: #f5f5fa; border-radius: 12px; padding: 12px 14px; margin: 0 0 16px; }
.aeo-pricing__math-row { display: flex; justify-content: space-between; gap: 10px; padding: 3px 0; }
.aeo-pricing__math-row span:last-child { white-space: nowrap; flex-shrink: 0; }
.aeo-pricing__math-row.is-off { color: #0a6b47; font-weight: 600; }
.aeo-pricing__math-row.is-pay { color: var(--aeo-ink); font-weight: 700; font-size: 14px; border-top: 1px solid #dfe0ec; margin-top: 5px; padding-top: 8px; }
.aeo-pricing__cycle-row { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px 14px; margin: 0 0 26px; }
.aeo-pricing__cycle { display: inline-flex; gap: 2px; background: #efeff6; border-radius: 999px; padding: 4px; }
.aeo-pricing__cycle-btn { border: none; background: transparent; padding: 9px 20px; border-radius: 999px; cursor: pointer; font-size: 13.5px; font-weight: 600; color: var(--aeo-ink-soft); display: inline-flex; align-items: center; gap: 8px; }
.aeo-pricing__cycle-btn.is-on { background: #fff; color: var(--aeo-ink); box-shadow: 0 1px 3px rgba(18,19,43,0.12); }
.aeo-pricing__cycle-btn:disabled { cursor: not-allowed; opacity: 0.6; }
.aeo-pricing__cur-btn { padding: 9px 15px; white-space: nowrap; }
.aeo-pricing__cur-error { text-align: center; color: #b91c1c; font-size: 13px; margin: -12px 0 20px; }
.aeo-pricing__grid.is-switching { opacity: 0.45; transition: opacity 0.15s ease; }
.aeo-pricing__save { font-size: 11px; font-weight: 700; color: #0e7a4f; background: #def7ec; padding: 2px 8px; border-radius: 999px; }
.aeo-pricing__current { display: inline-block; font-size: 12px; font-weight: 700; color: var(--aeo-accent); margin-bottom: 12px; }

.aeo-pricing__divider { border: none; border-top: 1px solid var(--aeo-divider); margin: 0 0 18px; }

.aeo-pricing__features { list-style: none; margin: 0 0 22px; padding: 0; display: flex; flex-direction: column; gap: 11px; flex: 1; }
.aeo-pricing__features li { display: flex; align-items: flex-start; gap: 9px; font-size: 13.5px; line-height: 1.5; color: var(--aeo-ink); }
.aeo-pricing__features li svg { flex: none; margin-top: 2px; }

.aeo-pricing__cta {
  display: flex; align-items: center; justify-content: center; gap: 8px;
  padding: 12px 18px; border-radius: 999px; font-size: 13.5px; font-weight: 600;
  border: 1px solid var(--aeo-btn-border); color: var(--aeo-btn-ink); background: transparent;
  transition: opacity 0.15s ease; cursor: pointer; width: 100%;
}
.aeo-pricing__cta--primary { background: var(--aeo-accent); border-color: var(--aeo-accent); color: var(--aeo-accent-ink); }
.aeo-pricing__cta:hover:not(:disabled) { opacity: 0.85; }
.aeo-pricing__cta:disabled { opacity: 0.5; cursor: not-allowed; }
.aeo-pricing__cta:focus-visible { outline: 2px solid var(--aeo-accent); outline-offset: 2px; }
`;

/** Mirrors the landing page's pricing section header hierarchy — eyebrow
 * tag, big title with an italicised accent phrase, centered subtitle —
 * scaled to the dashboard's own typography rather than the marketing
 * hero size, so it reads as part of the app, not a pasted-in section. */
export function PricingSectionHeader({ eyebrow = 'Pricing', title, accent, subtitle }) {
  return (
    <div className={s.head}>
      <div className={s.eyebrow}><span className={s.eyebrowDot} />{eyebrow}</div>
      <h2 className={s.title}>{title} {accent && <em>{accent}</em>}</h2>
      {subtitle && <p className={s.subtitle}>{subtitle}</p>}
    </div>
  );
}

export function PricingFooter() {
  return (
    <div className={s.foot}>
      Need SSO, SOC2, on-prem or volume pricing? <a href="#contact">Talk to sales →</a>
    </div>
  );
}

