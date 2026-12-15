import { useState, useEffect } from 'react';
import { BASE } from '../../../api/seoApi';
import { CURRENCIES, getCurrency, setCurrency, currencyQuery } from '../../../utils/currency';
import { priceView, YEARLY_DISCOUNT_PERCENT } from '../../../utils/billing';
import { JsonLd } from '../../../components/JsonLd';
import { buildSoftwareApplicationSchema } from '../schema';
import { scrollToSection } from '../scrollUtils';

const CHECK = (
  <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M13.5 4L6 11.5L2.5 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);


// Mirrors the public backend catalog for offline/error rendering. Normal
// renders use /payment/plans, which is the authoritative catalog for checkout.
const FALLBACK_PLANS = [
  {
    plan_id: 'starter', name: 'Starter', blurb: 'For small businesses getting started', highlight: false,
    ranking_prompts: 3, tracked_prompts: 9,
    features: [
      '1 domain',
      '3 posts a week on Facebook, Instagram, LinkedIn & Google Business Profile',
      '2 reels a month · Instagram & YouTube',
      '2 blogs a month',
      'Competitor analysis (2 competitors)',
    ],
  },
  {
    plan_id: 'growth', name: 'Growth', blurb: 'For businesses ready to grow every week', highlight: true,
    ranking_prompts: 6, tracked_prompts: 18,
    features: [
      '1 domain',
      '5 posts a week on Facebook, Instagram, LinkedIn & Google Business Profile',
      '2 reels a week · Instagram & YouTube',
      '2 blogs a week',
      'Weekly audit with automatic site fixes',
      'Competitor analysis (3 competitors)',
      '5 backlinks a month',
    ],
  },
  {
    plan_id: 'scale', name: 'Scale', blurb: 'For brands that want to promote fully', highlight: false,
    ranking_prompts: 10, tracked_prompts: 30,
    features: [
      '1 domain',
      '7 posts a week on Facebook, Instagram, LinkedIn & Google Business Profile',
      '3 reels a week · Instagram & YouTube',
      '4 blogs a week',
      'Weekly audit with automatic site fixes',
      'Competitor analysis (5 competitors)',
      '8 backlinks a month',
      '10 forum submissions a month',
    ],
  },
  {
    plan_id: 'agency', name: 'Agency', blurb: 'For agencies managing several brands', highlight: false,
    ranking_prompts: 10, tracked_prompts: 30, per_brand: true, brands_included: 3,
    features: [
      '4 domains, one account',
      'Per brand: 5 posts a week on Facebook, Instagram, LinkedIn & Google Business Profile',
      'Per brand: 2 reels and 2 blogs a week',
      'Per brand: weekly audit with automatic site fixes',
      'Per brand: 5 backlinks and 10 forum submissions a month',
    ],
  },
];

const FALLBACK_AMOUNTS = { SGD: ['50', '150', '250', '500'], USD: ['39', '119', '195', '389'], INR: ['4000', '9999', '16499', '32999'] };
const FALLBACK_EXTRA_BRAND = { SGD: '120', USD: '95', INR: '7999' };
const localizedFallback = (currency) => FALLBACK_PLANS.map((p, i) => ({
  ...p, currency, amount: FALLBACK_AMOUNTS[currency][i], extra_brand_price: p.per_brand ? FALLBACK_EXTRA_BRAND[currency] : null,
}));

// Per currency, the plans are fetched once per visit and kept, so opening the Pricing tab again shows them at once.
const plansCache = {};
const plansRequest = {};

/** Starts loading the plans early (the landing page calls this on open), so they are usually ready before Pricing is opened. */
export function preloadPlans(currency = getCurrency()) {
  if (plansCache[currency]) return Promise.resolve(plansCache[currency]);
  if (!plansRequest[currency]) {
    plansRequest[currency] = fetch(`${BASE}/payment/plans?${currencyQuery(currency)}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`status ${res.status}`))))
      .then((data) => data.plans || localizedFallback(currency))
      .catch((err) => {
        console.error('[Pricing] Could not load plans from', `${BASE}/payment/plans`, '—', err.message);
        return localizedFallback(currency);
      })
      .then((list) => { plansCache[currency] = list; return list; });
  }
  return plansRequest[currency];
}

export default function Pricing({ onStartTrial, initialPlans }) {
  const [plans, setPlans] = useState(initialPlans || plansCache[getCurrency()]);
  const [billing, setBilling] = useState('monthly');
  const [pending, setPending] = useState('');     // the currency whose prices are still loading
  const shownCurrency = pending || plans?.[0]?.currency;

  useEffect(() => {
    if (plans) return undefined;
    let live = true;
    preloadPlans().then((list) => { if (live) setPlans(list); });
    return () => { live = false; };
    // eslint-disable-next-line
  }, []);

  const changeCurrency = async (code) => {
    if (pending || code === shownCurrency) return;
    setCurrency(code);
    setPending(code);
    setPlans(await preloadPlans(code));
    setPending('');
  };

  return (
    <section id="pricing" className="sec tint bordered">
      <JsonLd data={buildSoftwareApplicationSchema(plans)} />
      <div className="sec-in">
        <div className="sec-head center">
          <span className="eyebrow">Pricing</span>
          <h2>Pricing Plans &amp; Features</h2>
        </div>

        {!plans && <p className="price-loading">Loading plans…</p>}

        {plans && plans.length > 0 && (
          <div className="price-options">
            <div className="price-cycle" role="tablist" aria-label="Billing period">
              <button type="button" role="tab" aria-selected={billing === 'monthly'} className={billing === 'monthly' ? 'on' : ''} onClick={() => setBilling('monthly')}>Monthly</button>
              <button type="button" role="tab" aria-selected={billing === 'yearly'} className={billing === 'yearly' ? 'on' : ''} onClick={() => setBilling('yearly')}>
                Yearly <span className="price-save">Save {YEARLY_DISCOUNT_PERCENT}%</span>
              </button>
            </div>
            <div className="price-cycle price-currency" role="group" aria-label="Currency">
              {CURRENCIES.map((code) => (
                <button key={code} type="button" aria-pressed={shownCurrency === code} disabled={!!pending} className={shownCurrency === code ? 'on' : ''} onClick={() => changeCurrency(code)}>{code}</button>
              ))}
            </div>
          </div>
        )}

        {plans && plans.length > 0 && (
          <div className={'price-grid' + (pending ? ' is-switching' : '')} aria-busy={!!pending}>
            {plans.map((plan) => {
              const v = priceView(plan, billing);
              const symbol = v.symbol;
              return (
                <div key={plan.plan_id} className={'price-card' + (plan.highlight ? ' pop' : '')}>
                  <div className="tier-row">
                    <div className="tier">{plan.name}</div>
                    {v.yearly && <span className="price-off">{v.save}% OFF</span>}
                  </div>
                  {plan.highlight && <span className="price-badge">Most popular</span>}
                  <p className="desc">{plan.blurb}</p>
                  <div className="amount">
                    <span className="cur">{symbol}</span>
                    <span className="num">{v.perMonth}</span>
                    <span className="per">/month</span>
                  </div>
                  {plan.per_brand && (
                    <div className="billed">From · {plan.brands_included} brands included{plan.extra_brand_price ? ` · +${symbol}${plan.extra_brand_price} per extra brand` : ''}</div>
                  )}
                  <div className="billed">{v.billed}</div>
                  {v.yearly && (
                    <div className="price-math">
                      {v.rows.map(r => <div key={r.label} className={'row' + (r.kind ? ' ' + r.kind : '')}><span>{r.label}</span><span>{r.value}</span></div>)}
                    </div>
                  )}
                  {plan.ranking_prompts != null && (
                    <div className="price-prompts">
                      <div><b>{plan.ranking_prompts}</b> ranking prompts{plan.per_brand ? ' per brand' : ''}</div>
                      <div><b>{plan.tracked_prompts}</b> tracked prompts{plan.per_brand ? ' per brand' : ''}</div>
                    </div>
                  )}
                  <ul>
                    {plan.features.map((feature) => (
                      <li key={feature}>{CHECK}{feature}</li>
                    ))}
                  </ul>
                  {plan.per_brand ? (
                    <a className="btn btn-ghost-light" href="#cta" onClick={(e) => scrollToSection('cta', e)}>Talk to us</a>
                  ) : (
                    <a
                      className={'btn' + (plan.highlight ? ' btn-primary' : ' btn-ghost-light')}
                      href="#cta" onClick={(e) => { e.preventDefault(); onStartTrial?.(plan.plan_id); }}
                    >
                      Get started
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <p className="price-note">
          Need more domains or a custom rollout? <button type="button" onClick={(e) => scrollToSection('cta', e)}>Talk to us</button>.
        </p>
      </div>
    </section>
  );
}
