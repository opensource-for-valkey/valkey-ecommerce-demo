import { useEffect, useState } from 'react';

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
