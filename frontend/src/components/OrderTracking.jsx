import React, { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { formatPrice } from '../helper/catalog'
import { ROUTE, SHIPPING, STAGES, WAREHOUSE, statusAt, toGeo, useAccount } from '../helper/orders'
import OrderStatusBadge from './OrderStatusBadge'

const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

// Point on the route at progress p (0..1) and the point just behind it, to tell which way the car faces.
function pointAt(path, p) {
    if (!path || typeof path.getTotalLength !== 'function') return { x: 8, y: 50, dx: 1 };
    const len = path.getTotalLength();
    const here = path.getPointAtLength(len * p);
    const behind = path.getPointAtLength(Math.max(0, len * p - 1));
    return { x: here.x, y: here.y, dx: here.x - behind.x };
}

const OrderTracking = () => {
    const [params] = useSearchParams();
    const id = params.get('id');
    const placed = params.get('placed') === '1';
    const { orders } = useAccount();
    const order = orders.find((o) => o.id === id) ?? null;
    const [now, setNow] = useState(Date.now());
    const path = useRef(null);
    const facing = useRef(1);

    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), 500);
        return () => clearInterval(t);
    }, []);

    if (!order) {
        return (
            <section className="py-80">
                <div className="container container-lg text-center">
                    <h6 className="mb-16">We could not find that order</h6>
                    <p className="text-gray-500 mb-24">Orders are stored in this browser. Check your order history instead.</p>
                    <Link to="/orders" className="btn btn-main rounded-pill">Order history</Link>
                </div>
            </section>
        )
    }

    const s = statusAt(order, now);
    const car = pointAt(path.current, s.index < 3 ? 0 : s.delivery);
    if (Math.abs(car.dx) > 0.01) facing.current = Math.sign(car.dx);
    const geo = toGeo(car);
    const a = order.address;
    const mins = Math.floor(s.secondsLeft / 60);
    const eta = s.delivered ? 'Delivered' : `${mins ? `${mins} min ` : ''}${s.secondsLeft % 60} s (demo speed)`;

    return (
        <section className="py-80">
            <div className="container container-lg">
                {placed && (
                    <div className="bg-success-50 text-success-700 rounded-12 p-16 mb-24 flex-align gap-12" role="status">
                        <i className="ph-fill ph-check-circle text-xl" />
                        <span>Thank you, {a.firstName}. Your order {order.id} is confirmed. A receipt is on its way to {a.email}.</span>
                    </div>
                )}
                <div className="flex-between flex-wrap gap-12 mb-24">
                    <div>
                        <h5 className="mb-4">Order {order.id}</h5>
                        <span className="text-sm text-gray-500">{SHIPPING[order.shipping].label} delivery · {SHIPPING[order.shipping].eta}</span>
                    </div>
                    <OrderStatusBadge order={order} now={now} />
                </div>

                <div className="row gy-4">
                    <div className="col-lg-8">
                        <div className="border border-gray-100 rounded-16 p-16 mb-24">
                            <div className="position-relative rounded-12 overflow-hidden" style={{ aspectRatio: '100 / 60', background: '#eef1f8' }}>
                                <svg viewBox="0 0 100 60" className="w-100 h-100" role="img" aria-label="Delivery route map">
                                    {[10, 20, 30, 40, 50].map((y) => <line key={`h${y}`} x1="0" x2="100" y1={y} y2={y} stroke="#fff" strokeWidth="1.2" />)}
                                    {[15, 30, 45, 60, 75, 90].map((x) => <line key={`v${x}`} y1="0" y2="60" x1={x} x2={x} stroke="#fff" strokeWidth="1.2" />)}
                                    <path d={ROUTE} fill="none" stroke="#c9ccd8" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" />
                                    <path ref={path} d={ROUTE} fill="none" stroke="#30176E" strokeWidth="1" strokeDasharray="2 2" strokeLinejoin="round" />
                                    <circle cx="8" cy="50" r="2.2" fill="#30176E" />
                                    <circle cx="92" cy="12" r="2.2" fill="#e5484d" />
                                </svg>
                                <span className="position-absolute text-xs fw-semibold text-heading" style={{ left: '4%', top: '88%' }}>Warehouse</span>
                                <span className="position-absolute text-xs fw-semibold text-heading" style={{ right: '3%', top: '28%' }}>You</span>
                                {s.index >= 3 && !s.delivered && (
                                    <span
                                        className="position-absolute flex-center bg-main-600 text-white rounded-circle shadow"
                                        style={{
                                            width: 34, height: 34, left: `${car.x}%`, top: `${(car.y / 60) * 100}%`,
                                            transform: `translate(-50%, -50%) scaleX(${facing.current})`, transition: 'left .5s linear, top .5s linear',
                                        }}
                                        aria-label="Delivery car"
                                    >
                                        <i className="ph-fill ph-car-profile text-lg" />
                                    </span>
                                )}
                                {s.delivered && (
                                    <span className="position-absolute flex-center bg-success-600 text-white rounded-circle" style={{ width: 34, height: 34, left: '92%', top: '20%', transform: 'translate(-50%, -50%)' }}>
                                        <i className="ph-fill ph-check text-lg" />
                                    </span>
                                )}
                            </div>
                            <div className="flex-between flex-wrap gap-8 mt-16">
                                <span className="text-sm text-gray-600">
                                    {s.index < 3 ? 'The car leaves the warehouse when your order is out for delivery.' : s.delivered ? 'Delivered to your door.' : 'The car is on its way.'}
                                </span>
                                <strong className="text-sm">Arrives in: {eta}</strong>
                            </div>
                        </div>

                        <div className="border border-gray-100 rounded-16 p-24">
                            <h6 className="text-md mb-24">Delivery progress</h6>
                            <ol className="list-unstyled mb-0">
                                {STAGES.map((st, i) => {
                                    const done = i <= s.index;
                                    return (
                                        <li key={st.key} className="flex-align gap-16 mb-16" aria-current={i === s.index ? 'step' : undefined}>
                                            <span className={`w-40 h-40 flex-center rounded-circle ${done ? 'bg-main-600 text-white' : 'bg-gray-100 text-gray-400'}`}>
                                                <i className={`ph ${st.icon}`} />
                                            </span>
                                            <span className={`flex-grow-1 ${done ? 'text-heading fw-semibold' : 'text-gray-400'}`}>{st.label}</span>
                                            <span className="text-sm text-gray-500">{done ? fmtTime(s.stageTimes[i]) : ''}</span>
                                        </li>
                                    );
                                })}
                            </ol>
                        </div>
                    </div>

                    <div className="col-lg-4">
                        <div className="border border-gray-100 rounded-16 p-24 mb-24">
                            <h6 className="text-md mb-16">Items</h6>
                            {order.items.map((i) => (
                                <div key={i.id} className="flex-align gap-12 mb-12">
                                    <img src={i.image} alt="" className="w-48 h-48 object-fit-contain rounded-4 bg-white border border-gray-100" />
                                    <span className="flex-grow-1 text-sm text-line-2">{i.name}</span>
                                    <span className="text-sm">× {i.quantity}</span>
                                </div>
                            ))}
                            <div className="border-top border-gray-100 pt-12 mt-12">
                                <div className="flex-between text-sm mb-4"><span>Delivery</span><span>{order.delivery ? formatPrice(order.delivery) : 'Free'}</span></div>
                                <div className="flex-between fw-semibold"><span>Total</span><span>{formatPrice(order.total)}</span></div>
                            </div>
                        </div>
                        <div className="border border-gray-100 rounded-16 p-24 mb-24">
                            <h6 className="text-md mb-12">Delivering to</h6>
                            <p className="text-sm text-gray-600 mb-0">
                                {a.firstName} {a.lastName}<br />
                                {a.line1}{a.line2 ? `, ${a.line2}` : ''}<br />
                                {[a.city, a.region, a.postal].filter(Boolean).join(', ')}<br />
                                {a.country}
                            </p>
                        </div>
                        <div className="bg-gray-50 rounded-16 p-16">
                            <h6 className="text-sm mb-8">What Valkey runs</h6>
                            <p className="text-xs text-gray-500 mb-4">The driver's position, updated every few seconds:</p>
                            <pre className="text-xs mb-8" style={{ whiteSpace: 'pre-wrap' }}><code>{`GEOADD delivery:drivers ${geo.lon} ${geo.lat} ${order.id}`}</code></pre>
                            <p className="text-xs text-gray-500 mb-4">Distance left to the customer:</p>
                            <pre className="text-xs mb-8" style={{ whiteSpace: 'pre-wrap' }}><code>{`GEODIST delivery:drivers ${order.id} ${order.id}:dest km`}</code></pre>
                            <p className="text-xs text-gray-500 mb-0">Simulated in your browser. Route start: {WAREHOUSE.name}.</p>
                        </div>
                    </div>
                </div>
            </div>
        </section>
    )
}

export default OrderTracking
