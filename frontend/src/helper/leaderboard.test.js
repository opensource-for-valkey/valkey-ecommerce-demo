import { createBoard, record, top, seed, WEIGHTS } from './leaderboard';

const NOW = 1_800_000_000;

test('scores use weights 1, 3 and 5', () => {
  const b = createBoard();
  record(b, 'a', 'view', NOW);
  record(b, 'a', 'add_to_cart', NOW);
  record(b, 'b', 'purchase', NOW);
  expect(top(b, '1h', NOW)).toEqual([{ id: 'b', score: 5 }, { id: 'a', score: 4 }]);
  expect(WEIGHTS).toEqual({ view: 1, add_to_cart: 3, purchase: 5 });
});

test('old events slide out of shorter windows', () => {
  const b = createBoard();
  record(b, 'old', 'purchase', NOW - 3 * 3600);
  record(b, 'new', 'view', NOW);
  expect(top(b, '1h', NOW).map((x) => x.id)).toEqual(['new']);
  expect(top(b, '6h', NOW).map((x) => x.id)).toEqual(['old', 'new']);
});

test('seeded windows differ', () => {
  const b = createBoard();
  seed(b, ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'], NOW);
  expect(top(b, '1h', NOW, 3)).not.toEqual(top(b, '24h', NOW, 3));
});

test('unknown event type throws', () => {
  expect(() => record(createBoard(), 'a', 'click', NOW)).toThrow();
});
