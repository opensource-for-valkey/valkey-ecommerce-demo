import React from 'react';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ShopProvider, useShop } from './shop';
import CartSection from '../components/CartSection';
import WishListSection from '../components/WishListSection';

const product = (id, amount, quantity, extra = {}) => ({
  id,
  sku: `SKU-${id}`,
  name: `Product ${id}`,
  brand: 'Brand',
  categoryId: 'category:c',
  vendorId: 'vendor:v',
  price: { amount, currency: 'INR', compareAt: null },
  images: [{ url: `/img/${id}.jpg`, alt: `Product ${id}`, isPrimary: true }],
  inventory: { quantity, reserved: 0, warehouse: 'HYD-WH-01' },
  ratings: { average: 4.2, count: 10 },
  popularity: 0.5,
  ...extra,
});

const CATALOG = {
  'products.json': [product('product:a', 400, 3), product('product:b', 1200, 10), product('product:c', 99, 0)],
  'categories.json': [{ id: 'category:c', name: 'Cat', slug: 'cat', parentId: null, children: [] }],
  'vendors.json': [{ id: 'vendor:v', name: 'Vendor', rating: 4.5, logo: null }],
  'brands.json': [],
};

beforeEach(() => {
  window.localStorage.clear();
  global.fetch = jest.fn((url) => {
    const name = url.split('/').pop();
    return Promise.resolve({ ok: true, json: () => Promise.resolve(CATALOG[name]) });
  });
});

let shop;
const Probe = () => {
  shop = useShop();
  return null;
};

async function renderShop(ui = null) {
  render(
    <MemoryRouter>
      <ShopProvider>
        <Probe />
        {ui}
      </ShopProvider>
    </MemoryRouter>,
  );
  // Wait for the catalog so stock limits apply.
  await waitFor(() => expect(shop.available('product:b')).toBe(10));
}

test('adds to the cart, capped at the available stock', async () => {
  await renderShop();
  act(() => shop.addToCart('product:a', 2));
  act(() => shop.addToCart('product:a', 5));
  expect(shop.cart['product:a']).toBe(3);
  expect(shop.cartCount).toBe(3);
});

test('does not add out-of-stock products', async () => {
  await renderShop();
  act(() => shop.addToCart('product:c'));
  expect(shop.cart['product:c']).toBeUndefined();
});

test('setting quantity to 0 removes the line', async () => {
  await renderShop();
  act(() => shop.addToCart('product:b', 2));
  act(() => shop.setQuantity('product:b', 0));
  expect(shop.cart).toEqual({});
});

test('charges delivery under the free-delivery threshold and applies the demo coupon', async () => {
  await renderShop();
  act(() => shop.addToCart('product:a', 1));
  expect(shop.totals.subtotal).toBe(400);
  expect(shop.totals.delivery).toBe(49);
  expect(shop.totals.total).toBe(449);

  let result;
  act(() => { result = shop.applyCoupon('valkey10'); });
  expect(result.ok).toBe(true);
  // Below the coupon's minimum order: no discount yet.
  expect(shop.totals.discount).toBe(0);

  act(() => shop.addToCart('product:b', 1));
  expect(shop.totals.subtotal).toBe(1600);
  expect(shop.totals.discount).toBe(160);
  expect(shop.totals.delivery).toBe(0);
  expect(shop.totals.total).toBe(1440);
});

test('rejects unknown coupons', async () => {
  await renderShop();
  let result;
  act(() => { result = shop.applyCoupon('FREEFORALL'); });
  expect(result.ok).toBe(false);
  expect(shop.totals.coupon).toBeNull();
});

test('toggles the wishlist and persists state to localStorage', async () => {
  await renderShop();
  act(() => shop.toggleWishlist('product:b'));
  act(() => shop.addToCart('product:b', 2));
  expect(shop.inWishlist('product:b')).toBe(true);
  const saved = JSON.parse(window.localStorage.getItem('valkey-shop:v1'));
  expect(saved.wishlist).toEqual(['product:b']);
  expect(saved.cart).toEqual({ 'product:b': 2 });
  act(() => shop.toggleWishlist('product:b'));
  expect(shop.wishlistCount).toBe(0);
});

test('cart page lists lines, totals and removes items', async () => {
  window.localStorage.setItem('valkey-shop:v1', JSON.stringify({ cart: { 'product:b': 2 }, wishlist: [] }));
  await renderShop(<CartSection />);
  expect(await screen.findAllByText('Product product:b')).not.toHaveLength(0);
  expect(screen.getAllByText('₹2,400').length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: /remove/i }));
  expect(await screen.findByText('Your cart is empty')).toBeInTheDocument();
});

test('wishlist page adds an item to the cart', async () => {
  window.localStorage.setItem('valkey-shop:v1', JSON.stringify({ cart: {}, wishlist: ['product:a'] }));
  await renderShop(<WishListSection />);
  fireEvent.click(await screen.findByRole('button', { name: /add to cart/i }));
  expect(shop.cart['product:a']).toBe(1);
  expect(await screen.findByText(/In your cart \(1\)/)).toBeInTheDocument();
});
