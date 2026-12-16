import React, { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { formatPrice } from '../helper/catalog'
import { SHIPPING, placeOrder, updateProfile, useAccount } from '../helper/orders'
import { useShop } from '../helper/shop'

const PAYMENTS = {
    card: ['Credit or debit card', 'Demo only: no card is charged and no card data is stored.'],
    wallet: ['Digital wallet', 'Demo only: you are not redirected anywhere.'],
    cod: ['Pay on delivery', 'Pay the courier when the order arrives.'],
};

const FIELDS = [
    ['firstName', 'First name', 'col-sm-6', true],
    ['lastName', 'Last name', 'col-sm-6', true],
    ['country', 'Country', 'col-12', true],
    ['line1', 'Street address', 'col-12', true],
    ['line2', 'Apartment, suite, unit (optional)', 'col-12', false],
    ['city', 'City', 'col-sm-6', true],
    ['region', 'State or region (optional)', 'col-sm-6', false],
    ['postal', 'Postal code (optional)', 'col-sm-6', false],
    ['phone', 'Phone', 'col-sm-6', true],
    ['email', 'Email address', 'col-12', true],
];

const Checkout = () => {
    const navigate = useNavigate();
    const { totals, clearCart } = useShop();
    const { profile } = useAccount();
    const [form, setForm] = useState({ ...profile });
    const [notes, setNotes] = useState('');
    const [shipping, setShipping] = useState('standard');
    const [payment, setPayment] = useState('card');
    const [errors, setErrors] = useState({});
    const [saveProfile, setSaveProfile] = useState(true);

    const extra = SHIPPING[shipping].extra;
    const total = totals.total + extra;

    const validate = () => {
        const e = {};
        FIELDS.forEach(([key, label, , required]) => {
            if (required && !String(form[key] ?? '').trim()) e[key] = `${label} is required`;
        });
        if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) e.email = 'Enter a valid email address';
        return e;
    };

    const submit = (ev) => {
        ev.preventDefault();
        const e = validate();
        setErrors(e);
        if (Object.keys(e).length) return;
        const address = Object.fromEntries(FIELDS.map(([k]) => [k, String(form[k] ?? '').trim()]));
        if (saveProfile) updateProfile(address);
        const order = placeOrder({ lines: totals.lines, totals, shipping, payment, address, notes });
        clearCart();
        navigate(`/track?id=${encodeURIComponent(order.id)}&placed=1`);
    };

    if (!totals.lines.length) {
        return (
            <section className="checkout py-80">
                <div className="container container-lg text-center">
                    <h6 className="mb-16">Your cart is empty</h6>
                    <p className="text-gray-500 mb-24">Add a few products, then come back to check out.</p>
                    <Link to="/shop" className="btn btn-main rounded-pill">Browse the shop</Link>
                </div>
            </section>
        )
    }

    return (
        <section className="checkout py-80">
            <div className="container container-lg">
                <form onSubmit={submit} noValidate>
                    <div className="row gy-4">
                        <div className="col-xl-8 col-lg-7">
                            <h6 className="text-lg mb-24">Delivery details</h6>
                            <div className="row gy-3">
                                {FIELDS.map(([key, label, col, required]) => (
                                    <div key={key} className={col}>
                                        <input
                                            type={key === 'email' ? 'email' : 'text'}
                                            className={`common-input border-gray-100 ${errors[key] ? 'border-danger' : ''}`}
                                            placeholder={label}
                                            aria-label={label}
                                            aria-invalid={!!errors[key]}
                                            aria-required={required}
                                            value={form[key] ?? ''}
                                            onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                                        />
                                        {errors[key] && <span className="text-danger-600 text-xs">{errors[key]}</span>}
                                    </div>
                                ))}
                                <div className="col-12">
                                    <input
                                        type="text"
                                        className="common-input border-gray-100"
                                        placeholder="Notes for the courier (optional)"
                                        aria-label="Notes for the courier"
                                        value={notes}
                                        onChange={(e) => setNotes(e.target.value)}
                                    />
                                </div>
                                <div className="col-12 form-check common-check">
                                    <input className="form-check-input" type="checkbox" id="save-profile" checked={saveProfile} onChange={(e) => setSaveProfile(e.target.checked)} />
                                    <label className="form-check-label" htmlFor="save-profile">Save these details to my profile</label>
                                </div>
                            </div>

                            <h6 className="text-lg mt-40 mb-16">Shipping method</h6>
                            {Object.entries(SHIPPING).map(([key, s]) => (
                                <div key={key} className="form-check common-check common-radio border border-gray-100 rounded-8 p-16 mb-12">
                                    <input className="form-check-input" type="radio" name="shipping" id={`ship-${key}`} checked={shipping === key} onChange={() => setShipping(key)} />
                                    <label className="form-check-label fw-semibold text-neutral-600 w-100 flex-between" htmlFor={`ship-${key}`}>
                                        <span>{s.label} <span className="fw-normal text-gray-500">({s.eta})</span></span>
                                        <span>{s.extra ? `+${formatPrice(s.extra)}` : 'Included'}</span>
                                    </label>
                                </div>
                            ))}

                            <h6 className="text-lg mt-40 mb-16">Payment</h6>
                            {Object.entries(PAYMENTS).map(([key, [label, help]]) => (
                                <div key={key} className="form-check common-check common-radio border border-gray-100 rounded-8 p-16 mb-12">
                                    <input className="form-check-input" type="radio" name="payment" id={`pay-${key}`} checked={payment === key} onChange={() => setPayment(key)} />
                                    <label className="form-check-label fw-semibold text-neutral-600" htmlFor={`pay-${key}`}>{label}</label>
                                    {payment === key && <p className="text-sm text-gray-500 mb-0 mt-8">{help}</p>}
                                </div>
                            ))}
                        </div>

                        <div className="col-xl-4 col-lg-5">
                            <div className="border border-gray-100 rounded-8 p-24">
                                <h6 className="text-lg mb-24">Your order</h6>
                                {totals.lines.map(({ product, quantity, lineTotal }) => (
                                    <div key={product.id} className="flex-between gap-16 mb-16">
                                        <span className="text-gray-900 text-sm">{product.name.split(/,\s|\s[-–]\s/)[0].slice(0, 48)} × {quantity}</span>
                                        <span className="text-gray-900 fw-semibold text-sm">{formatPrice(lineTotal)}</span>
                                    </div>
                                ))}
                                <div className="border-top border-gray-100 pt-16 mt-16">
                                    <div className="flex-between mb-8"><span>Subtotal</span><span>{formatPrice(totals.subtotal)}</span></div>
                                    {totals.discount > 0 && <div className="flex-between mb-8"><span>Coupon</span><span>−{formatPrice(totals.discount)}</span></div>}
                                    <div className="flex-between mb-8"><span>Delivery</span><span>{totals.delivery + extra ? formatPrice(totals.delivery + extra) : 'Free'}</span></div>
                                    <div className="flex-between text-xl fw-semibold mt-16"><span>Total</span><span>{formatPrice(total)}</span></div>
                                </div>
                                <button type="submit" className="btn btn-main w-100 rounded-8 mt-24">Place order</button>
                                <p className="text-xs text-gray-500 mt-12 mb-0">This is a demo shop. Orders are stored in your browser only.</p>
                            </div>
                        </div>
                    </div>
                </form>
            </div>
        </section>
    )
}

export default Checkout
