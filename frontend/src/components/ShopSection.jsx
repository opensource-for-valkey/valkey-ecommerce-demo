import React, { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import ReactSlider from 'react-slider'
import { formatCount, formatPrice, useCatalog } from '../helper/catalog'
import { useShop } from '../helper/shop'

const PAGE_SIZE = 20
const RATINGS = [4.5, 4, 3.5]
const SORTS = {
    popular: { label: 'Popular', compare: (a, b) => b.popularity - a.popularity },
    latest: { label: 'Latest', compare: (a, b) => b.createdAtTs - a.createdAtTs },
    'price-asc': { label: 'Price: low to high', compare: (a, b) => a.price.amount - b.price.amount },
    'price-desc': { label: 'Price: high to low', compare: (a, b) => b.price.amount - a.price.amount },
    rating: { label: 'Top rated', compare: (a, b) => b.ratings.average - a.ratings.average },
}

const ProductCard = ({ product }) => {
    const image = product.images.find((i) => i.isPrimary) ?? product.images[0]
    const { amount, compareAt } = product.price
    const shop = useShop()
    const stock = shop.available(product.id)
    const inStock = stock > 0
    const inCart = shop.cart[product.id] ?? 0
    const detailsUrl = `/product-details?id=${encodeURIComponent(product.id)}`
    return (
        <div className="product-card h-100 p-16 border border-gray-100 hover-border-main-600 rounded-16 position-relative transition-2">
            <Link to={detailsUrl} className="product-card__thumb flex-center rounded-8 bg-white position-relative">
                {image && (
                    <img
                        src={image.url}
                        alt={image.alt}
                        loading="lazy"
                        className="w-auto max-w-unset"
                        style={{ maxHeight: 200, objectFit: 'contain' }}
                    />
                )}
                {compareAt && (
                    <span className="product-card__badge bg-danger-600 px-8 py-4 text-sm text-white position-absolute inset-inline-start-0 inset-block-start-0">
                        Sale {Math.round((1 - amount / compareAt) * 100)}%
                    </span>
                )}
            </Link>
            <div className="product-card__content mt-16">
                <h6 className="title text-lg fw-semibold mt-12 mb-8">
                    <Link to={detailsUrl} className="link text-line-2" tabIndex={0}>
                        {product.name}
                    </Link>
                </h6>
                <span className="text-sm text-gray-500">{product.brand}</span>
                <div className="flex-align mb-20 mt-16 gap-6">
                    <span className="text-xs fw-medium text-gray-500">{product.ratings.average.toFixed(1)}</span>
                    <span className="text-15 fw-medium text-warning-600 d-flex">
                        <i className="ph-fill ph-star" />
                    </span>
                    <span className="text-xs fw-medium text-gray-500">({formatCount(product.ratings.count)})</span>
                </div>
                <div className="product-card__price my-20">
                    {compareAt && (
                        <span className="text-gray-400 text-md fw-semibold text-decoration-line-through me-8">
                            {formatPrice(compareAt)}
                        </span>
                    )}
                    <span className="text-heading text-md fw-semibold">{formatPrice(amount)}</span>
                </div>
                {inStock ? (
                    <button
                        type="button"
                        onClick={() => shop.addToCart(product.id)}
                        disabled={inCart >= stock}
                        className="product-card__cart btn bg-gray-50 text-heading hover-bg-main-600 hover-text-white py-11 px-24 rounded-8 flex-center gap-8 fw-medium w-100"
                    >
                        {inCart ? `In cart (${inCart}) · Add one` : 'Add To Cart'} <i className="ph ph-shopping-cart" />
                    </button>
                ) : (
                    <span className="product-card__cart btn bg-gray-50 text-gray-500 py-11 px-24 rounded-8 flex-center gap-8 fw-medium">
                        Out of stock
                    </span>
                )}
            </div>
        </div>
    )
}

const ShopSection = () => {
    const { catalog, error } = useCatalog()
    const [searchParams, setSearchParams] = useSearchParams()
    const [grid, setGrid] = useState(false)
    const [active, setActive] = useState(false)

    const categorySlug = searchParams.get('category') ?? ''
    const brand = searchParams.get('brand') ?? ''
    const minRating = Number(searchParams.get('rating') ?? 0)
    const sort = SORTS[searchParams.get('sort')] ? searchParams.get('sort') : 'popular'
    const page = Math.max(1, Number.parseInt(searchParams.get('page') ?? '1', 10) || 1)
    const minPrice = Number(searchParams.get('min') ?? 0)
    const maxPriceParam = searchParams.get('max')

    const maxCatalogPrice = useMemo(
        () => (catalog ? Math.max(...catalog.products.map((p) => p.price.amount)) : 0),
        [catalog],
    )
    const maxPrice = maxPriceParam ? Number(maxPriceParam) : maxCatalogPrice
    const [priceRange, setPriceRange] = useState([0, 0])
    useEffect(() => setPriceRange([minPrice, maxPrice]), [minPrice, maxPrice])

    const update = (changes) => {
        const next = new URLSearchParams(searchParams)
        for (const [k, v] of Object.entries(changes)) {
            if (v === '' || v === null || v === undefined) next.delete(k)
            else next.set(k, String(v))
        }
        if (!('page' in changes)) next.delete('page')
        setSearchParams(next)
        window.scrollTo({ top: 0, behavior: 'smooth' })
    }

    const derived = useMemo(() => {
        if (!catalog) return null
        const byId = new Map(catalog.categories.map((c) => [c.id, c]))
        const topLevel = catalog.categories.filter((c) => !c.parentId)
        const selected = catalog.categories.find((c) => c.slug === categorySlug)
        const inCategory = (p) => {
            if (!selected) return true
            const c = byId.get(p.categoryId)
            return c.id === selected.id || c.parentId === selected.id
        }
        const counts = new Map()
        for (const p of catalog.products) {
            const c = byId.get(p.categoryId)
            counts.set(c.id, (counts.get(c.id) ?? 0) + 1)
            counts.set(c.parentId, (counts.get(c.parentId) ?? 0) + 1)
        }
        const scoped = catalog.products.filter(inCategory)
        const brandCounts = new Map()
        for (const p of scoped) brandCounts.set(p.brand, (brandCounts.get(p.brand) ?? 0) + 1)
        const brands = [...brandCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
        const results = scoped
            .filter((p) => !brand || p.brand === brand)
            .filter((p) => p.ratings.average >= minRating)
            .filter((p) => p.price.amount >= minPrice && p.price.amount <= maxPrice)
            .sort(SORTS[sort].compare)
        return { byId, topLevel, selected, counts, brands, results }
    }, [catalog, categorySlug, brand, minRating, minPrice, maxPrice, sort])

    if (error) {
        return (
            <section className="shop py-80">
                <div className="container container-lg">
                    <p className="text-danger-600">Could not load the product catalog: {error.message}</p>
                </div>
            </section>
        )
    }
    if (!derived) {
        return (
            <section className="shop py-80">
                <div className="container container-lg">
                    <p>Loading products…</p>
                </div>
            </section>
        )
    }

    const { byId, topLevel, selected, counts, brands, results } = derived
    const pages = Math.max(1, Math.ceil(results.length / PAGE_SIZE))
    const current = Math.min(page, pages)
    const pageItems = results.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)
    const expandedTop = selected ? (selected.parentId ? byId.get(selected.parentId) : selected) : null

    const categoryButton = (c, extraClass = '') => (
        <button
            type="button"
            onClick={() => update({ category: c.slug, brand: '' })}
            className={`text-start bg-transparent border-0 p-0 hover-text-main-600 ${selected?.id === c.id ? 'text-main-two-600 fw-semibold' : 'text-gray-900'} ${extraClass}`}
        >
            {c.name} ({counts.get(c.id) ?? 0})
        </button>
    )

    return (
        <section className="shop py-80">
            <div className={`side-overlay ${active && "show"}`}></div>
            <div className="container container-lg">
                <div className="row">
                    {/* Sidebar Start */}
                    <div className="col-lg-3">
                        <div className={`shop-sidebar ${active && "active"}`}>
                            <button
                                onClick={() => setActive(!active)}
                                type="button"
                                aria-label="Close filters"
                                className="shop-sidebar__close d-lg-none d-flex w-32 h-32 flex-center border border-gray-100 rounded-circle hover-bg-main-600 position-absolute inset-inline-end-0 me-10 mt-8 hover-text-white hover-border-main-600"
                            >
                                <i className="ph ph-x" />
                            </button>
                            <div className="shop-sidebar__box border border-gray-100 rounded-8 p-32 mb-32">
                                <h6 className="text-xl border-bottom border-gray-100 pb-24 mb-24">Product Category</h6>
                                <ul className="max-h-540 overflow-y-auto scroll-sm">
                                    <li className="mb-24">
                                        <button
                                            type="button"
                                            onClick={() => update({ category: '', brand: '' })}
                                            className={`text-start bg-transparent border-0 p-0 hover-text-main-600 ${!selected ? 'text-main-two-600 fw-semibold' : 'text-gray-900'}`}
                                        >
                                            All products ({catalog.products.length})
                                        </button>
                                    </li>
                                    {topLevel.map((top) => (
                                        <li key={top.id} className="mb-24">
                                            {categoryButton(top)}
                                            {expandedTop?.id === top.id && (
                                                <ul className="ps-16 mt-16">
                                                    {top.children.map((id) => (
                                                        <li key={id} className="mb-12">
                                                            {categoryButton(byId.get(id), 'text-sm')}
                                                        </li>
                                                    ))}
                                                </ul>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            </div>
                            <div className="shop-sidebar__box border border-gray-100 rounded-8 p-32 mb-32">
                                <h6 className="text-xl border-bottom border-gray-100 pb-24 mb-24">Filter by Price</h6>
                                <div className="custom--range">
                                    <ReactSlider
                                        className="horizontal-slider"
                                        thumbClassName="example-thumb"
                                        trackClassName="example-track"
                                        min={0}
                                        max={maxCatalogPrice}
                                        step={100}
                                        value={priceRange}
                                        onChange={setPriceRange}
                                        ariaLabel={['Minimum price', 'Maximum price']}
                                        ariaValuetext={(state) => formatPrice(state.valueNow)}
                                        renderThumb={(props, state) => {
                                            const { key, ...restProps } = props
                                            return <div {...restProps} key={state.index} />
                                        }}
                                        pearling
                                        minDistance={100}
                                    />
                                    <br />
                                    <div className="flex-between flex-wrap gap-8 mt-24">
                                        <span className="text-sm text-gray-900">
                                            {formatPrice(priceRange[0])} – {formatPrice(priceRange[1])}
                                        </span>
                                        <button
                                            type="button"
                                            className="btn btn-main h-40 flex-align"
                                            onClick={() => update({
                                                min: priceRange[0] > 0 ? priceRange[0] : '',
                                                max: priceRange[1] < maxCatalogPrice ? priceRange[1] : '',
                                            })}
                                        >
                                            Filter
                                        </button>
                                    </div>
                                </div>
                            </div>
                            <div className="shop-sidebar__box border border-gray-100 rounded-8 p-32 mb-32">
                                <h6 className="text-xl border-bottom border-gray-100 pb-24 mb-24">Filter by Rating</h6>
                                <ul>
                                    {[0, ...RATINGS].map((r) => (
                                        <li key={r} className="mb-16">
                                            <div className="form-check common-check common-radio">
                                                <input
                                                    className="form-check-input"
                                                    type="radio"
                                                    name="rating"
                                                    id={`rating-${r}`}
                                                    checked={minRating === r}
                                                    onChange={() => update({ rating: r || '' })}
                                                />
                                                <label className="form-check-label" htmlFor={`rating-${r}`}>
                                                    {r ? `${r} stars & up` : 'Any rating'}
                                                </label>
                                            </div>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                            <div className="shop-sidebar__box border border-gray-100 rounded-8 p-32 mb-32">
                                <h6 className="text-xl border-bottom border-gray-100 pb-24 mb-24">Filter by Brand</h6>
                                <ul className="max-h-540 overflow-y-auto scroll-sm">
                                    {[['', null], ...brands].map(([b, n]) => (
                                        <li key={b || 'all'} className="mb-16">
                                            <div className="form-check common-check common-radio">
                                                <input
                                                    className="form-check-input"
                                                    type="radio"
                                                    name="brand"
                                                    id={`brand-${b || 'all'}`}
                                                    checked={brand === b}
                                                    onChange={() => update({ brand: b })}
                                                />
                                                <label className="form-check-label" htmlFor={`brand-${b || 'all'}`}>
                                                    {b ? `${b} (${n})` : 'All brands'}
                                                </label>
                                            </div>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        </div>
                    </div>
                    {/* Sidebar End */}
                    {/* Content Start */}
                    <div className="col-lg-9">
                        <div className="flex-between gap-16 flex-wrap mb-40">
                            <span className="text-gray-900">
                                {results.length
                                    ? `Showing ${(current - 1) * PAGE_SIZE + 1}-${(current - 1) * PAGE_SIZE + pageItems.length} of ${results.length} results`
                                    : 'No products match these filters'}
                                {selected ? ` in ${selected.name}` : ''}
                            </span>
                            <div className="position-relative flex-align gap-16 flex-wrap">
                                <div className="list-grid-btns flex-align gap-16">
                                    <button onClick={() => setGrid(true)}
                                        type="button"
                                        aria-label="List view"
                                        className={`w-44 h-44 flex-center border rounded-6 text-2xl list-btn border-gray-100 ${grid === true && "border-main-600 text-white bg-main-600"}`}
                                    >
                                        <i className="ph-bold ph-list-dashes" />
                                    </button>
                                    <button onClick={() => setGrid(false)}
                                        type="button"
                                        aria-label="Grid view"
                                        className={`w-44 h-44 flex-center border rounded-6 text-2xl grid-btn border-gray-100 ${grid === false && "border-main-600 text-white bg-main-600"}`}
                                    >
                                        <i className="ph ph-squares-four" />
                                    </button>
                                </div>
                                <div className="position-relative text-gray-500 flex-align gap-4 text-14">
                                    <label htmlFor="sorting" className="text-inherit flex-shrink-0">Sort by: </label>
                                    <select
                                        value={sort}
                                        onChange={(e) => update({ sort: e.target.value === 'popular' ? '' : e.target.value })}
                                        className="form-control common-input px-14 py-14 text-inherit rounded-6 w-auto"
                                        id="sorting"
                                    >
                                        {Object.entries(SORTS).map(([value, s]) => (
                                            <option key={value} value={value}>{s.label}</option>
                                        ))}
                                    </select>
                                </div>
                                <button onClick={() => setActive(!active)}
                                    type="button"
                                    aria-label="Show filters"
                                    className="w-44 h-44 d-lg-none d-flex flex-center border border-gray-100 rounded-6 text-2xl sidebar-btn"
                                >
                                    <i className="ph-bold ph-funnel" />
                                </button>
                            </div>
                        </div>
                        <div className={`list-grid-wrapper ${grid && "list-view"}`}>
                            {pageItems.map((p) => <ProductCard key={p.id} product={p} />)}
                        </div>
                        {pages > 1 && (
                            <ul className="pagination flex-center flex-wrap gap-16 mt-40">
                                <li className="page-item">
                                    <button
                                        type="button"
                                        aria-label="Previous page"
                                        disabled={current === 1}
                                        onClick={() => update({ page: current - 1 })}
                                        className="page-link h-64 w-64 flex-center text-xxl rounded-8 fw-medium text-neutral-600 border border-gray-100"
                                    >
                                        <i className="ph-bold ph-arrow-left" />
                                    </button>
                                </li>
                                {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
                                    <li key={n} className={`page-item ${n === current ? 'active' : ''}`}>
                                        <button
                                            type="button"
                                            aria-current={n === current ? 'page' : undefined}
                                            onClick={() => update({ page: n })}
                                            className="page-link h-64 w-64 flex-center text-md rounded-8 fw-medium text-neutral-600 border border-gray-100"
                                        >
                                            {String(n).padStart(2, '0')}
                                        </button>
                                    </li>
                                ))}
                                <li className="page-item">
                                    <button
                                        type="button"
                                        aria-label="Next page"
                                        disabled={current === pages}
                                        onClick={() => update({ page: current + 1 })}
                                        className="page-link h-64 w-64 flex-center text-xxl rounded-8 fw-medium text-neutral-600 border border-gray-100"
                                    >
                                        <i className="ph-bold ph-arrow-right" />
                                    </button>
                                </li>
                            </ul>
                        )}
                        <p className="text-xs text-gray-500 mt-40">
                            Product data and images:{' '}
                            <a href="https://registry.opendata.aws/amazon-berkeley-objects/" target="_blank" rel="noopener noreferrer">
                                Amazon Berkeley Objects
                            </a>{' '}
                            by Amazon.com,{' '}
                            <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>.
                            Names are shortened; prices, ratings, stock and sellers are made up for the demo.
                        </p>
                    </div>
                    {/* Content End */}
                </div>
            </div>
        </section>
    )
}

export default ShopSection
