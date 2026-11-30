import React, { useState } from 'react'
import { Link } from 'react-router-dom'
import { formatPrice } from '../helper/catalog'
import { FREE_DELIVERY_FROM, useShop } from '../helper/shop'

const productUrl = (id) => `/product-details?id=${encodeURIComponent(id)}`

const Quantity = ({ value, max, onChange }) => (
    <div className="d-flex rounded-4 overflow-hidden">
        <button
            type="button"
            aria-label="Decrease quantity"
            onClick={() => onChange(value - 1)}
            className="quantity__minus border border-end border-gray-100 flex-shrink-0 h-48 w-48 text-neutral-600 flex-center hover-bg-main-600 hover-text-white"
        >
            <i className="ph ph-minus" />
        </button>
        <input
            type="number"
            aria-label="Quantity"
            className="quantity__input flex-grow-1 border border-gray-100 border-start-0 border-end-0 text-center w-32 px-4"
            value={value}
            min={1}
            max={max}
            onChange={(e) => onChange(Number(e.target.value) || 1)}
        />
        <button
            type="button"
            aria-label="Increase quantity"
            disabled={value >= max}
            onClick={() => onChange(value + 1)}
            className="quantity__plus border border-end border-gray-100 flex-shrink-0 h-48 w-48 text-neutral-600 flex-center hover-bg-main-600 hover-text-white"
        >
            <i className="ph ph-plus" />
        </button>
    </div>
)

const CartSection = () => {
    const shop = useShop()
    const { lines, subtotal, coupon, couponValid, discount, delivery, total, gstIncluded } = shop.totals
    const [code, setCode] = useState('')
    const [message, setMessage] = useState('')

    const apply = (e) => {
        e.preventDefault()
        if (!code.trim()) return
        const r = shop.applyCoupon(code)
        setMessage(r.message)
        if (r.ok) setCode('')
    }

    if (lines.length === 0) {
        return (
            <section className="cart py-80">
                <div className="container container-lg text-center">
                    <span className="w-80 h-80 bg-main-50 text-main-600 text-4xl rounded-circle flex-center mx-auto mb-24">
                        <i className="ph ph-shopping-cart" />
                    </span>
                    <h5 className="mb-16">Your cart is empty</h5>
                    <p className="text-gray-700 mb-24">Add products from the shop and they'll show up here.</p>
                    <Link to="/shop" className="btn btn-main rounded-pill">Start shopping</Link>
                </div>
            </section>
        )
    }

    return (
        <section className="cart py-80">
            <div className="container container-lg">
                <div className="row gy-4">
                    <div className="col-xl-9 col-lg-8">
                        <div className="cart-table border border-gray-100 rounded-8 px-40 py-48">
                            <div className="overflow-x-auto scroll-sm scroll-sm-horizontal">
                                <table className="table style-three">
                                    <thead>
                                        <tr>
                                            <th className="h6 mb-0 text-lg fw-bold">Delete</th>
                                            <th className="h6 mb-0 text-lg fw-bold">Product Name</th>
                                            <th className="h6 mb-0 text-lg fw-bold">Price</th>
                                            <th className="h6 mb-0 text-lg fw-bold">Quantity</th>
                                            <th className="h6 mb-0 text-lg fw-bold">Subtotal</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {lines.map(({ product: p, quantity, lineTotal }) => {
                                            const max = shop.available(p.id)
                                            return (
                                                <tr key={p.id}>
                                                    <td>
                                                        <button
                                                            type="button"
                                                            onClick={() => shop.removeFromCart(p.id)}
                                                            className="remove-tr-btn flex-align gap-12 hover-text-danger-600"
                                                        >
                                                            <i className="ph ph-x-circle text-2xl d-flex" />
                                                            Remove
                                                        </button>
                                                    </td>
                                                    <td>
                                                        <div className="table-product d-flex align-items-center gap-24">
                                                            <Link to={productUrl(p.id)} className="table-product__thumb border border-gray-100 rounded-8 flex-center bg-white">
                                                                <img src={p.images[0]?.url} alt={p.name} />
                                                            </Link>
                                                            <div className="table-product__content text-start" style={{ maxWidth: 320 }}>
                                                                <h6 className="title text-lg fw-semibold mb-8">
                                                                    <Link to={productUrl(p.id)} className="link text-line-2">{p.name}</Link>
                                                                </h6>
                                                                <div className="flex-align gap-16 mb-8">
                                                                    <div className="flex-align gap-6">
                                                                        <span className="text-md fw-medium text-warning-600 d-flex">
                                                                            <i className="ph-fill ph-star" />
                                                                        </span>
                                                                        <span className="text-md fw-semibold text-gray-900">{p.ratings.average.toFixed(1)}</span>
                                                                    </div>
                                                                    <span className="text-sm fw-medium text-gray-200">|</span>
                                                                    <span className="text-neutral-600 text-sm">{p.brand}</span>
                                                                </div>
                                                                {quantity >= max && (
                                                                    <span className="text-xs text-danger-600">Only {max} in stock</span>
                                                                )}
                                                            </div>
                                                        </div>
                                                    </td>
                                                    <td>
                                                        <span className="text-lg h6 mb-0 fw-semibold">{formatPrice(p.price.amount)}</span>
                                                    </td>
                                                    <td>
                                                        <Quantity value={quantity} max={max} onChange={(q) => shop.setQuantity(p.id, Math.max(1, q))} />
                                                    </td>
                                                    <td>
                                                        <span className="text-lg h6 mb-0 fw-semibold">{formatPrice(lineTotal)}</span>
                                                    </td>
                                                </tr>
                                            )
                                        })}
                                    </tbody>
                                </table>
                            </div>
                            <div className="flex-between flex-wrap gap-16 mt-16">
                                <form className="flex-align gap-16" onSubmit={apply}>
                                    <input
                                        type="text"
                                        className="common-input"
                                        placeholder="Coupon code"
                                        aria-label="Coupon code"
                                        value={code}
                                        onChange={(e) => setCode(e.target.value)}
                                    />
                                    <button type="submit" className="btn btn-main py-18 w-100 rounded-8">
                                        Apply Coupon
                                    </button>
                                </form>
                                <button type="button" onClick={shop.clearCart} className="text-lg text-gray-500 hover-text-main-600 bg-transparent border-0">
                                    Clear cart
                                </button>
                            </div>
                            <p className="text-sm mt-12 mb-0" role="status" aria-live="polite">
                                {message}
                                {coupon && !couponValid && ` Add ${formatPrice(coupon.minOrder - subtotal)} more to use ${coupon.code}.`}
                            </p>
                        </div>
                    </div>
                    <div className="col-xl-3 col-lg-4">
                        <div className="cart-sidebar border border-gray-100 rounded-8 px-24 py-40">
                            <h6 className="text-xl mb-32">Cart Totals</h6>
                            <div className="bg-color-three rounded-8 p-24">
                                <div className="mb-32 flex-between gap-8">
                                    <span className="text-gray-900 font-heading-two">Subtotal</span>
                                    <span className="text-gray-900 fw-semibold">{formatPrice(subtotal)}</span>
                                </div>
                                {coupon && (
                                    <div className="mb-32 flex-between gap-8">
                                        <span className="text-gray-900 font-heading-two">
                                            Coupon {coupon.code}{' '}
                                            <button type="button" onClick={shop.removeCoupon} className="text-xs text-danger-600 bg-transparent border-0 p-0 text-decoration-underline">
                                                remove
                                            </button>
                                        </span>
                                        <span className="text-gray-900 fw-semibold">{discount ? `−${formatPrice(discount)}` : '—'}</span>
                                    </div>
                                )}
                                <div className="mb-32 flex-between gap-8">
                                    <span className="text-gray-900 font-heading-two">Delivery</span>
                                    <span className="text-gray-900 fw-semibold">{delivery ? formatPrice(delivery) : 'Free'}</span>
                                </div>
                                <div className="mb-0 flex-between gap-8">
                                    <span className="text-gray-900 font-heading-two">GST included</span>
                                    <span className="text-gray-900 fw-semibold">{formatPrice(gstIncluded)}</span>
                                </div>
                            </div>
                            <div className="bg-color-three rounded-8 p-24 mt-24">
                                <div className="flex-between gap-8">
                                    <span className="text-gray-900 text-xl fw-semibold">Total</span>
                                    <span className="text-gray-900 text-xl fw-semibold">{formatPrice(total)}</span>
                                </div>
                            </div>
                            {delivery > 0 && (
                                <p className="text-sm text-gray-700 mt-16 mb-0">
                                    Add {formatPrice(FREE_DELIVERY_FROM - (subtotal - discount))} more for free delivery.
                                </p>
                            )}
                            <Link to="/checkout" className="btn btn-main mt-40 py-18 w-100 rounded-8">
                                Proceed to checkout
                            </Link>
                        </div>
                    </div>
                </div>
            </div>
        </section>
    )
}

export default CartSection
