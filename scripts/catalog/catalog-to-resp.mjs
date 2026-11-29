#!/usr/bin/env node
// Turn frontend/public/data/catalog/*.json into Valkey commands (RESP) on stdout,
// for `valkey-cli --pipe`. Key layout follows HACKATHON.md (Challenges 2 and 6).
//
// Usage: node scripts/catalog/catalog-to-resp.mjs [--previous FILE] | valkey-cli --pipe
//   --previous FILE  Output of `SMEMBERS catalog:keys` from an earlier seed. Products and brand
//                    sets from that seed that are no longer in the catalog are deleted.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA = path.join(ROOT, 'frontend', 'public', 'data', 'catalog');
const load = (name) => JSON.parse(readFileSync(path.join(DATA, name), 'utf8'));

const categories = load('categories.json');
const vendors = load('vendors.json');
const products = load('products.json');

const prevIdx = process.argv.indexOf('--previous');
const previous = prevIdx > 0
  ? readFileSync(process.argv[prevIdx + 1], 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)
  : [];

const out = [];
const cmd = (...args) => {
  const parts = [`*${args.length}\r\n`];
  for (const a of args) {
    const s = String(a);
    parts.push(`$${Buffer.byteLength(s)}\r\n${s}\r\n`);
  }
  out.push(parts.join(''));
};

// Recreate the search index from scratch (the DROPINDEX error on a fresh server is expected).
cmd('FT.DROPINDEX', 'idx:products');

// Remove what an earlier seed wrote and this catalog no longer has, then rebuild the derived indexes.
const productIds = new Set(products.map((p) => p.id));
for (const key of previous) {
  if (key.startsWith('product:') && !productIds.has(key)) cmd('DEL', key, `stock:${key}`);
  if (key.startsWith('brand_products:') || key.startsWith('category_products:')) cmd('DEL', key);
}
cmd('DEL', 'price_index', 'catalog:keys');

// Categories: JSON documents plus the Path Hash tree for breadcrumbs and menus.
cmd('DEL', 'category_tree');
for (const c of categories) {
  cmd('JSON.SET', c.id, '$', JSON.stringify(c));
  cmd('PHSET', 'category_tree', c.path, 'FIELDS', '3', 'id', c.id, 'name', c.name, 'slug', c.slug);
}

for (const v of vendors) cmd('JSON.SET', v.id, '$', JSON.stringify(v));

const parentOf = new Map(categories.map((c) => [c.id, c.parentId]));
for (const p of products) {
  cmd('JSON.SET', p.id, '$', JSON.stringify(p));
  cmd('SET', `stock:${p.id}`, String(p.inventory.quantity - p.inventory.reserved));
  // Listing indexes: newest first per category (and its parent), by brand, by price (paise).
  cmd('ZADD', `category_products:${p.categoryId}`, String(p.createdAtTs), p.id);
  const parent = parentOf.get(p.categoryId);
  if (parent) cmd('ZADD', `category_products:${parent}`, String(p.createdAtTs), p.id);
  cmd('SADD', `brand_products:${p.brand}`, p.id);
  cmd('ZADD', 'price_index', String(p.price.amount * 100), p.id);
}

// Remember what this seed owns, for the next run.
const owned = [
  ...products.map((p) => p.id),
  ...new Set(products.map((p) => `brand_products:${p.brand}`)),
  ...new Set(products.flatMap((p) => [`category_products:${p.categoryId}`, `category_products:${parentOf.get(p.categoryId)}`])),
];
for (let i = 0; i < owned.length; i += 500) cmd('SADD', 'catalog:keys', ...owned.slice(i, i + 500));

// Full-text index from HACKATHON.md Challenge 6.
cmd(
  'FT.CREATE', 'idx:products', 'ON', 'JSON', 'PREFIX', '1', 'product:',
  'FILTER', "@status == 'active'",
  'SCORE_FIELD', '$.popularity',
  'LANGUAGE', 'ENGLISH',
  'SCHEMA',
  '$.name', 'AS', 'name', 'TEXT',
  '$.description', 'AS', 'description', 'TEXT',
  '$.brand', 'AS', 'brand', 'TAG', 'SORTABLE',
  '$.searchTags', 'AS', 'tags', 'TAG', 'SEPARATOR', ',',
  '$.categoryId', 'AS', 'categoryId', 'TAG',
  '$.price.amount', 'AS', 'price', 'NUMERIC', 'SORTABLE',
  '$.ratings.average', 'AS', 'rating', 'NUMERIC', 'SORTABLE',
  '$.status', 'AS', 'status', 'TAG',
  '$.createdAtTs', 'AS', 'createdAt', 'NUMERIC', 'SORTABLE',
);

process.stdout.write(out.join(''));
console.error(`commands: ${out.length} (categories ${categories.length}, vendors ${vendors.length}, products ${products.length})`);
