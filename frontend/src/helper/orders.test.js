import { beforeEach, expect, test } from 'vitest';
import { register, resetAuth, signOut } from './auth';
import { getAccount, placeOrder, resetAccount, statusAt, toGeo, updateProfile, SHIPPING } from './orders';

const product = { id: 'product:1', name: 'Mug', images: [{ url: '/m.jpg', isPrimary: true }], price: { amount: 500 } };
const cart = { lines: [{ product, quantity: 2 }], totals: { subtotal: 1000, discount: 0, delivery: 0, total: 1000 } };
const T0 = 1_800_000_000_000;

beforeEach(async () => {
  resetAuth();
  await register({ firstName: 'Alex', lastName: 'Rivera', email: 'alex@example.com', password: 'longenough' });
});

test('placing an order records items, totals and express surcharge', () => {
  const o = placeOrder({ ...cart, shipping: 'express', payment: 'card', address: {} }, T0);
  expect(o.items).toEqual([{ id: 'product:1', name: 'Mug', image: '/m.jpg', quantity: 2, unitAmount: 500 }]);
  expect(o.total).toBe(1000 + SHIPPING.express.extra);
  expect(getAccount().orders[0].id).toBe(o.id);
});

test('an empty cart cannot be ordered', () => {
  expect(() => placeOrder({ lines: [], totals: {}, shipping: 'standard' })).toThrow();
});

test('status follows the clock and the car moves only while out for delivery', () => {
  const o = placeOrder({ ...cart, shipping: 'express', payment: 'card', address: {} }, T0);
  expect(statusAt(o, T0).stage.key).toBe('confirmed');
  expect(statusAt(o, T0 + 26_000).stage.key).toBe('shipped');
  const mid = statusAt(o, T0 + 65_000);
  expect(mid.stage.key).toBe('out_for_delivery');
  expect(mid.delivery).toBeCloseTo(0.5);
  const done = statusAt(o, T0 + 91_000);
  expect(done.delivered).toBe(true);
  expect(done.delivery).toBe(1);
  expect(done.secondsLeft).toBe(0);
});

test('profile edits are kept and reset restores the defaults', () => {
  updateProfile({ firstName: 'Sam' });
  expect(getAccount().profile.firstName).toBe('Sam');
  resetAccount();
  expect(getAccount().profile.firstName).toBe('Alex');
});

test('each account sees only its own orders; guests see none', async () => {
  placeOrder({ ...cart, shipping: 'standard', payment: 'card', address: {} }, T0);
  expect(getAccount().orders).toHaveLength(1);
  await register({ firstName: 'Bo', email: 'bo@example.com', password: 'longenough' });
  expect(getAccount().orders).toHaveLength(0);
  signOut();
  expect(getAccount()).toMatchObject({ signedIn: false, orders: [] });
  expect(() => placeOrder({ ...cart, shipping: 'standard', payment: 'card', address: {} })).toThrow();
});

test('map points convert to coordinates', () => {
  expect(toGeo({ x: 0, y: 0 })).toEqual({ lon: -122.27, lat: 37.82 });
});
