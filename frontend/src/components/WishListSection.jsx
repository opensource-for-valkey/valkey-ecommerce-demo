import React from "react";
import { Link } from "react-router-dom";
import { formatPrice, useCatalog } from '../helper/catalog'
import { useShop } from '../helper/shop'

const productUrl = (id) => `/product-details?id=${encodeURIComponent(id)}`

const WishListSection = () => {
  const { catalog } = useCatalog()
  const shop = useShop()
  const byId = new Map((catalog?.products ?? []).map((p) => [p.id, p]))
  const items = shop.wishlist.map((id) => byId.get(id)).filter(Boolean)

  if (!catalog) {
    return <section className='cart py-80'><div className='container container-lg'><p>Loading your wishlist…</p></div></section>
  }

  if (items.length === 0) {
    return (
      <section className='cart py-80'>
        <div className='container container-lg text-center'>
          <span className='w-80 h-80 bg-main-50 text-main-600 text-4xl rounded-circle flex-center mx-auto mb-24'>
            <i className='ph ph-heart' />
          </span>
          <h5 className='mb-16'>Your wishlist is empty</h5>
          <p className='text-gray-700 mb-24'>Tap the heart on a product page to save it here.</p>
          <Link to='/shop' className='btn btn-main rounded-pill'>Browse the shop</Link>
        </div>
      </section>
    )
  }

  return (
    <section className='cart py-80'>
      <div className='container container-lg'>
        <div className='row gy-4'>
          <div className='col-lg-11'>
            <div className='cart-table border border-gray-100 rounded-8'>
              <div className='overflow-x-auto scroll-sm scroll-sm-horizontal'>
                <table className='table rounded-8 overflow-hidden'>
                  <thead>
                    <tr className='border-bottom border-neutral-100'>
                      <th className='h6 mb-0 text-lg fw-bold px-40 py-32 border-end border-neutral-100'>Delete</th>
                      <th className='h6 mb-0 text-lg fw-bold px-40 py-32 border-end border-neutral-100'>Product Name</th>
                      <th className='h6 mb-0 text-lg fw-bold px-40 py-32 border-end border-neutral-100'>Unit Price</th>
                      <th className='h6 mb-0 text-lg fw-bold px-40 py-32 border-end border-neutral-100'>Stock Status</th>
                      <th className='h6 mb-0 text-lg fw-bold px-40 py-32'><span className='visually-hidden'>Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((p) => {
                      const stock = shop.available(p.id)
                      const inCart = shop.cart[p.id] ?? 0
                      return (
                        <tr key={p.id}>
                          <td className='px-40 py-32 border-end border-neutral-100'>
                            <button
                              type='button'
                              onClick={() => shop.removeFromWishlist(p.id)}
                              className='remove-tr-btn flex-align gap-12 hover-text-danger-600'
                            >
                              <i className='ph ph-x-circle text-2xl d-flex' />
                              Remove
                            </button>
                          </td>
                          <td className='px-40 py-32 border-end border-neutral-100'>
                            <div className='table-product d-flex align-items-center gap-24'>
                              <Link to={productUrl(p.id)} className='table-product__thumb border border-gray-100 rounded-8 flex-center bg-white'>
                                <img src={p.images[0]?.url} alt={p.name} />
                              </Link>
                              <div className='table-product__content text-start' style={{ maxWidth: 320 }}>
                                <h6 className='title text-lg fw-semibold mb-8'>
                                  <Link to={productUrl(p.id)} className='link text-line-2'>{p.name}</Link>
                                </h6>
                                <div className='flex-align gap-16 mb-8'>
                                  <div className='flex-align gap-6'>
                                    <span className='text-md fw-medium text-warning-600 d-flex'>
                                      <i className='ph-fill ph-star' />
                                    </span>
                                    <span className='text-md fw-semibold text-gray-900'>{p.ratings.average.toFixed(1)}</span>
                                  </div>
                                  <span className='text-sm fw-medium text-gray-200'>|</span>
                                  <span className='text-neutral-600 text-sm'>{p.brand}</span>
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className='px-40 py-32 border-end border-neutral-100'>
                            <span className='text-lg h6 mb-0 fw-semibold'>{formatPrice(p.price.amount)}</span>
                            {p.price.compareAt && (
                              <span className='text-sm text-gray-400 text-decoration-line-through d-block'>{formatPrice(p.price.compareAt)}</span>
                            )}
                          </td>
                          <td className='px-40 py-32 border-end border-neutral-100'>
                            <span className={`text-lg h6 mb-0 fw-semibold ${stock ? '' : 'text-danger-600'}`}>
                              {stock ? (stock <= 20 ? `Only ${stock} left` : 'In Stock') : 'Out of stock'}
                            </span>
                          </td>
                          <td className='px-40 py-32'>
                            {inCart ? (
                              <Link to='/cart' className='btn btn-outline-main rounded-8 px-48'>
                                In your cart ({inCart}) <i className='ph ph-shopping-cart' />
                              </Link>
                            ) : (
                              <button
                                type='button'
                                disabled={!stock}
                                onClick={() => shop.addToCart(p.id, 1)}
                                className='btn btn-main-two rounded-8 px-64'
                              >
                                Add To Cart <i className='ph ph-shopping-cart' />
                              </button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default WishListSection;
