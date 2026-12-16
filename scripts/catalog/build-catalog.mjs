#!/usr/bin/env node
// Build the demo product catalog from the Amazon Berkeley Objects (ABO) dataset.
//
// Reads the ABO listings and image metadata (downloaded by scripts/import-catalog.sh),
// picks a deterministic sample per category, and writes:
//   frontend/public/data/catalog/{categories,vendors,products}.json
//   frontend/public/assets/products/abo/<image_id>.jpg   (ABO "small" images, up to 256 px)
//   frontend/public/assets/products/abo-large/<image_id>.jpg  (640 px banner images; needs ffmpeg)
//   frontend/public/assets/images/catalog/*.svg  (text badges standing in for vendor and brand logos)
//
// Names, descriptions, brands, attributes, keywords and images come from ABO
// (Amazon.com, CC BY 4.0). Prices, ratings, inventory, vendors and IDs are synthetic.
//
// Usage: node scripts/catalog/build-catalog.mjs --abo-dir .cache/abo [--per-category 12]

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT_DATA = path.join(ROOT, 'frontend', 'public', 'data', 'catalog');
const OUT_IMAGES = path.join(ROOT, 'frontend', 'public', 'assets', 'products', 'abo');
const OUT_LARGE = path.join(ROOT, 'frontend', 'public', 'assets', 'products', 'abo-large');
const OUT_BADGES = path.join(ROOT, 'frontend', 'public', 'assets', 'images', 'catalog');
const BADGE_URL_PATH = '/assets/images/catalog/';
const TOP_BRANDS = 12;
const IMAGE_BASE_URL = 'https://amazon-berkeley-objects.s3.amazonaws.com/images/small/';
const ORIGINAL_BASE_URL = 'https://amazon-berkeley-objects.s3.amazonaws.com/images/original/';
const IMAGE_URL_PATH = '/assets/products/abo/';
const LARGE_URL_PATH = '/assets/products/abo-large/';
// ABO image IDs can contain "+". S3 (and so CloudFront in front of it) decodes "+" in a URL path
// as a space, so those files 404/403. Image files are named with "+" replaced by "_", which
// never appears in ABO IDs.
const fileId = (imageId) => imageId.replace(/\+/g, '_');
const IMAGE_ID_BY_FILE = new Map();
// Banners need bigger photos than the 256 px "small" set: the most popular products of each
// top-level category also get a 640 px image, resized from the original with ffmpeg.
const LARGE_PER_CATEGORY = 6;
const LARGE_SIZE = 640;
const IMAGES_PER_PRODUCT = 2;

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const ABO_DIR = path.resolve(args['abo-dir'] ?? path.join(ROOT, '.cache', 'abo'));
const PER_CATEGORY = Number.parseInt(args['per-category'] ?? '12', 10);
if (!Number.isInteger(PER_CATEGORY) || PER_CATEGORY < 1 || PER_CATEGORY > 200) {
  throw new Error('--per-category must be an integer from 1 to 200');
}

// ---------------------------------------------------------------- taxonomy
// Top-level category -> subcategories -> ABO product_type values, with an INR price range.
const TAXONOMY = [
  { slug: 'furniture', name: 'Furniture', icon: 'armchair', children: [
    { slug: 'chairs', name: 'Chairs', types: ['CHAIR'], price: [4000, 25000] },
    { slug: 'sofas', name: 'Sofas', types: ['SOFA'], price: [20000, 90000] },
    { slug: 'tables', name: 'Tables', types: ['TABLE'], price: [3000, 30000] },
    { slug: 'stools-ottomans', name: 'Stools & Ottomans', types: ['STOOL_SEATING', 'OTTOMAN'], price: [2500, 15000] },
    { slug: 'headboards', name: 'Headboards', types: ['HEADBOARD'], price: [8000, 30000] },
  ] },
  { slug: 'home-decor', name: 'Home Décor', icon: 'house-line', children: [
    { slug: 'rugs', name: 'Rugs', types: ['RUG'], price: [1500, 20000] },
    { slug: 'wall-art', name: 'Wall Art', types: ['WALL_ART'], price: [800, 6000] },
    { slug: 'pillows', name: 'Pillows', types: ['PILLOW'], price: [400, 2500] },
    { slug: 'planters', name: 'Planters', types: ['PLANTER'], price: [300, 3000] },
  ] },
  { slug: 'lighting', name: 'Lighting', icon: 'lamp', children: [
    { slug: 'lamps', name: 'Lamps', types: ['LAMP'], price: [1200, 8000] },
    { slug: 'light-fixtures', name: 'Light Fixtures', types: ['LIGHT_FIXTURE'], price: [1500, 12000] },
  ] },
  { slug: 'kitchen-dining', name: 'Kitchen & Dining', icon: 'cooking-pot', children: [
    { slug: 'kitchenware', name: 'Kitchenware', types: ['KITCHEN'], price: [300, 5000] },
    { slug: 'drinkware', name: 'Drinkware', types: ['DRINKING_CUP'], price: [300, 2500] },
  ] },
  { slug: 'bed-bath', name: 'Bed & Bath', icon: 'bathtub', children: [
    { slug: 'bed-bath-essentials', name: 'Bed & Bath Essentials', types: ['HOME_BED_AND_BATH'], price: [400, 4000] },
  ] },
  { slug: 'shoes', name: 'Shoes', icon: 'sneaker', children: [
    { slug: 'casual-dress-shoes', name: 'Casual & Dress Shoes', types: ['SHOES'], price: [1200, 6000] },
    { slug: 'boots', name: 'Boots', types: ['BOOT'], price: [2500, 8000] },
    { slug: 'sandals', name: 'Sandals', types: ['SANDAL'], price: [800, 4000] },
  ] },
  { slug: 'jewelry', name: 'Jewelry', icon: 'diamond', children: [
    { slug: 'rings', name: 'Rings', types: ['FINERING'], price: [1500, 25000] },
    { slug: 'earrings', name: 'Earrings', types: ['FINEEARRING'], price: [1200, 20000] },
    { slug: 'necklaces-bracelets', name: 'Necklaces & Bracelets', types: ['FINENECKLACEBRACELETANKLET'], price: [1500, 30000] },
  ] },
  { slug: 'bags-travel', name: 'Bags & Travel', icon: 'handbag', children: [
    { slug: 'handbags', name: 'Handbags', types: ['HANDBAG'], price: [900, 6000] },
    { slug: 'luggage', name: 'Luggage', types: ['SUITCASE'], price: [2500, 15000] },
    { slug: 'hats', name: 'Hats', types: ['HAT'], price: [300, 1500] },
  ] },
  { slug: 'grocery', name: 'Grocery', icon: 'basket', children: [
    { slug: 'pantry', name: 'Pantry', types: ['GROCERY'], price: [80, 900] },
    { slug: 'coffee', name: 'Coffee', types: ['COFFEE'], price: [300, 1500] },
    { slug: 'spices-herbs', name: 'Spices & Herbs', types: ['HERB'], price: [50, 400] },
  ] },
  { slug: 'health-beauty', name: 'Health & Beauty', icon: 'heartbeat', children: [
    { slug: 'personal-care', name: 'Personal Care', types: ['HEALTH_PERSONAL_CARE', 'SKIN_CLEANING_AGENT'], price: [150, 1500] },
    { slug: 'beauty', name: 'Beauty', types: ['BEAUTY'], price: [150, 2000] },
    { slug: 'vitamins', name: 'Vitamins', types: ['VITAMIN'], price: [400, 2500] },
  ] },
  { slug: 'office', name: 'Office', icon: 'briefcase', children: [
    { slug: 'office-supplies', name: 'Office Supplies', types: ['OFFICE_PRODUCTS'], price: [100, 3000] },
  ] },
  { slug: 'pets', name: 'Pets', icon: 'paw-print', children: [
    { slug: 'pet-supplies', name: 'Pet Supplies', types: ['PET_SUPPLIES'], price: [200, 5000] },
  ] },
  { slug: 'sports-outdoors', name: 'Sports & Outdoors', icon: 'barbell', children: [
    { slug: 'fitness', name: 'Fitness', types: ['SPORTING_GOODS'], price: [300, 8000] },
    { slug: 'patio-garden', name: 'Patio & Garden', types: ['OUTDOOR_LIVING'], price: [1000, 40000] },
  ] },
  { slug: 'mobile-accessories', name: 'Mobile Accessories', icon: 'device-mobile', children: [
    { slug: 'phone-cases', name: 'Phone Cases', types: ['CELLULAR_PHONE_CASE'], price: [199, 799] },
  ] },
];

// Fictional ValkeyLand vendors (synthetic).
const VENDORS = [
  { name: 'Charminar Home Store', city: 'ValkeyLand', street: 'Pathergatti Road', postalCode: '500002', lat: 17.3616, lng: 78.4747 },
  { name: 'HITEC Living', city: 'ValkeyLand', street: 'Plot 15, HITEC City', postalCode: '500081', lat: 17.4435, lng: 78.3772 },
  { name: 'Banjara Style House', city: 'ValkeyLand', street: 'Road No. 12, Banjara Hills', postalCode: '500034', lat: 17.4156, lng: 78.4347 },
  { name: 'ValkeyLand Supply Co.', city: 'ValkeyLand', street: 'SD Road', postalCode: '500003', lat: 17.4399, lng: 78.4983 },
  { name: 'Gachibowli Goods', city: 'ValkeyLand', street: 'Old Mumbai Highway', postalCode: '500032', lat: 17.4401, lng: 78.3489 },
  { name: 'Kukatpally Bazaar', city: 'ValkeyLand', street: 'JNTU Road', postalCode: '500072', lat: 17.4948, lng: 78.3996 },
];
const WAREHOUSES = ['HYD-WH-01', 'HYD-WH-02', 'HYD-WH-03'];

// ---------------------------------------------------------------- deterministic helpers
const hashBytes = (s) => createHash('sha256').update(s).digest();
// Deterministic float in [0, 1) from a string and a salt.
const rand = (s, salt) => hashBytes(`${salt}:${s}`).readUInt32BE(0) / 2 ** 32;
const between = (s, salt, lo, hi) => lo + rand(s, salt) * (hi - lo);

// UUIDv7 (RFC 9562) with a chosen timestamp and hash-derived random bits, so IDs are stable across runs.
function uuidv7(ms, seed) {
  const b = Buffer.from(hashBytes(seed).subarray(0, 16));
  b.writeUIntBE(ms, 0, 6);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const slugify = (s) =>
  s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

const EN = (x) => (x.language_tag ?? '').startsWith('en_');
const firstEn = (field) => (field ?? []).find(EN)?.value?.toString().trim();
const allEn = (field) => (field ?? []).filter(EN).map((x) => x.value.toString().trim()).filter(Boolean);

const BRAND_PREFIX = /^(\[[^\]]*\]\s*|\(renewed\)\s*|amazon brand\s*[-–:]\s*)+/i;
const cleanName = (s) => s.replace(BRAND_PREFIX, '').replace(/\s+/g, ' ').trim();
const cleanBrand = (s) => (s ? s.replace(BRAND_PREFIX, '').trim() : undefined);
const MAX_MAIN_IMAGE_USES = 5;
// Skip fabric swatches, samples and bare model codes such as "PB72-1KLNLGN".
const looksLikeProductName = (name) =>
  name.length >= 12 && !/\b(swatch|sample)\b/i.test(name) && name.split(/\s+/).filter((w) => /[a-z]{2}/i.test(w)).length >= 3;
const JUNK_KEYWORDS = new Set(['placeholder', 'n/a', 'na', 'none', 'null', 'test']);
const roundPrice = (inr) => Math.max(49, Math.round(inr / 100) * 100 - 1); // e.g. 4399

// ---------------------------------------------------------------- read ABO
async function* readJsonLinesGz(file) {
  const rl = readline.createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
  for await (const line of rl) if (line.trim()) yield JSON.parse(line);
}

async function loadImages() {
  const file = path.join(ABO_DIR, 'images.csv.gz');
  if (!existsSync(file)) throw new Error(`Missing ${file}; run scripts/import-catalog.sh`);
  const images = new Map();
  const rl = readline.createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
  for await (const line of rl) {
    const [id, height, width, p] = line.trim().split(',');
    if (id === 'image_id' || !p) continue;
    images.set(id, { path: p, width: Number(width), height: Number(height) });
  }
  return images;
}

async function loadCandidates(images, typeToChild) {
  const dir = path.join(ABO_DIR, 'listings', 'metadata');
  if (!existsSync(dir)) throw new Error(`Missing ${dir}; run scripts/import-catalog.sh`);
  const byChild = new Map();
  // An image used as the main image of many listings is a placeholder ("Image coming soon") or a shared swatch.
  const mainImageUses = new Map();
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json.gz')).sort()) {
    for await (const d of readJsonLinesGz(path.join(dir, f))) {
      if (d.main_image_id) mainImageUses.set(d.main_image_id, (mainImageUses.get(d.main_image_id) ?? 0) + 1);
      const type = d.product_type?.[0]?.value;
      const child = typeToChild.get(type);
      const rawName = firstEn(d.item_name);
      if (!child || !rawName || !images.has(d.main_image_id)) continue;
      const name = cleanName(rawName);
      if (!looksLikeProductName(name)) continue;
      if (!byChild.has(child.slug)) byChild.set(child.slug, []);
      byChild.get(child.slug).push({ d, type, name });
    }
  }
  for (const [slug, list] of byChild) {
    byChild.set(slug, list.filter((c) => mainImageUses.get(c.d.main_image_id) <= MAX_MAIN_IMAGE_USES));
  }
  return byChild;
}

// ---------------------------------------------------------------- build
function pick(candidates, n) {
  // Stable order by hash of item_id; skip near-duplicate names (ABO has many colour/size variants).
  const seen = new Set();
  const out = [];
  for (const c of [...candidates].sort((a, b) => rand(a.d.item_id, 'order') - rand(b.d.item_id, 'order'))) {
    const key = c.name.toLowerCase().replace(/[^a-z]/g, '').slice(0, 28);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
    if (out.length === n) break;
  }
  return out;
}

function buildCategories() {
  const base = Date.UTC(2024, 0, 1);
  const categories = [];
  const childBySlug = new Map();
  TAXONOMY.forEach((top, i) => {
    const topId = `category:${uuidv7(base + i * 60000, `category:${top.slug}`)}`;
    const children = top.children.map((c, j) => {
      const id = `category:${uuidv7(base + i * 60000 + (j + 1) * 1000, `category:${top.slug}/${c.slug}`)}`;
      const child = { id, name: c.name, slug: c.slug, icon: top.icon, parentId: topId, path: `/${top.slug}/${c.slug}`, children: [] };
      childBySlug.set(c.slug, { ...c, category: child, top });
      return child;
    });
    categories.push({ id: topId, name: top.name, slug: top.slug, icon: top.icon, parentId: null, path: `/${top.slug}`, children: children.map((c) => c.id) }, ...children);
  });
  return { categories, childBySlug };
}

function buildVendors() {
  const base = Date.UTC(2024, 5, 15);
  return VENDORS.map((v, i) => ({
    id: `vendor:${uuidv7(base + i * 86400000, `vendor:${v.name}`)}`,
    name: v.name,
    slug: slugify(v.name),
    email: `support@${slugify(v.name)}.example.com`,
    phone: `+91-40${String(10000000 + Math.floor(rand(v.name, 'phone') * 89999999)).slice(0, 8)}`,
    logo: null,
    rating: Number(between(v.name, 'rating', 4.1, 4.9).toFixed(1)),
    totalProducts: 0,
    totalSales: Math.floor(between(v.name, 'sales', 2000, 20000)),
    address: { street: v.street, city: v.city, state: 'ValkeyLand', postalCode: v.postalCode, country: 'IN', lat: v.lat, lng: v.lng },
    verified: true,
    joinedAt: new Date(base + i * 86400000).toISOString(),
  }));
}

function buildProduct({ d, type, name }, child, vendors, images, slugs) {
  const itemId = d.item_id;
  const createdMs = Math.floor(between(itemId, 'created', Date.UTC(2025, 0, 1), Date.UTC(2026, 10, 1)));
  const id = `product:${uuidv7(createdMs, `product:${itemId}`)}`;

  let slug = slugify(name) || itemId.toLowerCase();
  if (slugs.has(slug)) slug = `${slug}-${itemId.toLowerCase()}`;
  slugs.add(slug);

  const bullets = allEn(d.bullet_point);
  const description = bullets.length ? bullets.join(' ') : name;
  const shortDescription = (bullets[0] ?? name).slice(0, 140);

  const [lo, hi] = child.price;
  const amount = roundPrice(between(itemId, 'price', lo, hi));
  const discounted = rand(itemId, 'sale') < 0.4;
  const compareAt = discounted ? roundPrice(amount * between(itemId, 'compare', 1.1, 1.45)) : null;
  // Cheap items can round back to the same price; only keep a real discount.
  const price = { amount, currency: 'INR', compareAt: compareAt && compareAt > amount ? compareAt : null };

  const imageIds = [d.main_image_id, ...(d.other_image_id ?? [])].filter((x) => images.has(x)).slice(0, IMAGES_PER_PRODUCT);
  for (const imageId of imageIds) IMAGE_ID_BY_FILE.set(fileId(imageId), imageId);
  const productImages = imageIds.map((imageId, i) => ({
    url: `${IMAGE_URL_PATH}${fileId(imageId)}${path.extname(images.get(imageId).path)}`,
    alt: i === 0 ? name : `${name}, view ${i + 1}`,
    isPrimary: i === 0,
  }));

  const attributes = {};
  const put = (k, v) => { if (v) attributes[k] = v.slice(0, 80); };
  put('color', firstEn(d.color));
  put('material', firstEn(d.material));
  put('style', firstEn(d.style));
  put('pattern', firstEn(d.pattern));
  put('finish', firstEn(d.finish_type));
  put('model', firstEn(d.model_name));

  const tags = [...new Set([
    child.slug,
    ...allEn(d.item_keywords).flatMap((k) => k.toLowerCase().split(/[,;|]/)).map((k) => k.trim()),
  ].filter((k) => k && k.length >= 2 && k.length <= 30 && !JUNK_KEYWORDS.has(k) && !/^[\d\s.-]+$/.test(k)))].slice(0, 8);

  const count = 3 + Math.floor(5000 * rand(itemId, 'reviews') ** 3); // skewed: most products have few reviews
  const ratings = { average: Number(between(itemId, 'rating', 3.4, 4.9).toFixed(1)), count };
  const vendor = vendors[Math.floor(rand(itemId, 'vendor') * vendors.length)];
  vendor.totalProducts += 1;
  const quantity = rand(itemId, 'oos') < 0.06 ? 0 : Math.floor(between(itemId, 'qty', 5, 300));

  return {
    id,
    sku: `ABO-${itemId}`,
    name,
    slug,
    description,
    shortDescription,
    features: bullets.slice(0, 8).map((b) => b.slice(0, 300)),
    categoryId: child.category.id,
    vendorId: vendor.id,
    brand: cleanBrand(firstEn(d.brand)) ?? 'Unbranded',
    price,
    images: productImages,
    attributes,
    tags,
    searchTags: tags.join(','),
    inventory: { quantity, reserved: 0, warehouse: WAREHOUSES[Math.floor(rand(itemId, 'wh') * WAREHOUSES.length)] },
    ratings,
    popularity: Number(Math.min(1, Math.log10(count + 1) / 3.7).toFixed(2)),
    status: 'active',
    createdAt: new Date(createdMs).toISOString(),
    createdAtTs: Math.floor(createdMs / 1000),
    updatedAt: new Date(createdMs).toISOString(),
    source: { dataset: 'Amazon Berkeley Objects', itemId, productType: type, credit: 'Amazon.com', license: 'CC BY 4.0' },
  };
}

async function downloadImages(jobs) {
  mkdirSync(OUT_IMAGES, { recursive: true });
  let done = 0;
  let fetched = 0;
  const queue = [...jobs];
  async function worker() {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const target = path.join(OUT_IMAGES, job.file);
      if (!existsSync(target)) {
        const res = await fetch(IMAGE_BASE_URL + job.path);
        if (!res.ok) throw new Error(`Image ${job.id}: HTTP ${res.status}`);
        await writeFile(target, Buffer.from(await res.arrayBuffer()));
        fetched += 1;
      }
      done += 1;
      if (done % 100 === 0) console.error(`images: ${done}/${jobs.length}`);
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  return fetched;
}

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// Download the original of each primary image and resize it to LARGE_SIZE px (longest side).
async function makeLargeImages(products, categories, images) {
  if (!hasFfmpeg()) {
    console.error('ffmpeg not found: skipping banner images (banners fall back to the small images)');
    return 0;
  }
  mkdirSync(OUT_LARGE, { recursive: true });
  const topOf = new Map(categories.map((c) => [c.id, c.parentId ?? c.id]));
  const groups = new Map();
  for (const p of products) {
    const top = topOf.get(p.categoryId);
    if (!groups.has(top)) groups.set(top, []);
    groups.get(top).push(p);
  }
  let made = 0;
  for (const list of groups.values()) {
    for (const p of list.sort((a, b) => b.popularity - a.popularity).slice(0, LARGE_PER_CATEGORY)) {
      const primary = p.images[0];
      const name = path.parse(primary.url).name;
      const imageId = IMAGE_ID_BY_FILE.get(name);
      const target = path.join(OUT_LARGE, `${name}.jpg`);
      if (!existsSync(target)) {
        const res = await fetch(ORIGINAL_BASE_URL + images.get(imageId).path);
        if (!res.ok) throw new Error(`Original image ${imageId}: HTTP ${res.status}`);
        const source = `${target}.src`;
        await writeFile(source, Buffer.from(await res.arrayBuffer()));
        execFileSync('ffmpeg', [
          '-v', 'error', '-y', '-i', source,
          '-vf', `scale='min(${LARGE_SIZE},iw)':'min(${LARGE_SIZE},ih)':force_original_aspect_ratio=decrease`,
          '-q:v', '4', target,
        ]);
        rmSync(source);
        made += 1;
      }
      primary.largeUrl = `${LARGE_URL_PATH}${name}.jpg`;
    }
  }
  return made;
}

// ---------------------------------------------------------------- text badges
// The dataset has no logos, so vendors get an initials badge and brands a wordmark tile,
// drawn in Valkey brand colours.
const xml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const FONT = `font-family="Play, 'Arial Narrow', Arial, sans-serif" font-weight="700"`;
const BADGE_COLOURS = [
  ['#30176E', '#FFFDFA'], // ValkeyPurpleIndigo / ValkeyBestWhite
  ['#1A2026', '#FFFDFA'], // ValkeyBlackDenim
  ['#642637', '#FFFDFA'], // ValkeyPalaceBurgundy
  ['#6983FF', '#1A2026'], // ValkeyBlueAura / ValkeyBlackDenim
];

function initials(name) {
  const words = name.replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w && !['co', 'the', 'and', 'of'].includes(w.toLowerCase()));
  return (words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2)).toUpperCase();
}

function vendorBadge(name, i) {
  const [bg, fg] = BADGE_COLOURS[i % BADGE_COLOURS.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128" role="img" aria-label="${xml(name)}">`
    + `<circle cx="64" cy="64" r="64" fill="${bg}"/>`
    + `<text x="64" y="64" dy=".35em" text-anchor="middle" ${FONT} font-size="50" fill="${fg}">${xml(initials(name))}</text></svg>\n`;
}

function brandBadge(name) {
  // Up to two lines, sized to fit a 300 x 150 tile.
  const words = name.split(/\s+/);
  let lines = [name];
  if (name.length > 14 && words.length > 1) {
    let best = null;
    for (let k = 1; k < words.length; k++) {
      const a = words.slice(0, k).join(' ');
      const b = words.slice(k).join(' ');
      const w = Math.max(a.length, b.length);
      if (!best || w < best[0]) best = [w, [a, b]];
    }
    lines = best[1];
  }
  const longest = Math.max(...lines.map((l) => l.length));
  const size = Math.min(44, Math.floor(250 / (longest * 0.58)));
  const lineHeight = size * 1.15;
  const top = 75 - ((lines.length - 1) * lineHeight) / 2;
  const text = lines
    .map((l, j) => `<text x="150" y="${(top + j * lineHeight).toFixed(1)}" dy=".35em" text-anchor="middle" ${FONT} font-size="${size}" fill="#1A2026">${xml(l)}</text>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 150" width="300" height="150" role="img" aria-label="${xml(name)}">`
    + `<rect x="1" y="1" width="298" height="148" rx="16" fill="#F7FBFE" stroke="#D3DDE7" stroke-width="2"/>${text}</svg>\n`;
}

function appBadge(platform) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 270 80" width="270" height="80" role="img" aria-label="${platform} app coming soon">`
    + `<rect x="1" y="1" width="268" height="78" rx="14" fill="#30176E" stroke="#6983FF" stroke-width="2"/>`
    + `<text x="135" y="30" text-anchor="middle" font-family="'Open Sans', Arial, sans-serif" font-size="16" fill="#D3DDE7">Coming soon</text>`
    + `<text x="135" y="58" text-anchor="middle" ${FONT} font-size="26" fill="#FFFDFA">${platform} app</text></svg>\n`;
}

function paymentBadge() {
  const methods = ['UPI', 'Cards', 'Net banking', 'Cash on delivery'];
  let x = 1;
  const pills = methods.map((m) => {
    const w = Math.round(m.length * 8.2 + 22);
    const pill = `<rect x="${x}" y="1" width="${w}" height="32" rx="16" fill="#2D2471" stroke="#6983FF"/>`
      + `<text x="${x + w / 2}" y="17" dy=".35em" text-anchor="middle" font-family="'Open Sans', Arial, sans-serif" font-size="14" font-weight="600" fill="#F7FBFE">${m}</text>`;
    x += w + 8;
    return pill;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${x - 7} 34" width="${x - 7}" height="34" role="img" aria-label="UPI, cards, net banking and cash on delivery">${pills}</svg>\n`;
}

function writeBadges(vendors, products) {
  mkdirSync(OUT_BADGES, { recursive: true });
  vendors.forEach((v, i) => {
    writeFileSync(path.join(OUT_BADGES, `vendor-${v.slug}.svg`), vendorBadge(v.name, i));
    v.logo = `${BADGE_URL_PATH}vendor-${v.slug}.svg`;
  });
  const counts = new Map();
  for (const p of products) if (p.brand !== 'Unbranded') counts.set(p.brand, (counts.get(p.brand) ?? 0) + 1);
  const brands = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_BRANDS)
    .map(([name, productCount]) => {
      const slug = slugify(name);
      writeFileSync(path.join(OUT_BADGES, `brand-${slug}.svg`), brandBadge(name));
      return { name, slug, productCount, logo: `${BADGE_URL_PATH}brand-${slug}.svg` };
    });
  writeFileSync(path.join(OUT_BADGES, 'payment-methods.svg'), paymentBadge());
  for (const platform of ['iOS', 'Android']) {
    writeFileSync(path.join(OUT_BADGES, `app-${platform.toLowerCase()}-soon.svg`), appBadge(platform));
  }
  return brands;
}

// Delete image files that no product references any more (renamed or dropped from the sample).
function pruneImages(products) {
  const keep = new Set(products.flatMap((p) => p.images.flatMap((i) => [i.url, i.largeUrl].filter(Boolean))).map((u) => path.basename(u)));
  let removed = 0;
  for (const dir of [OUT_IMAGES, OUT_LARGE]) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (!keep.has(f)) { rmSync(path.join(dir, f)); removed += 1; }
    }
  }
  return removed;
}

async function main() {
  const images = await loadImages();
  const { categories, childBySlug } = buildCategories();
  const typeToChild = new Map();
  for (const c of childBySlug.values()) for (const t of c.types) typeToChild.set(t, c);

  const byChild = await loadCandidates(images, typeToChild);
  const vendors = buildVendors();
  const products = [];
  const slugs = new Set();
  for (const [slug, child] of childBySlug) {
    for (const c of pick(byChild.get(slug) ?? [], PER_CATEGORY)) products.push(buildProduct(c, child, vendors, images, slugs));
  }
  products.sort((a, b) => a.createdAtTs - b.createdAtTs);

  // Image files: only those not yet on disk are downloaded.
  const jobs = [];
  const seen = new Set();
  for (const p of products) {
    for (const img of p.images) {
      const file = path.basename(img.url);
      const imageId = IMAGE_ID_BY_FILE.get(path.parse(file).name);
      if (!seen.has(imageId)) { seen.add(imageId); jobs.push({ id: imageId, file, path: images.get(imageId).path }); }
    }
  }
  const fetched = await downloadImages(jobs);
  const large = await makeLargeImages(products, categories, images);

  const pruned = pruneImages(products);
  const brands = writeBadges(vendors, products);

  mkdirSync(OUT_DATA, { recursive: true });
  const write = (name, data) => writeFileSync(path.join(OUT_DATA, name), `${JSON.stringify(data, null, 2)}\n`);
  write('categories.json', categories);
  write('vendors.json', vendors);
  write('products.json', products);
  write('brands.json', brands);

  console.log(JSON.stringify({ categories: categories.length, vendors: vendors.length, brands: brands.length, products: products.length, images: jobs.length, imagesDownloaded: fetched, bannerImagesMade: large, imagesPruned: pruned }));
}

main().catch((err) => { console.error(err.message); process.exit(1); });
