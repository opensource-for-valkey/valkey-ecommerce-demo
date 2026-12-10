import { useSyncExternalStore } from 'react';

// Display currency for the demo. Catalog prices are stored in INR (see ATTRIBUTION.md);
// the other currencies use fixed demo rates, not live FX. Order totals should come from the backend.
const KEY = 'valkey-shop:currency';
export const CATALOG_CURRENCY = 'INR';
export const CURRENCIES = {
  USD: { rate: 0.012, locale: 'en-US' },
  EUR: { rate: 0.011, locale: 'en-IE' },
  MXN: { rate: 0.21, locale: 'es-MX' },
  INR: { rate: 1, locale: 'en-IN' },
  JPY: { rate: 1.8, locale: 'ja-JP' },
};
const DEFAULT = 'USD';

function read() {
  try {
    const c = window.localStorage.getItem(KEY);
    return c && CURRENCIES[c] ? c : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

let current = read();
const listeners = new Set();

export const getCurrency = () => current;
export function setCurrency(code) {
  if (!CURRENCIES[code] || code === current) return;
  current = code;
  try {
    window.localStorage.setItem(KEY, code);
  } catch {
    // Storage disabled: the choice lasts for this page view.
  }
  listeners.forEach((l) => l());
}
const subscribe = (l) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const useCurrency = () => useSyncExternalStore(subscribe, getCurrency);

const formatters = {};
// Amount is in catalog currency (INR). Shows the code when the locale's own currency differs,
// so pesos do not look like dollars.
export function formatMoney(amount, code = current) {
  const { rate, locale } = CURRENCIES[code];
  formatters[code] ??= new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: code,
    currencyDisplay: code === 'MXN' ? 'code' : 'symbol',
    maximumFractionDigits: code === 'JPY' || code === 'INR' ? 0 : 2,
  });
  return formatters[code].format(amount * rate);
}
