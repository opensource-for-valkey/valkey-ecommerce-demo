import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { formatPrice, useCatalog } from '../helper/catalog'
import { WEIGHTS, WINDOWS, bucketOf, commands, createBoard, record, seed, top } from '../helper/leaderboard'

const EVENT_LABEL = { view: 'View', add_to_cart: 'Add to cart', purchase: 'Purchase' };
const POOL = 40; // most popular products take part in the demo
const TICK_MS = 1500;

const nowSeconds = () => Math.floor(Date.now() / 1000);

// Leaderboard demo: a sorted set per 5-minute bucket, unioned per window.
// Scores live in the browser here; the backend version is docs/design/features/04-trending.md.
const TrendingLeaderboard = () => {
    const { catalog } = useCatalog();
    const [windowName, setWindowName] = useState('1h');
    const [live, setLive] = useState(true);
    const [version, setVersion] = useState(0);
    const [last, setLast] = useState(null);
    const board = useRef(null);
    const prevRanks = useRef(new Map());
    const flash = useRef(new Set());

    const products = useMemo(
        () => (catalog ? catalog.products.slice().sort((a, b) => b.popularity - a.popularity).slice(0, POOL) : []),
        [catalog],
    );
    const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

    useEffect(() => {
        if (!products.length) return;
        board.current = createBoard();
        seed(board.current, products.map((p) => p.id), nowSeconds());
        setVersion((v) => v + 1);
    }, [products]);

    const send = useCallback((id, type) => {
        if (!board.current) return;
        const { bucket, weight } = record(board.current, id, type, nowSeconds());
        flash.current = new Set([id]);
        setLast({ type, id, command: commands.incr(id, weight, bucket) });
        setVersion((v) => v + 1);
    }, []);

    useEffect(() => {
        if (!live || !products.length) return undefined;
        const timer = setInterval(() => {
            // Popular products get most traffic; most events are views, few are purchases.
            const p = products[Math.floor(Math.pow(Math.random(), 2.2) * products.length)];
            const r = Math.random();
            send(p.id, r < 0.7 ? 'view' : r < 0.92 ? 'add_to_cart' : 'purchase');
        }, TICK_MS);
        return () => clearInterval(timer);
    }, [live, products, send]);

    const now = nowSeconds();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const rows = board.current ? top(board.current, windowName, now, 10) : [];
    const maxScore = rows[0]?.score || 1;
    const ranks = new Map(rows.map((r, i) => [r.id, i]));
    const rankChange = (id, i) => (prevRanks.current.has(id) ? prevRanks.current.get(id) - i : 0);
    const changes = new Map(rows.map((r, i) => [r.id, rankChange(r.id, i)]));
    useEffect(() => {
        prevRanks.current = ranks;
        flash.current = new Set();
    });

    if (!catalog) return null;
    const readCommands = commands.read(windowName, now);

    return (
        <section className="trending-leaderboard pt-80">
            <div className="container container-lg">
                <div className="border border-gray-100 p-24 rounded-16">
                    <div className="section-heading mb-24">
                        <div className="flex-between flex-wrap gap-8">
                            <div>
                                <h5 className="mb-4">Trending leaderboard</h5>
                                <p className="text-sm text-gray-500 mb-0">
                                    Live scores: view +{WEIGHTS.view}, add to cart +{WEIGHTS.add_to_cart}, purchase +{WEIGHTS.purchase}.
                                    Built on Valkey sorted sets.
                                </p>
                            </div>
                            <div className="flex-align gap-12 flex-wrap">
                                <div className="btn-group" role="group" aria-label="Time window">
                                    {Object.keys(WINDOWS).map((w) => (
                                        <button
                                            key={w}
                                            type="button"
                                            className={`btn btn-sm ${w === windowName ? 'btn-main' : 'btn-outline-main'}`}
                                            aria-pressed={w === windowName}
                                            onClick={() => { prevRanks.current = new Map(); setWindowName(w); }}
                                        >
                                            {w}
                                        </button>
                                    ))}
                                </div>
                                <button
                                    type="button"
                                    className={`btn btn-sm ${live ? 'btn-main' : 'btn-outline-main'}`}
                                    aria-pressed={live}
                                    onClick={() => setLive((l) => !l)}
                                >
                                    <i className={`ph ${live ? 'ph-pause' : 'ph-play'} me-4`} />
                                    {live ? 'Live traffic on' : 'Live traffic off'}
                                </button>
                            </div>
                        </div>
                    </div>

                    <div className="row gy-4">
                        <div className="col-lg-8">
                            <ol className="list-unstyled mb-0" aria-live="off" data-version={version}>
                                {rows.map((r, i) => {
                                    const p = byId.get(r.id);
                                    if (!p) return null;
                                    const img = p.images.find((x) => x.isPrimary) ?? p.images[0];
                                    const delta = changes.get(r.id);
                                    return (
                                        <li
                                            key={r.id}
                                            className={`flex-align gap-12 py-8 px-8 rounded-8 ${flash.current.has(r.id) ? 'bg-main-50' : ''}`}
                                        >
                                            <span className="text-heading fw-semibold w-24 text-center">{i + 1}</span>
                                            <span className="w-24 text-xs text-center" title="Rank change since the last update">
                                                {delta > 0 && <span className="text-success-600">▲{delta}</span>}
                                                {delta < 0 && <span className="text-danger-600">▼{-delta}</span>}
                                            </span>
                                            <img src={img?.url} alt="" className="w-48 h-48 rounded-8 object-fit-contain bg-white border border-gray-100" />
                                            <div className="flex-grow-1" style={{ minWidth: 0 }}>
                                                <Link to={`/product-details?id=${encodeURIComponent(p.id)}`} className="text-heading text-sm fw-medium text-line-1">
                                                    {p.name}
                                                </Link>
                                                <div className="progress h-4 mt-4" role="presentation">
                                                    <div className="progress-bar bg-main-600" style={{ width: `${Math.max(3, (r.score / maxScore) * 100)}%` }} />
                                                </div>
                                            </div>
                                            <span className="text-sm text-gray-500 d-none d-md-block">{formatPrice(p.price.amount)}</span>
                                            <strong className="text-heading w-48 text-end">{r.score}</strong>
                                            <div className="btn-group btn-group-sm" role="group" aria-label={`Record an event for ${p.name}`}>
                                                {Object.keys(WEIGHTS).map((type) => (
                                                    <button
                                                        key={type}
                                                        type="button"
                                                        className="btn btn-outline-secondary"
                                                        title={`${EVENT_LABEL[type]} (+${WEIGHTS[type]})`}
                                                        onClick={() => send(r.id, type)}
                                                    >
                                                        +{WEIGHTS[type]}
                                                    </button>
                                                ))}
                                            </div>
                                        </li>
                                    );
                                })}
                            </ol>
                        </div>

                        <div className="col-lg-4">
                            <div className="bg-gray-50 rounded-12 p-16 h-100">
                                <h6 className="text-sm mb-8">What Valkey runs</h6>
                                <p className="text-xs text-gray-500 mb-4">Each event, on one 5-minute bucket:</p>
                                <pre className="text-xs mb-12 text-wrap" style={{ whiteSpace: 'pre-wrap' }}>
                                    <code>{last ? last.command : `ZINCRBY trending:global:m5:${bucketOf(now)} 3 <productId>`}</code>
                                </pre>
                                <p className="text-xs text-gray-500 mb-4">Each read of the {windowName} window:</p>
                                <pre className="text-xs mb-12" style={{ whiteSpace: 'pre-wrap' }}>
                                    <code>{readCommands.join('\n')}</code>
                                </pre>
                                <p className="text-xs text-gray-500 mb-0">
                                    Old buckets drop out of the union, so stale products fall off without a cleanup job.
                                    Scores here are simulated in your browser; a team builds the real API
                                    (HACKATHON.md, Challenge 4).
                                </p>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </section>
    )
}

export default TrendingLeaderboard
