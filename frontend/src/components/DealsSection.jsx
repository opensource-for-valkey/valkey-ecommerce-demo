import React, { useEffect, useState } from "react";
import { getCountdown } from "../helper/Countdown";
import { Link } from "react-router-dom";
import { useCatalogProducts } from '../helper/catalog'
import { useBannerProducts } from '../helper/catalog'

const DealsSection = () => {
    const B = useBannerProducts('DealsSection', 1, { categories: ['shoes', 'jewelry', 'bags-travel'], deals: true });
    const P = useCatalogProducts('DealsSection', 3);
  const [timeLeft, setTimeLeft] = useState(getCountdown());

  useEffect(() => {
    const interval = setInterval(() => {
      setTimeLeft(getCountdown());
    }, 1000);

    return () => clearInterval(interval);
  }, []);
  return (
    <section className='deals pb-120'>
      <div className='container container-lg'>
        <div
          className='bg-neutral-600 rounded-48 bg-img'
          style={{ backgroundImage: "url(assets/images/bg/pattern-two.png)" }}
        >
          <div className='row gy-4 align-items-center'>
            <div className='col-xl-6 d-md-block d-none'>
              <div className='position-relative px-24'>
                <ul className='products-group'>
                  <li className='products-group__list pt-12'>
                    <span className='w-32 h-32 border border-white rounded-circle flex-center position-relative overflow-hidden border-2 bg-blur cursor-pointer'>
                      <span className='w-12 h-12 rounded-circle bg-white' />
                    </span>
                    <div className='products-group__card product-card w-100 p-16 border border-gray-100 hover-border-main-600 max-w-340 rounded-16 transition-2 bg-white position-absolute bottom-100 start-50 min-width-max-content rotate-10 transition-2'>
                      <div className='product-card__thumb rounded-8 bg-gray-50 position-relative'>
                        <Link
                          to={P[0].url}
                          className='w-100 h-100 flex-center'
                        >
                          <img
                            src={P[0].img}
                            alt={P[0].name}
                            className='w-auto max-w-unset'
                          />
                        </Link>
                        <button
                          type='button'
                          className='z-1 position-absolute inset-inline-end-0 inset-block-start-0 me-16 mt-16  text-neutral-600 text-xl flex-center hover-text-main-two-600 wishlist-btn'
                        >
                          <i className='ph-fill ph-heart text-main-two-600' />
                        </button>
                      </div>
                      <div className='product-card__content mt-16 w-100'>
                        <h6 className='title text-2xl fw-semibold my-8'>
                          <Link
                            to={P[0].url}
                            className='link text-line-2'
                            tabIndex={0}
                          >{P[0].name}</Link>
                        </h6>
                        <div className='product-card__price mt-8 mb-8'>
                          <span className='text-neutral-600 text-lg fw-semibold'>
                            {P[0].price} USD
                          </span>
                          <span className='text-gray-400 text-lg fw-semibold text-decoration-line-through'>{P[0].oldPrice} USD
                          </span>
                        </div>
                        <div className='flex-align gap-6'>
                          <span className='text-lg fw-medium text-warning-600 d-flex'>
                            <i className='ph-fill ph-star' />
                          </span>
                          <span className='text-lg fw-medium text-gray-500'>{P[0].rating}</span>
                          <span className='text-lg fw-medium text-gray-500'>
                            (12K)
                          </span>
                        </div>
                      </div>
                    </div>
                  </li>
                  <li className='products-group__list pt-12'>
                    <span className='w-32 h-32 border border-white rounded-circle flex-center position-relative overflow-hidden border-2 bg-blur cursor-pointer'>
                      <span className='w-12 h-12 rounded-circle bg-white' />
                    </span>
                    <div className='products-group__card product-card w-100 p-16 border border-gray-100 hover-border-main-600 max-w-340 rounded-16 transition-2 bg-white position-absolute bottom-100 start-50 min-width-max-content rotate-10 transition-2'>
                      <div className='product-card__thumb rounded-8 bg-gray-50 position-relative'>
                        <Link
                          to={P[1].url}
                          className='w-100 h-100 flex-center'
                        >
                          <img
                            src={P[1].img}
                            alt={P[1].name}
                            className='w-auto max-w-unset'
                          />
                        </Link>
                        <button
                          type='button'
                          className='z-1 position-absolute inset-inline-end-0 inset-block-start-0 me-16 mt-16  text-neutral-600 text-xl flex-center hover-text-main-two-600 wishlist-btn'
                        >
                          <i className='ph-fill ph-heart text-main-two-600' />
                        </button>
                      </div>
                      <div className='product-card__content mt-16 w-100'>
                        <h6 className='title text-2xl fw-semibold my-8'>
                          <Link
                            to={P[1].url}
                            className='link text-line-2'
                            tabIndex={0}
                          >{P[1].name}</Link>
                        </h6>
                        <div className='product-card__price mt-8 mb-8'>
                          <span className='text-neutral-600 text-lg fw-semibold'>
                            {P[1].price} USD
                          </span>
                          <span className='text-gray-400 text-lg fw-semibold text-decoration-line-through'>{P[1].oldPrice} USD
                          </span>
                        </div>
                        <div className='flex-align gap-6'>
                          <span className='text-lg fw-medium text-warning-600 d-flex'>
                            <i className='ph-fill ph-star' />
                          </span>
                          <span className='text-lg fw-medium text-gray-500'>{P[1].rating}</span>
                          <span className='text-lg fw-medium text-gray-500'>
                            (12K)
                          </span>
                        </div>
                      </div>
                    </div>
                  </li>
                  <li className='products-group__list pt-12'>
                    <span className='w-32 h-32 border border-white rounded-circle flex-center position-relative overflow-hidden border-2 bg-blur cursor-pointer'>
                      <span className='w-12 h-12 rounded-circle bg-white' />
                    </span>
                    <div className='products-group__card product-card w-100 p-16 border border-gray-100 hover-border-main-600 max-w-340 rounded-16 transition-2 bg-white position-absolute bottom-100 start-50 min-width-max-content rotate-10 transition-2'>
                      <div className='product-card__thumb rounded-8 bg-gray-50 position-relative'>
                        <Link
                          to={P[2].url}
                          className='w-100 h-100 flex-center'
                        >
                          <img
                            src={P[2].img}
                            alt={P[2].name}
                            className='w-auto max-w-unset'
                          />
                        </Link>
                        <button
                          type='button'
                          className='z-1 position-absolute inset-inline-end-0 inset-block-start-0 me-16 mt-16  text-neutral-600 text-xl flex-center hover-text-main-two-600 wishlist-btn'
                        >
                          <i className='ph-fill ph-heart text-main-two-600' />
                        </button>
                      </div>
                      <div className='product-card__content mt-16 w-100'>
                        <h6 className='title text-2xl fw-semibold my-8'>
                          <Link
                            to={P[2].url}
                            className='link text-line-2'
                            tabIndex={0}
                          >{P[2].name}</Link>
                        </h6>
                        <div className='product-card__price mt-8 mb-8'>
                          <span className='text-neutral-600 text-lg fw-semibold'>
                            {P[2].price} USD
                          </span>
                          <span className='text-gray-400 text-lg fw-semibold text-decoration-line-through'>{P[2].oldPrice} USD
                          </span>
                        </div>
                        <div className='flex-align gap-6'>
                          <span className='text-lg fw-medium text-warning-600 d-flex'>
                            <i className='ph-fill ph-star' />
                          </span>
                          <span className='text-lg fw-medium text-gray-500'>{P[2].rating}</span>
                          <span className='text-lg fw-medium text-gray-500'>
                            (12K)
                          </span>
                        </div>
                      </div>
                    </div>
                  </li>
                </ul>
                <div className='text-end'>
                  <img
                    src={B[0].img} style={{ '--slot-w': '501px', '--slot-h': '729px' }}
                    alt=''
                    className='pe-xxl-5 pe-lg-4 deals__img'
                  />
                </div>
              </div>
            </div>
            <div className='col-xl-6' >
              <div className='p-56-px'>
                <div className='text-center border border-white rounded-80 rounded-top-right-0 p-56-px'>
                  <div className='p-56-px bg-white rounded-80 rounded-top-right-0'>
                    <div className='max-w-472 mx-auto'>
                      <span className='text-white bg-neutral-600 py-8 px-16 rounded-pill fw-medium text-md mb-32 text-uppercase'>
                        Only For Today
                      </span>
                      <h3 className='mb-32 fw-medium text-uppercase'>
                        Deal of The Day
                      </h3>
                      <p className='text-neutral-600'>
                        {B[0].shortName}: {B[0].discountLabel}, now {B[0].price}.
                      </p>
                    </div>
                    <div className='mt-48'>
                      <div className='countdown' id='countdown24'>
                        <ul className='countdown-list style-four flex-center flex-wrap gap-24'>
                          <li>
                            <span className='days flex-center w-80 h-80 fw-semibold text-white rounded-16 bg-main-two-600 text-28'>
                              {timeLeft.days}
                            </span>
                            <span className='mt-8 text-neutral-600 text-xl text-uppercase fw-medium d-block text-center'>
                              Days
                            </span>
                          </li>
                          <li>
                            <span className='days flex-center w-80 h-80 fw-semibold text-white rounded-16 bg-main-two-600 text-28'>
                              {timeLeft.hours}
                            </span>
                            <span className='mt-8 text-neutral-600 text-xl text-uppercase fw-medium d-block text-center'>
                              Hour
                            </span>
                          </li>
                          <li>
                            <span className='days flex-center w-80 h-80 fw-semibold text-white rounded-16 bg-main-two-600 text-28'>
                              {timeLeft.minutes}
                            </span>
                            <span className='mt-8 text-neutral-600 text-xl text-uppercase fw-medium d-block text-center'>
                              Min
                            </span>
                          </li>
                          <li>
                            <span className='days flex-center w-80 h-80 fw-semibold text-white rounded-16 bg-main-two-600 text-28'>
                              {timeLeft.seconds}
                            </span>
                            <span className='mt-8 text-neutral-600 text-xl text-uppercase fw-medium d-block text-center'>
                              Sec
                            </span>
                          </li>
                        </ul>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default DealsSection;
