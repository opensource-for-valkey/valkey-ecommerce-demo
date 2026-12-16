import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { formatPrice } from '../helper/catalog'
import { SHIPPING, statusAt, useAccount } from '../helper/orders'
import { useShop } from '../helper/shop'
import AccountNav from './AccountNav'
import OrderStatusBadge from './OrderStatusBadge'

const OrderHistory = () => {
    const { orders } = useAccount();
    const { addToCart } = useShop();
    const [now, setNow] = useState(Date.now());
    const [reordered, setReordered] = useState(null);
    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(t);
    }, []);

    const reorder = (o) => {
        o.items.forEach((i) => addToCart(i.id, i.quantity));
        setReordered(o.id);
    };

    return (
        <section className="py-80">
            <div className="container container-lg">
                <AccountNav />
                {orders.length === 0 ? (
                    <div className="text-center border border-gray-100 rounded-16 p-40">
                        <i className="ph ph-receipt text-gray-300" style={{ fontSize: 48 }} />
                        <h6 className="mt-16">No orders yet</h6>
                        <p className="text-gray-500">Orders you place show up here, with live delivery tracking.</p>
                        <Link to="/shop" className="btn btn-main rounded-pill">Start shopping</Link>
                    </div>
                ) : orders.map((o) => (
                    <div key={o.id} className="border border-gray-100 rounded-16 p-24 mb-24">
                        <div className="flex-between flex-wrap gap-12 mb-16">
                            <div>
                                <h6 className="text-md mb-4">Order {o.id}</h6>
                                <span className="text-sm text-gray-500">
                                    {new Date(o.createdAt).toLocaleString()} · {SHIPPING[o.shipping].label} delivery
                                </span>
                            </div>
                            <div className="flex-align gap-16">
                                <OrderStatusBadge order={o} now={now} />
                                <strong>{formatPrice(o.total)}</strong>
                            </div>
                        </div>
                        <div className="flex-align gap-12 flex-wrap mb-16">
                            {o.items.map((i) => (
                                <Link key={i.id} to={`/product-details?id=${encodeURIComponent(i.id)}`} className="flex-align gap-8 bg-gray-50 rounded-8 p-8" title={i.name}>
                                    <img src={i.image} alt="" className="w-48 h-48 object-fit-contain rounded-4 bg-white" />
                                    <span className="text-sm text-gray-700">× {i.quantity}</span>
                                </Link>
                            ))}
                        </div>
                        <div className="flex-align gap-12 flex-wrap">
                            <Link to={`/track?id=${encodeURIComponent(o.id)}`} className="btn btn-main btn-sm rounded-pill">
                                {statusAt(o, now).delivered ? 'View delivery' : 'Track order'}
                            </Link>
                            <button type="button" className="btn btn-outline-main btn-sm rounded-pill" onClick={() => reorder(o)}>Buy again</button>
                            {reordered === o.id && <Link to="/cart" className="text-sm text-main-600">Added to your cart. View cart</Link>}
                        </div>
                    </div>
                ))}
            </div>
        </section>
    )
}

export default OrderHistory
