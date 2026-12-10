import { useSyncExternalStore } from 'react';
import { DEMO_USER, getSession, useSession } from './auth';

// Mock profiles, orders and delivery tracking, kept per signed-in account in localStorage; there is
// no backend yet. Order status is derived from the clock, so an order "ships" and "arrives" by itself.
// Time runs at demo speed: a whole delivery takes 1.5 to 3 minutes.
const KEY = 'valkey-shop:accounts:v2';
const LEGACY_KEY = 'valkey-shop:account:v1'; // single shared account from before sign-in existed

export const EXPRESS_EXTRA = 150; // catalog currency (INR); on top of the cart's delivery fee

export const SHIPPING = {
  standard: { label: 'Standard', eta: '3 to 5 business days', extra: 0, at: [0, 20, 45, 75, 150] },
  express: { label: 'Express', eta: 'Next day', extra: EXPRESS_EXTRA, at: [0, 10, 25, 40, 90] },
};

export const STAGES = [
  { key: 'confirmed', label: 'Order confirmed', icon: 'ph-check-circle' },
  { key: 'packed', label: 'Packed at warehouse', icon: 'ph-package' },
  { key: 'shipped', label: 'Shipped', icon: 'ph-airplane-tilt' },
  { key: 'out_for_delivery', label: 'Out for delivery', icon: 'ph-car-profile' },
  { key: 'delivered', label: 'Delivered', icon: 'ph-house-line' },
];

// Address fields start empty for new accounts; the demo account gets a sample address.
const EMPTY_PROFILE = { firstName: '', lastName: '', email: '', phone: '', country: '', line1: '', line2: '', city: '', region: '', postal: '' };
const DEMO_ADDRESS = { phone: '+1 415 555 0134', country: 'United States', line1: '221 Market Street', line2: 'Apt 4B', city: 'ValkeyLand', region: 'CA', postal: '94105' };

function defaultProfile(session) {
  const base = { ...EMPTY_PROFILE, email: session.email, firstName: session.firstName, lastName: session.lastName };
  return session.email === DEMO_USER.email ? { ...base, ...DEMO_ADDRESS } : base;
}

function readAll() {
  try {
    const all = JSON.parse(window.localStorage.getItem(KEY) ?? '{}');
    if (all && typeof all === 'object' && !Array.isArray(all)) {
      // Orders placed before sign-in existed move to the demo account once.
      const legacy = JSON.parse(window.localStorage.getItem(LEGACY_KEY) ?? 'null');
      if (legacy && Array.isArray(legacy.orders) && !all[DEMO_USER.email]) {
        all[DEMO_USER.email] = { profile: legacy.profile ?? {}, orders: legacy.orders };
        window.localStorage.setItem(KEY, JSON.stringify(all));
        window.localStorage.removeItem(LEGACY_KEY);
      }
      return all;
    }
  } catch {
    // Corrupt or disabled storage: start empty.
  }
  return {};
}

let all = readAll();
const listeners = new Set();
let cache = { key: null, value: null };

function commit(next) {
  all = next;
  cache = { key: null, value: null };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage disabled: changes last for this page view.
  }
  listeners.forEach((l) => l());
}
const subscribe = (l) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

const GUEST = Object.freeze({ signedIn: false, profile: { ...EMPTY_PROFILE }, orders: [] });

// The signed-in account's profile and orders; a guest has none.
export function getAccount() {
  const session = getSession();
  if (!session) return GUEST;
  if (cache.key === session.email && cache.value) return cache.value;
  const saved = all[session.email] ?? {};
  const value = {
    signedIn: true,
    email: session.email,
    profile: { ...defaultProfile(session), ...(saved.profile && typeof saved.profile === 'object' ? saved.profile : {}) },
    orders: Array.isArray(saved.orders) ? saved.orders : [],
  };
  cache = { key: session.email, value };
  return value;
}
export function useAccount() {
  useSession(); // re-render on sign-in and sign-out
  return useSyncExternalStore(subscribe, getAccount);
}

function requireEmail() {
  const s = getSession();
  if (!s) throw new Error('Sign in first');
  return s.email;
}
function updateMine(fn) {
  const email = requireEmail();
  const mine = getAccount();
  commit({ ...all, [email]: fn({ profile: mine.profile, orders: mine.orders }) });
}

export const updateProfile = (patch) => updateMine((a) => ({ ...a, profile: { ...a.profile, ...patch } }));
// Deletes the signed-in account's profile edits and orders.
export const resetAccount = () => {
  const email = requireEmail();
  const { [email]: _drop, ...rest } = all;
  commit(rest);
};
export const getOrder = (id) => getAccount().orders.find((o) => o.id === id);

// lines: [{ product, quantity }] as returned by useShop().totals.lines. Amounts are in catalog currency.
export function placeOrder({ lines, totals, shipping, payment, address, notes }, now = Date.now()) {
  if (!lines.length) throw new Error('Cart is empty');
  if (!SHIPPING[shipping]) throw new Error(`Unknown shipping method: ${shipping}`);
  const extra = SHIPPING[shipping].extra;
  const order = {
    id: `VK-${now.toString(36).toUpperCase()}`,
    createdAt: now,
    items: lines.map(({ product, quantity }) => ({
      id: product.id,
      name: product.name,
      image: (product.images.find((i) => i.isPrimary) ?? product.images[0])?.url ?? '',
      quantity,
      unitAmount: product.price.amount,
    })),
    subtotal: totals.subtotal,
    discount: totals.discount,
    delivery: totals.delivery + extra,
    total: totals.total + extra,
    shipping,
    payment,
    address,
    notes: notes ?? '',
  };
  updateMine((a) => ({ ...a, orders: [order, ...a.orders] }));
  return order;
}

// Where an order is at `now`. `delivery` is 0..1 while the car is on the road.
export function statusAt(order, now = Date.now()) {
  const at = SHIPPING[order.shipping].at;
  const t = Math.max(0, (now - order.createdAt) / 1000);
  let index = 0;
  at.forEach((s, i) => {
    if (t >= s) index = i;
  });
  const driving = index === 3;
  const delivery = index >= 4 ? 1 : driving ? (t - at[3]) / (at[4] - at[3]) : 0;
  return {
    index,
    stage: STAGES[index],
    delivered: index === 4,
    delivery,
    secondsLeft: Math.max(0, Math.ceil(at[4] - t)),
    stageTimes: at.map((s) => order.createdAt + s * 1000),
  };
}

// Route on a 100 x 60 map: warehouse at the start, the customer at the end.
export const ROUTE = 'M8 50 L8 36 L30 36 L30 22 L58 22 L58 40 L80 40 L80 12 L92 12';
export const WAREHOUSE = { lat: 37.82, lon: -122.27, name: 'Valkey Fulfilment Center' };
// Map x/y to coordinates for the GEOADD line shown next to the map.
export const toGeo = ({ x, y }) => ({
  lon: +(-122.27 - (x / 100) * 0.13).toFixed(5),
  lat: +(37.82 - (y / 60) * 0.06).toFixed(5),
});
