import { useEffect, useMemo, useState } from 'react';

// Demo catalog built by scripts/import-catalog.sh from the Amazon Berkeley Objects
// dataset (Amazon.com, CC BY 4.0). Served as static files from public/data/catalog.
const BASE = `${process.env.PUBLIC_URL}/data/catalog`;

let cache;

async function fetchJson(name) {
  const res = await fetch(`${BASE}/${name}`);
  if (!res.ok) throw new Error(`Failed to load ${name}: HTTP ${res.status}`);
  return res.json();
}

export function loadCatalog() {
  if (!cache) {
    cache = Promise.all([fetchJson('products.json'), fetchJson('categories.json'), fetchJson('vendors.json')])
      .then(([products, categories, vendors]) => ({ products, categories, vendors }))
      .catch((err) => {
        cache = undefined; // allow a retry on the next mount
        throw err;
      });
  }
  return cache;
}

export function useCatalog() {
  const [state, setState] = useState({ catalog: null, error: null });
  useEffect(() => {
    let alive = true;
    loadCatalog().then(
      (catalog) => alive && setState({ catalog, error: null }),
      (error) => alive && setState({ catalog: null, error }),
    );
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
export const formatPrice = (amount) => inr.format(amount);

export const formatCount = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

// ---------------------------------------------------------------- products for page sections
// Each template section asks for `count` products by name. The section name picks a theme
// (newest, discounted, grocery, ...) and an offset, so sections show different products.
const BLANK_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
const PLACEHOLDER = { id: '', url: '/shop', img: BLANK_IMAGE, name: '', price: '', oldPrice: '', rating: '', reviews: '', vendor: '', brand: '' };

const byPopularity = (a, b) => b.popularity - a.popularity;
const THEMES = [
  [/new|arrival|recent|latest/i, (ps) => ps.slice().sort((a, b) => b.createdAtTs - a.createdAtTs)],
  [/deal|sale|offer|flash|discount/i, (ps) => ps.filter((p) => p.price.compareAt).sort(byPopularity)],
  [/organic|grocery/i, (ps, cats) => ps.filter((p) => cats.get(p.categoryId) === 'grocery').sort(byPopularity)],
  [/best|top.?sell/i, (ps) => ps.slice().sort((a, b) => b.ratings.count - a.ratings.count)],
  [/featured|short|rated/i, (ps) => ps.slice().sort((a, b) => b.ratings.average - a.ratings.average || b.ratings.count - a.ratings.count)],
];

function hashOffset(key, n) {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return n ? h % n : 0;
}

function toCard(p, vendors) {
  const image = p.images.find((i) => i.isPrimary) ?? p.images[0];
  return {
    id: p.id,
    url: `/product-details?id=${encodeURIComponent(p.id)}`,
    img: image?.url ?? BLANK_IMAGE,
    name: p.name,
    price: formatPrice(p.price.amount),
    oldPrice: p.price.compareAt ? formatPrice(p.price.compareAt) : '',
    rating: p.ratings.average.toFixed(1),
    reviews: formatCount(p.ratings.count),
    vendor: vendors.get(p.vendorId) ?? '',
    brand: p.brand,
  };
}

export function pickProducts(catalog, section, count) {
  const topSlug = new Map();
  const bySlug = new Map(catalog.categories.map((c) => [c.id, c]));
  for (const c of catalog.categories) topSlug.set(c.id, c.parentId ? bySlug.get(c.parentId).slug : c.slug);
  const vendors = new Map(catalog.vendors.map((v) => [v.id, v.name]));
  const theme = THEMES.find(([re]) => re.test(section));
  let pool = theme ? theme[1](catalog.products, topSlug) : catalog.products.slice().sort(byPopularity);
  if (pool.length < count) pool = catalog.products.slice().sort(byPopularity);
  // Themed sections start with their best matches; the others start at a section-specific offset.
  const start = theme ? 0 : hashOffset(section, pool.length);
  return Array.from({ length: count }, (_, i) => toCard(pool[(start + i) % pool.length], vendors));
}

// Products for a template section. Returns placeholders until the catalog has loaded.
export function useCatalogProducts(section, count) {
  const { catalog } = useCatalog();
  return useMemo(
    () => (catalog ? pickProducts(catalog, section, count) : Array.from({ length: count }, () => PLACEHOLDER)),
    [catalog, section, count],
  );
}

// Top-level categories for category sliders: name, link, product count, a product image and
// the subcategory names. Returns placeholders until the catalog has loaded.
export function useCatalogCategories(count) {
  const { catalog } = useCatalog();
  return useMemo(() => {
    if (!catalog) return Array.from({ length: count }, () => ({ ...PLACEHOLDER, count: '', children: [] }));
    const byId = new Map(catalog.categories.map((c) => [c.id, c]));
    const top = catalog.categories.filter((c) => !c.parentId);
    const cards = top.map((c) => {
      const products = catalog.products
        .filter((p) => p.categoryId === c.id || byId.get(p.categoryId)?.parentId === c.id)
        .sort(byPopularity);
      return {
        id: c.id,
        url: `/shop?category=${c.slug}`,
        img: products[0]?.images[0]?.url ?? BLANK_IMAGE,
        name: c.name,
        count: products.length,
        children: c.children.map((id) => ({ name: byId.get(id).name, url: `/shop?category=${byId.get(id).slug}` })),
      };
    });
    return Array.from({ length: count }, (_, i) => cards[i % cards.length]);
  }, [catalog, count]);
}
