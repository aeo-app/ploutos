import { useSyncExternalStore } from 'react';
import { getBrowserCountry } from './geo';

export const CURRENCIES = ['INR', 'SGD', 'USD'];

const KEY = 'aeo_currency';
const COUNTRY_OF = { INR: 'IN', SGD: 'SG', USD: 'OTHER' };
const FROM_COUNTRY = { IN: 'INR', SG: 'SGD' };
const listeners = new Set();
let current = null;

const readSaved = () => {
  try { return window.localStorage.getItem(KEY); } catch (e) { return null; }   // storage can be blocked in private windows
};

/** The currency to show prices in: the one picked with the selector, otherwise the one of the visitor's country. */
export function getCurrency() {
  if (typeof window === 'undefined') return 'USD';
  if (!current) {
    const saved = readSaved();
    current = COUNTRY_OF[saved] ? saved : FROM_COUNTRY[getBrowserCountry()] || 'USD';
  }
  return current;
}

export function setCurrency(code) {
  if (!COUNTRY_OF[code] || code === getCurrency()) return;
  current = code;
  try { window.localStorage.setItem(KEY, code); } catch (e) { /* kept for this visit only */ }
  listeners.forEach((fn) => fn());
}

const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export const useCurrency = () => useSyncExternalStore(subscribe, getCurrency, getCurrency);

/** What the payment endpoints are sent. The matching country goes along so a server that does not know `currency` yet still uses the right price. */
export const currencyParams = (code = getCurrency()) => ({ currency: code, country: COUNTRY_OF[code] || 'OTHER' });
export const currencyQuery = (code) => new URLSearchParams(currencyParams(code)).toString();
