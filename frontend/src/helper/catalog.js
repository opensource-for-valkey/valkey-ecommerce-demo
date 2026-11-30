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
    cache = Promise.all(['products', 'categories', 'vendors', 'brands'].map((n) => fetchJson(`${n}.json`)))
      .then(([products, categories, vendors, brands]) => ({ products, categories, vendors, brands }))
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
const PLACEHOLDER = { id: '', url: '/shop', img: BLANK_IMAGE, name: '', shortName: '', price: '', oldPrice: '', rating: '', reviews: '', vendor: '', vendorLogo: BLANK_IMAGE, brand: '' };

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

const shortName = (name) => {
  const cut = name.split(/\s[-–|]\s|,\s|\s\(/)[0];
  return cut.length > 52 ? `${cut.slice(0, 50).replace(/\s+\S*$/, '')}…` : cut;
};

function toCard(p, vendors) {
  const image = p.images.find((i) => i.isPrimary) ?? p.images[0];
  return {
    id: p.id,
    url: `/product-details?id=${encodeURIComponent(p.id)}`,
    img: image?.url ?? BLANK_IMAGE,
    name: p.name,
    shortName: shortName(p.name),
    price: formatPrice(p.price.amount),
    oldPrice: p.price.compareAt ? formatPrice(p.price.compareAt) : '',
    rating: p.ratings.average.toFixed(1),
    reviews: formatCount(p.ratings.count),
    vendor: vendors.get(p.vendorId)?.name ?? '',
    vendorLogo: vendors.get(p.vendorId)?.logo ?? BLANK_IMAGE,
    brand: p.brand,
  };
}

export function pickProducts(catalog, section, count, { relatedTo } = {}) {
  const topSlug = new Map();
  const bySlug = new Map(catalog.categories.map((c) => [c.id, c]));
  for (const c of catalog.categories) topSlug.set(c.id, c.parentId ? bySlug.get(c.parentId).slug : c.slug);
  const vendors = new Map(catalog.vendors.map((v) => [v.id, v]));
  const related = relatedTo && catalog.products.find((p) => p.id === relatedTo);
  if (related) {
    // Same top-level category first (most popular), then the rest of the catalog.
    const top = topSlug.get(related.categoryId);
    const others = catalog.products.filter((p) => p.id !== related.id).sort(byPopularity);
    const pool = [...others.filter((p) => topSlug.get(p.categoryId) === top), ...others.filter((p) => topSlug.get(p.categoryId) !== top)];
    return Array.from({ length: count }, (_, i) => toCard(pool[i % pool.length], vendors));
  }
  const theme = THEMES.find(([re]) => re.test(section));
  let pool = theme ? theme[1](catalog.products, topSlug) : catalog.products.slice().sort(byPopularity);
  if (pool.length < count) pool = catalog.products.slice().sort(byPopularity);
  // Themed sections start with their best matches; the others start at a section-specific offset.
  const start = theme ? 0 : hashOffset(section, pool.length);
  return Array.from({ length: count }, (_, i) => toCard(pool[(start + i) % pool.length], vendors));
}

// Products for a template section. Returns placeholders until the catalog has loaded.
// Options: relatedTo (a product id) returns products from the same category first.
export function useCatalogProducts(section, count, { relatedTo } = {}) {
  const { catalog } = useCatalog();
  return useMemo(
    () => (catalog ? pickProducts(catalog, section, count, { relatedTo }) : Array.from({ length: count }, () => PLACEHOLDER)),
    [catalog, section, count, relatedTo],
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

// ---------------------------------------------------------------- banners
// Products for banners and promo art: only products that have a 640 px image (`largeUrl`).
// Options: categories (top-level slugs to draw from), deals (discounted first),
// sameCategory (all products from one top-level category, so one headline fits every image),
// distinctCategories (one product per category).


export function pickBanners(catalog, section, count, { categories, deals = false, sameCategory = false, distinctCategories = false } = {}) {
  const byId = new Map(catalog.categories.map((c) => [c.id, c]));
  const top = (p) => {
    const c = byId.get(p.categoryId);
    return c.parentId ? byId.get(c.parentId) : c;
  };
  let pool = catalog.products.filter((p) => p.images[0]?.largeUrl && (!categories || categories.includes(top(p).slug)));
  if (!pool.length) pool = catalog.products.filter((p) => p.images[0]?.largeUrl);
  pool.sort((a, b) => (deals ? (b.price.compareAt ? 1 : 0) - (a.price.compareAt ? 1 : 0) : 0) || b.popularity - a.popularity);
  let start = hashOffset(section, pool.length);
  if (sameCategory) {
    const groups = new Map();
    for (const p of pool) {
      const t = top(p).id;
      if (!groups.has(t)) groups.set(t, []);
      groups.get(t).push(p);
    }
    const keys = [...groups.keys()].filter((k) => groups.get(k).length >= count);
    if (keys.length) {
      pool = groups.get(keys[hashOffset(section, keys.length)]);
      start = 0;
    }
  }
  if (deals) start = hashOffset(section, Math.max(1, pool.filter((p) => p.price.compareAt).length));
  if (distinctCategories) {
    // The most popular product of each category, so every tile names a different category.
    const seen = new Set();
    pool = pool.filter((p) => !seen.has(top(p).id) && seen.add(top(p).id));
    start = hashOffset(section, pool.length);
  }
  const vendors = new Map(catalog.vendors.map((v) => [v.id, v]));
  return Array.from({ length: count }, (_, i) => {
    const p = pool[(start + i) % pool.length];
    const card = toCard(p, vendors);
    const t = top(p);
    const discount = p.price.compareAt ? Math.round((1 - p.price.amount / p.price.compareAt) * 100) : 0;
    return {
      ...card,
      img: p.images[0].largeUrl,
      shortName: shortName(p.name),
      category: t.name,
      categoryUrl: `/shop?category=${t.slug}`,
      discount,
      discountLabel: discount ? `${discount}% off` : 'New in',
    };
  });
}

export function useBannerProducts(section, count, options) {
  const { catalog } = useCatalog();
  const key = JSON.stringify(options ?? {});
  return useMemo(
    () => (catalog
      ? pickBanners(catalog, section, count, options)
      : Array.from({ length: count }, () => ({ ...PLACEHOLDER, shortName: '', category: '', categoryUrl: '/shop', discount: 0, discountLabel: '' }))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalog, section, count, key],
  );
}

// ---------------------------------------------------------------- vendors and brands
// Vendor and brand cards: name, text-badge logo (SVG), link. Cycles when a section has more
// slots than the catalog has vendors or brands. Returns placeholders until the catalog loads.
export function useCatalogVendors(count) {
  const { catalog } = useCatalog();
  return useMemo(() => {
    if (!catalog) return Array.from({ length: count }, () => ({ name: '', logo: BLANK_IMAGE, url: '/vendor', rating: '' }));
    const vendors = catalog.vendors.map((v) => ({
      name: v.name,
      logo: v.logo ?? BLANK_IMAGE,
      url: '/vendor-details',
      rating: v.rating.toFixed(1),
      products: v.totalProducts,
    }));
    return Array.from({ length: count }, (_, i) => vendors[i % vendors.length]);
  }, [catalog, count]);
}

export function useCatalogBrands(count) {
  const { catalog } = useCatalog();
  return useMemo(() => {
    if (!catalog) return Array.from({ length: count }, () => ({ name: '', logo: BLANK_IMAGE, url: '/shop' }));
    const brands = catalog.brands.map((b) => ({ name: b.name, logo: b.logo, url: `/shop?brand=${encodeURIComponent(b.name)}` }));
    return Array.from({ length: count }, (_, i) => brands[i % brands.length]);
  }, [catalog, count]);
}
