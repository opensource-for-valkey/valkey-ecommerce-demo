import React, { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { formatCount, formatPrice, useCatalog } from '../helper/catalog'
import { FREE_DELIVERY_FROM, useShop } from '../helper/shop'

// Product page for /product-details and /product-details-two, driven by ?id=<productId>.
// Without an id it shows the most popular product, so template links still land somewhere useful.

const Stars = ({ value, size = 'text-15' }) => (
    <div className="flex-align gap-4" aria-label={`${value.toFixed(1)} out of 5 stars`}>
        {[1, 2, 3, 4, 5].map((i) => {
            const icon = value >= i ? 'ph-fill ph-star' : value >= i - 0.5 ? 'ph-fill ph-star-half' : 'ph ph-star'
            return (
                <span key={i} className={`${size} fw-medium text-warning-600 d-flex`}>
                    <i className={icon} />
                </span>
            )
        })}
    </div>
)

const SpecRow = ({ label, value }) => (
    <li className="text-gray-400 mb-14 flex-align gap-14">
        <span className="w-20 h-20 bg-main-50 text-main-600 text-xs flex-center rounded-circle">
            <i className="ph ph-check" />
        </span>
        <span className="text-heading fw-medium">
            {label}: <span className="text-gray-500">{value}</span>
        </span>
    </li>
)

const ProductDetailsView = () => {
    const { catalog, error } = useCatalog()
    const [params] = useSearchParams()
    const id = params.get('id')
    const shop = useShop()

    const data = useMemo(() => {
        if (!catalog) return null
        const product = id
            ? catalog.products.find((p) => p.id === id)
            : [...catalog.products].sort((a, b) => b.popularity - a.popularity)[0]
        if (!product) return { product: null }
        const byId = new Map(catalog.categories.map((c) => [c.id, c]))
        const category = byId.get(product.categoryId)
        const parent = category?.parentId ? byId.get(category.parentId) : null
        const vendor = catalog.vendors.find((v) => v.id === product.vendorId)
        return { product, category, parent, vendor }
    }, [catalog, id])

    const [image, setImage] = useState(0)
    const [quantity, setQuantity] = useState(1)
    const [tab, setTab] = useState('description')
    const [notice, setNotice] = useState('')
    useEffect(() => {
        setImage(0)
        setQuantity(1)
        setNotice('')
    }, [id])

    if (error) {
        return <section className="product-details py-80"><div className="container container-lg"><p className="text-danger-600">Could not load the catalog: {error.message}</p></div></section>
    }
    if (!data) {
        return <section className="product-details py-80"><div className="container container-lg"><p>Loading product…</p></div></section>
    }
    if (!data.product) {
        return (
            <section className="product-details py-80">
                <div className="container container-lg text-center">
                    <h5 className="mb-16">We couldn't find that product</h5>
                    <p className="text-gray-700 mb-24">It may have been removed from the catalog.</p>
                    <Link to="/shop" className="btn btn-main rounded-pill">Browse the shop</Link>
                </div>
            </section>
        )
    }

    const { product, category, parent, vendor } = data
    const images = product.images.map((img, i) => ({
        src: i === 0 && img.largeUrl ? img.largeUrl : img.url,
        thumb: img.url,
        alt: img.alt,
    }))
    const { amount, compareAt } = product.price
    const discount = compareAt ? Math.round((1 - amount / compareAt) * 100) : 0
    const stock = shop.available(product.id)
    const inCart = shop.cart[product.id] ?? 0
    const canAdd = Math.max(0, stock - inCart)
    const wished = shop.inWishlist(product.id)
    const lowStock = stock > 0 && stock <= 20

    const add = () => {
        const qty = Math.min(quantity, canAdd)
        if (qty <= 0) return
        shop.addToCart(product.id, qty)
        setNotice(`Added ${qty} to your cart.`)
        setQuantity(1)
    }
    const share = async () => {
        const url = window.location.href
        try {
            if (navigator.share) await navigator.share({ title: product.name, url })
            else {
                await navigator.clipboard.writeText(url)
                setNotice('Link copied to the clipboard.')
            }
        } catch {
            // The user closed the share sheet.
        }
    }

    const specs = [
        ['Brand', product.brand],
        ['Category', [parent?.name, category?.name].filter(Boolean).join(' › ')],
        ...Object.entries(product.attributes).map(([k, v]) => [k[0].toUpperCase() + k.slice(1), v]),
        ['SKU', product.sku],
        ['Ships from', product.inventory.warehouse],
    ]

    return (
        <section className="product-details py-80">
            <div className="container container-lg">
                <div className="row gy-4">
                    <div className="col-lg-9">
                        <div className="row gy-4">
                            <div className="col-xl-6">
                                <div className="product-details__left">
                                    <div className="product-details__thumb-slider border border-gray-100 rounded-16">
                                        <div className="product-details__thumb flex-center h-100 p-24">
                                            <img
                                                src={images[image]?.src}
                                                alt={images[image]?.alt}
                                                style={{ maxHeight: 460, objectFit: 'contain' }}
                                            />
                                        </div>
                                    </div>
                                    {images.length > 1 && (
                                        <div className="mt-24 flex-align gap-16">
                                            {images.map((img, i) => (
                                                <button
                                                    type="button"
                                                    key={img.thumb}
                                                    onClick={() => setImage(i)}
                                                    aria-label={`Show image ${i + 1}`}
                                                    aria-pressed={i === image}
                                                    className={`max-w-120 max-h-120 flex-center border rounded-16 p-8 bg-white ${i === image ? 'border-main-600' : 'border-gray-100'}`}
                                                >
                                                    <img src={img.thumb} alt="" style={{ maxHeight: 96 }} />
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            </div>
                            <div className="col-xl-6">
                                <div className="product-details__content">
                                    <h5 className="mb-12">{product.name}</h5>
                                    <div className="flex-align flex-wrap gap-12">
                                        <div className="flex-align gap-12 flex-wrap">
                                            <Stars value={product.ratings.average} />
                                            <span className="text-sm fw-medium text-neutral-600">
                                                {product.ratings.average.toFixed(1)} star rating
                                            </span>
                                            <span className="text-sm fw-medium text-gray-500">
                                                ({product.ratings.count.toLocaleString('en-IN')})
                                            </span>
                                        </div>
                                        <span className="text-sm fw-medium text-gray-500">|</span>
                                        <span className="text-gray-900">
                                            <span className="text-gray-400">SKU: </span>{product.sku}
                                        </span>
                                    </div>
                                    <span className="mt-32 pt-32 text-gray-700 border-top border-gray-100 d-block" />
                                    <p className="text-gray-700">{product.shortDescription}</p>
                                    <div className="mt-32 flex-align flex-wrap gap-32">
                                        <div className="flex-align gap-8">
                                            <h4 className="mb-0">{formatPrice(amount)}</h4>
                                            {compareAt && (
                                                <span className="text-md text-gray-500 text-decoration-line-through">{formatPrice(compareAt)}</span>
                                            )}
                                            {discount > 0 && (
                                                <span className="product-card__badge bg-danger-600 px-8 py-4 text-sm text-white rounded-4">
                                                    {discount}% off
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                    <span className="text-sm text-gray-500 d-block mt-8">Inclusive of all taxes</span>
                                    <span className="mt-32 pt-32 text-gray-700 border-top border-gray-100 d-block" />
                                    <div className="mb-24">
                                        <div className="flex-align gap-12 mb-16">
                                            <span className={`w-32 h-32 bg-white flex-center rounded-circle box-shadow-xl ${stock ? 'text-main-600' : 'text-danger-600'}`}>
                                                <i className={stock ? 'ph-fill ph-package' : 'ph-fill ph-prohibit'} />
                                            </span>
                                            <h6 className="text-md mb-0 fw-bold text-gray-900">
                                                {!stock ? 'Out of stock' : lowStock ? `Only ${stock} left` : 'In stock'}
                                            </h6>
                                        </div>
                                        {lowStock && (
                                            <div className="progress w-100 bg-gray-100 rounded-pill h-8" role="progressbar" aria-label="Stock left" aria-valuenow={stock} aria-valuemin={0} aria-valuemax={20}>
                                                <div className="progress-bar bg-main-two-600 rounded-pill" style={{ width: `${(stock / 20) * 100}%` }} />
                                            </div>
                                        )}
                                        {inCart > 0 && (
                                            <span className="text-sm text-gray-700 mt-8 d-block">
                                                {inCart} already in your <Link to="/cart" className="text-decoration-underline">cart</Link>.
                                            </span>
                                        )}
                                    </div>
                                    <span className="text-gray-900 d-block mb-8">Quantity:</span>
                                    <div className="flex-between gap-16 flex-wrap">
                                        <div className="flex-align flex-wrap gap-16">
                                            <div className="border border-gray-100 rounded-pill py-9 px-16 flex-align">
                                                <button
                                                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                                                    type="button"
                                                    aria-label="Decrease quantity"
                                                    className="quantity__minus p-4 text-gray-700 hover-text-main-600 flex-center"
                                                >
                                                    <i className="ph ph-minus" />
                                                </button>
                                                <input
                                                    type="number"
                                                    aria-label="Quantity"
                                                    className="quantity__input border-0 text-center w-32"
                                                    value={quantity}
                                                    readOnly
                                                />
                                                <button
                                                    onClick={() => setQuantity((q) => Math.min(Math.max(1, canAdd), q + 1))}
                                                    type="button"
                                                    aria-label="Increase quantity"
                                                    className="quantity__plus p-4 text-gray-700 hover-text-main-600 flex-center"
                                                >
                                                    <i className="ph ph-plus" />
                                                </button>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={add}
                                                disabled={canAdd <= 0}
                                                className="btn btn-main rounded-pill flex-align d-inline-flex gap-8 px-48"
                                            >
                                                <i className="ph ph-shopping-cart" />
                                                {stock ? (canAdd ? 'Add To Cart' : 'All stock is in your cart') : 'Out of stock'}
                                            </button>
                                        </div>
                                        <div className="flex-align gap-12">
                                            <button
                                                type="button"
                                                onClick={() => shop.toggleWishlist(product.id)}
                                                aria-pressed={wished}
                                                aria-label={wished ? 'Remove from wishlist' : 'Add to wishlist'}
                                                className="w-52 h-52 bg-main-50 text-main-600 text-xl hover-bg-main-600 hover-text-white flex-center rounded-circle border-0"
                                            >
                                                <i className={wished ? 'ph-fill ph-heart' : 'ph ph-heart'} />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={share}
                                                aria-label="Share this product"
                                                className="w-52 h-52 bg-main-50 text-main-600 text-xl hover-bg-main-600 hover-text-white flex-center rounded-circle border-0"
                                            >
                                                <i className="ph ph-share-network" />
                                            </button>
                                        </div>
                                    </div>
                                    <p className="text-sm text-main-two-600 mt-16 mb-0" role="status" aria-live="polite">
                                        {notice}{' '}
                                        {notice.startsWith('Added') && <Link to="/cart" className="text-decoration-underline">View cart</Link>}
                                    </p>
                                    <span className="mt-32 pt-32 text-gray-700 border-top border-gray-100 d-block" />
                                    <div className="flex-between gap-16 p-12 border border-main-two-600 border-dashed rounded-8 mb-16">
                                        <span className="text-gray-900 fw-medium text-xs">
                                            Use code VALKEY10 for 10% off orders over {formatPrice(999)}
                                        </span>
                                        <Link to="/cart" className="text-xs fw-semibold text-main-two-600 text-decoration-underline hover-text-main-two-700">
                                            Go to cart
                                        </Link>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div className="col-lg-3">
                        <div className="product-details__sidebar border border-gray-100 rounded-16 overflow-hidden">
                            <div className="p-24">
                                <div className="flex-between bg-main-600 rounded-pill p-8 gap-8">
                                    <div className="flex-align gap-8">
                                        {vendor?.logo
                                            ? <img src={vendor.logo} alt="" className="w-44 h-44 rounded-circle" />
                                            : <span className="w-44 h-44 bg-white rounded-circle flex-center text-2xl"><i className="ph ph-storefront" /></span>}
                                        <span className="text-white text-sm">by {vendor?.name ?? 'ValkeyMarket'}</span>
                                    </div>
                                    <Link to="/vendor-details" className="btn btn-white rounded-pill text-xs px-12 py-8 flex-shrink-0">
                                        View store
                                    </Link>
                                </div>
                            </div>
                            {[
                                ['ph-fill ph-truck', 'Fast delivery', `Next-day delivery in ValkeyLand. Free on orders over ${formatPrice(FREE_DELIVERY_FROM)}.`],
                                ['ph-fill ph-arrow-u-up-left', 'Easy 7-day returns', 'Return it unused within 7 days.'],
                                ['ph-fill ph-check-circle', 'Pickup', `Collect from ${product.inventory.warehouse}, usually ready in 24 hours.`],
                                ['ph-fill ph-credit-card', 'Payment', 'UPI, cards, net banking or cash on delivery.'],
                            ].map(([icon, title, text]) => (
                                <div key={title} className="p-24 bg-color-one d-flex align-items-start gap-24 border-bottom border-gray-100">
                                    <span className="w-44 h-44 bg-white text-main-600 rounded-circle flex-center text-2xl flex-shrink-0">
                                        <i className={icon} />
                                    </span>
                                    <div>
                                        <h6 className="text-sm mb-8">{title}</h6>
                                        <p className="text-gray-700">{text}</p>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
                <div className="pt-80">
                    <div className="product-dContent border rounded-24">
                        <div className="product-dContent__header border-bottom border-gray-100 flex-between flex-wrap gap-16">
                            <ul className="nav common-tab nav-pills mb-3" role="tablist">
                                {[['description', 'Description'], ['specifications', 'Specifications'], ['reviews', 'Reviews']].map(([key, label]) => (
                                    <li key={key} className="nav-item" role="presentation">
                                        <button
                                            type="button"
                                            role="tab"
                                            aria-selected={tab === key}
                                            className={`nav-link ${tab === key ? 'active' : ''}`}
                                            onClick={() => setTab(key)}
                                        >
                                            {label}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                            <span className="text-sm text-gray-500 px-16">
                                Data: Amazon Berkeley Objects (Amazon.com, CC BY 4.0)
                            </span>
                        </div>
                        <div className="product-dContent__box">
                            {tab === 'description' && (
                                <div className="mb-40">
                                    <h6 className="mb-24">Product Description</h6>
                                    {product.features.length ? (
                                        <ul className="list-inside mt-16 ms-16">
                                            {product.features.map((f) => (
                                                <li key={f} className="text-gray-500 mb-8">{f}</li>
                                            ))}
                                        </ul>
                                    ) : (
                                        <p className="text-gray-500">{product.description}</p>
                                    )}
                                    {product.tags.length > 0 && (
                                        <div className="flex-align flex-wrap gap-8 mt-24">
                                            {product.tags.map((t) => (
                                                <span key={t} className="text-xs bg-color-three text-heading px-12 py-4 rounded-pill">{t}</span>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}
                            {tab === 'specifications' && (
                                <div className="mb-40">
                                    <h6 className="mb-24">Product Specifications</h6>
                                    <ul className="mt-32">
                                        {specs.filter(([, v]) => v).map(([k, v]) => <SpecRow key={k} label={k} value={v} />)}
                                    </ul>
                                </div>
                            )}
                            {tab === 'reviews' && (
                                <div className="mb-40">
                                    <h6 className="mb-24">Customer Reviews</h6>
                                    <div className="flex-align gap-16">
                                        <h2 className="mb-0">{product.ratings.average.toFixed(1)}</h2>
                                        <div>
                                            <Stars value={product.ratings.average} size="text-xl" />
                                            <span className="text-gray-500 text-sm">{formatCount(product.ratings.count)} ratings</span>
                                        </div>
                                    </div>
                                    <p className="text-gray-500 mt-24 mb-0">
                                        Written reviews aren't part of the demo catalog yet. Ratings are sample data.
                                    </p>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        </section>
    )
}

export default ProductDetailsView
