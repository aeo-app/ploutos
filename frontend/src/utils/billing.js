// Monthly / Yearly pricing helpers shared by every pricing screen (landing page, checkout, billing, unlock dialog).
// The server decides every amount; this only chooses which of the two it already sent to show.
import { formatPlanAmount } from './geo';

export const CURRENCY_SYMBOLS = { USD: '$', SGD: 'SGD\u00A0', INR: '\u20B9', EUR: '\u20AC', GBP: '\u00A3' };
export const YEARLY_DISCOUNT_PERCENT = 20;

export const symbolFor = (currency) => CURRENCY_SYMBOLS[currency] || `${currency} `;

/** The yearly option of a plan: from the server (plan.yearly) or, offline, worked out as monthly x 12 less 20%. */
export function yearlyOf(plan) {
  if (plan.yearly) return plan.yearly;
  const m = parseFloat(plan.amount);
  if (!Number.isFinite(m)) return null;
  const full = m * 12;
  const raw = Math.round(full * (100 - YEARLY_DISCOUNT_PERCENT)) / 100;
  const total = plan.currency === 'INR' ? Math.floor(raw) : raw;   // same rounding as the server's INR prices
  return { amount: total.toFixed(2), per_month: (total / 12).toFixed(2), full_price: full.toFixed(2), discount_percent: YEARLY_DISCOUNT_PERCENT };
}

/** What to print on a plan card for the chosen billing: price per month, the billed line, and (yearly) the x12 and 20% breakdown. */
export function priceView(plan, billing) {
  const symbol = symbolFor(plan.currency);
  const y = billing === 'yearly' ? yearlyOf(plan) : null;
  if (!y) {
    return { yearly: false, symbol, perMonth: formatPlanAmount(plan.amount, plan.currency), billed: 'Billed monthly', was: null, save: null, math: null, rows: null };
  }
  const total = formatPlanAmount(y.amount, plan.currency);
  const was = formatPlanAmount(y.full_price, plan.currency);
  const monthly = formatPlanAmount(plan.amount, plan.currency);
  return {
    yearly: true, symbol,
    perMonth: formatPlanAmount(plan.currency === 'INR' ? Math.round(parseFloat(y.per_month)) : y.per_month, plan.currency),
    billed: `Billed ${symbol}${total} once a year`,
    was: `${symbol}${was}`,
    save: y.discount_percent,
    math: `${symbol}${monthly} \u00D7 12 = ${symbol}${was}, less ${y.discount_percent}% = ${symbol}${total}`,
    // The three lines of the yearly breakdown box: list price for 12 months, the 20% taken off, and what is paid each year.
    rows: [
      // "SGD 250 x 12 months" does not fit on one line; the total beside it names the currency
      { label: `${plan.currency === 'SGD' ? '' : symbol}${monthly} \u00D7 12 months`, value: `${symbol}${was}`, kind: '' },
      { label: `${y.discount_percent}% yearly discount`, value: `\u2212${symbol}${formatPlanAmount(parseFloat(y.full_price) - parseFloat(y.amount), plan.currency)}`, kind: 'off' },
      { label: 'You pay each year', value: `${symbol}${total}`, kind: 'pay' },
    ],
  };
}
