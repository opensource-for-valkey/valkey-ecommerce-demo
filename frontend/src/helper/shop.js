import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { formatPrice, useCatalog } from './catalog';

// Client-side cart and wishlist, kept in localStorage so they survive reloads.
// This is the stand-in until a team builds the Valkey-backed cart (HACKATHON.md, Challenge 3):
// the shapes match a cart hash (productId -> quantity) and a wishlist set of product IDs.
const STORAGE_KEY = 'valkey-shop:v1';

// Demo coupon so the coupon box works; real coupon rules belong to the backend.
export const DEMO_COUPONS = {
  VALKEY10: { code: 'VALKEY10', percent: 10, maxDiscount: 1000, minOrder: 999 },
};
export const FREE_DELIVERY_FROM = 999;
export const DELIVERY_FEE = 49;
export const GST_RATE = 0.18; // shown as included in prices

function readState() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const s = raw ? JSON.parse(raw) : {};
    const cart = s.cart && typeof s.cart === 'object' ? s.cart : {};
    const wishlist = Array.isArray(s.wishlist) ? s.wishlist : [];
    return { cart, wishlist, coupon: typeof s.coupon === 'string' ? s.coupon : null };
  } catch {
    return { cart: {}, wishlist: [], coupon: null };
  }
}

const ShopContext = createContext(null);

export function ShopProvider({ children }) {
  const [state, setState] = useState(readState);
  const { catalog } = useCatalog();

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Storage full or disabled: the cart still works for this page view.
    }
  }, [state]);

  // Keep tabs in sync.
  useEffect(() => {
    const onStorage = (e) => e.key === STORAGE_KEY && setState(readState());
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const byId = useMemo(() => new Map((catalog?.products ?? []).map((p) => [p.id, p])), [catalog]);
  const available = useCallback((id) => {
    const p = byId.get(id);
    return p ? Math.max(0, p.inventory.quantity - p.inventory.reserved) : 0;
  }, [byId]);

  const setQuantity = useCallback((id, qty) => {
    setState((s) => {
      const cart = { ...s.cart };
      const max = catalog ? available(id) : Infinity;
      const q = Math.min(Math.max(0, Math.floor(qty)), max);
      if (q > 0) cart[id] = q;
      else delete cart[id];
      return { ...s, cart };
    });
  }, [available, catalog]);

  const addToCart = useCallback((id, qty = 1) => {
    if (!id) return;
    setState((s) => {
      const max = catalog ? available(id) : Infinity;
      const q = Math.min((s.cart[id] ?? 0) + qty, max);
      if (q <= 0) return s;
      return { ...s, cart: { ...s.cart, [id]: q } };
    });
  }, [available, catalog]);

  const removeFromCart = useCallback((id) => setQuantity(id, 0), [setQuantity]);
  const clearCart = useCallback(() => setState((s) => ({ ...s, cart: {}, coupon: null })), []);

  const toggleWishlist = useCallback((id) => {
    if (!id) return;
    setState((s) => ({
      ...s,
      wishlist: s.wishlist.includes(id) ? s.wishlist.filter((x) => x !== id) : [id, ...s.wishlist],
    }));
  }, []);
  const removeFromWishlist = useCallback((id) => setState((s) => ({ ...s, wishlist: s.wishlist.filter((x) => x !== id) })), []);

  const applyCoupon = useCallback((code) => {
    const c = DEMO_COUPONS[String(code).trim().toUpperCase()];
    if (!c) return { ok: false, message: 'That coupon code is not valid.' };
    setState((s) => ({ ...s, coupon: c.code }));
    return { ok: true, message: `${c.code} applied: ${c.percent}% off orders over ${formatPrice(c.minOrder)}.` };
  }, []);
  const removeCoupon = useCallback(() => setState((s) => ({ ...s, coupon: null })), []);

  // Cart lines and totals, resolved against the catalog. Unknown IDs (an older catalog) are dropped.
  const totals = useMemo(() => {
    const lines = Object.entries(state.cart)
      .map(([id, quantity]) => ({ product: byId.get(id), quantity }))
      .filter((l) => l.product)
      .map((l) => ({ ...l, lineTotal: l.product.price.amount * l.quantity }));
    const subtotal = lines.reduce((sum, l) => sum + l.lineTotal, 0);
    const coupon = state.coupon ? DEMO_COUPONS[state.coupon] : null;
    const couponValid = coupon && subtotal >= coupon.minOrder;
    const discount = couponValid ? Math.min(Math.round((subtotal * coupon.percent) / 100), coupon.maxDiscount) : 0;
    const afterDiscount = subtotal - discount;
    const delivery = lines.length === 0 || afterDiscount >= FREE_DELIVERY_FROM ? 0 : DELIVERY_FEE;
    const total = afterDiscount + delivery;
    const gstIncluded = Math.round(afterDiscount - afterDiscount / (1 + GST_RATE));
    return { lines, subtotal, coupon, couponValid, discount, delivery, total, gstIncluded };
  }, [state.cart, state.coupon, byId]);

  const value = useMemo(() => ({
    cart: state.cart,
    wishlist: state.wishlist,
    cartCount: Object.values(state.cart).reduce((a, b) => a + b, 0),
    wishlistCount: state.wishlist.length,
    totals,
    available,
    addToCart,
    setQuantity,
    removeFromCart,
    clearCart,
    toggleWishlist,
    removeFromWishlist,
    inWishlist: (id) => state.wishlist.includes(id),
    applyCoupon,
    removeCoupon,
  }), [state, totals, available, addToCart, setQuantity, removeFromCart, clearCart, toggleWishlist, removeFromWishlist, applyCoupon, removeCoupon]);

  return React.createElement(ShopContext.Provider, { value }, children);
}

export function useShop() {
  const ctx = useContext(ShopContext);
  if (!ctx) throw new Error('useShop must be used inside <ShopProvider>');
  return ctx;
}
