// In-browser model of the Valkey trending leaderboard (docs/design/features/04-trending.md).
// Each 5-minute bucket is a sorted set (ZINCRBY adds weighted events); a window is the ZUNIONSTORE
// of the buckets it covers; the top N is ZRANGE ... REV WITHSCORES. This stands in for the backend,
// which a hackathon team builds; the real one keeps the buckets in Valkey.
export const WEIGHTS = { view: 1, add_to_cart: 3, purchase: 5 };
export const BUCKET_SECONDS = 300;
export const WINDOWS = { '1h': 12, '6h': 72, '24h': 288 }; // number of 5-minute buckets

export const bucketOf = (tsSeconds) => Math.floor(tsSeconds / BUCKET_SECONDS);

export function createBoard() {
  return new Map(); // bucket index -> Map(productId -> score)
}

// ZINCRBY trending:global:m5:<bucket> <weight> <productId>
export function record(board, productId, type, tsSeconds) {
  const weight = WEIGHTS[type];
  if (!weight) throw new Error(`Unknown event type: ${type}`);
  const bucket = bucketOf(tsSeconds);
  if (!board.has(bucket)) board.set(bucket, new Map());
  const set = board.get(bucket);
  set.set(productId, (set.get(productId) ?? 0) + weight);
  return { bucket, weight };
}

// ZUNIONSTORE over the window's buckets, then ZRANGE REV WITHSCORES LIMIT 0 n.
export function top(board, windowName, nowSeconds, n = 10) {
  const last = bucketOf(nowSeconds);
  const first = last - WINDOWS[windowName] + 1;
  const sums = new Map();
  for (let b = first; b <= last; b++) {
    const set = board.get(b);
    if (!set) continue;
    for (const [id, score] of set) sums.set(id, (sums.get(id) ?? 0) + score);
  }
  return [...sums]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, n)
    .map(([id, score]) => ({ id, score }));
}

// Deterministic history so the three windows differ on first load.
export function seed(board, productIds, nowSeconds) {
  let s = 12345;
  const rand = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const last = bucketOf(nowSeconds);
  productIds.forEach((id, i) => {
    const appeal = 1 / (1 + i * 0.35); // earlier in the list = more popular
    for (let age = 1; age < WINDOWS['24h']; age++) {
      const recency = age < 12 ? 1 : age < 72 ? 0.5 : 0.25;
      const hits = Math.floor(rand() * 3 * appeal * recency * (rand() < 0.3 ? 3 : 1));
      for (let h = 0; h < hits; h++) {
        const r = rand();
        record(board, id, r < 0.7 ? 'view' : r < 0.9 ? 'add_to_cart' : 'purchase', (last - age) * BUCKET_SECONDS);
      }
    }
  });
}

export const commands = {
  incr: (productId, weight, bucket) => `ZINCRBY trending:global:m5:${bucket} ${weight} ${productId}`,
  read: (windowName, nowSeconds) => {
    const last = bucketOf(nowSeconds);
    return [
      `ZUNIONSTORE trending:global:${windowName} ${WINDOWS[windowName]} trending:global:m5:${last - WINDOWS[windowName] + 1} … trending:global:m5:${last}`,
      `ZRANGE trending:global:${windowName} 0 9 REV WITHSCORES`,
    ];
  },
};
