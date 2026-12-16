// Checks on the generated catalog in public/data/catalog.
import fs from 'fs';
import path from 'path';

const PUBLIC = path.join(__dirname, '..', '..', 'public');
const load = (name) => JSON.parse(fs.readFileSync(path.join(PUBLIC, 'data', 'catalog', name), 'utf8'));

const products = load('products.json');
const assetUrls = [
  ...products.flatMap((p) => p.images.flatMap((i) => [i.url, i.largeUrl])),
  ...load('vendors.json').map((v) => v.logo),
  ...load('brands.json').map((b) => b.logo),
].filter(Boolean);

// S3 behind CloudFront decodes "+" in a path as a space, so such files fail to load.
test('asset URLs use only URL-safe characters', () => {
  expect(assetUrls.filter((u) => !/^\/[A-Za-z0-9._/-]+$/.test(u))).toEqual([]);
});

test('every referenced asset file exists', () => {
  expect(assetUrls.filter((u) => !fs.existsSync(path.join(PUBLIC, u)))).toEqual([]);
});
