import React from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useCatalog } from '../helper/catalog'

// Breadcrumb for the product page: Home › Shop › Category › Subcategory › Product.
const BreadcrumbTwo = ({ title = 'Product Details' }) => {
    const { catalog } = useCatalog()
    const [params] = useSearchParams()
    const id = params.get('id')
    let trail = []
    let current = title
    if (catalog) {
        const product = id
            ? catalog.products.find((p) => p.id === id)
            : [...catalog.products].sort((a, b) => b.popularity - a.popularity)[0]
        if (product) {
            const byId = new Map(catalog.categories.map((c) => [c.id, c]))
            const sub = byId.get(product.categoryId)
            const top = sub?.parentId ? byId.get(sub.parentId) : null
            trail = [top, sub].filter(Boolean).map((c) => ({ name: c.name, url: `/shop?category=${c.slug}` }))
            current = product.name.length > 48 ? `${product.name.slice(0, 46).replace(/\s+\S*$/, '')}…` : product.name
        }
    }
    const crumbs = [{ name: 'Shop', url: '/shop' }, ...trail]
    return (
        <div className="breadcrumb py-26 bg-color-one">
            <div className="container container-lg">
                <div className="breadcrumb-wrapper flex-between flex-wrap gap-16">
                    <h6 className="mb-0">{title}</h6>
                    <ul className="flex-align gap-8 flex-wrap">
                        <li className="text-sm">
                            <Link to="/" className="text-main-600 flex-align gap-8">
                                <i className="ph ph-house" />
                                Home
                            </Link>
                        </li>
                        {crumbs.map((c) => (
                            <React.Fragment key={c.url}>
                                <li className="flex-align text-gray-500">
                                    <i className="ph ph-caret-right" />
                                </li>
                                <li className="text-sm">
                                    <Link to={c.url} className="text-main-600 flex-align gap-8">{c.name}</Link>
                                </li>
                            </React.Fragment>
                        ))}
                        <li className="flex-align text-gray-500">
                            <i className="ph ph-caret-right" />
                        </li>
                        <li className="text-sm text-neutral-600" aria-current="page">{current}</li>
                    </ul>
                </div>
            </div>
        </div>
    )
}

export default BreadcrumbTwo
