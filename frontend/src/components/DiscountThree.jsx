import React from "react";
import { Link } from "react-router-dom";
import { useBannerProducts } from '../helper/catalog'

const DiscountThree = () => {
    const B = useBannerProducts('DiscountThree', 3, { categories: ['shoes', 'jewelry', 'bags-travel'], deals: true });
  return (
    <section className='discount-three overflow-hidden'>
      <div className='container container-lg'>
        <div className='row gy-4'>
          <div className='col-xl-4 col-sm-6'>
            <div
              className='discount-three-item bg-img rounded-16 overflow-hidden'
              style={{
                backgroundImage:
                  `linear-gradient(to right, rgb(255 253 250 / 96%), rgb(255 253 250 / 40%)), url(${B[0].img})`, backgroundSize: 'cover, contain', backgroundPosition: 'center, right center', backgroundRepeat: 'no-repeat', backgroundColor: '#FFFDFA',
              }}
            >
              <div className='text-start'>
                <span className='fw-medium text-neutral-600 mb-4 text-uppercase'>
                  {B[0].discountLabel}
                </span>
                <h6 className='fw-semibold mb-0 max-w-375'>
                  {B[0].shortName}
                </h6>
                <Link
                  to='/shop'
                  className='btn btn-black rounded-pill gap-8 mt-32 flex-align d-inline-flex'
                  tabIndex={0}
                >
                  Shop Now
                  <span className='text-xl d-flex'>
                    <i className='ph ph-shopping-cart-simple' />
                  </span>
                </Link>
              </div>
            </div>
          </div>
          <div className='col-xl-4 col-sm-6'>
            <div
              className='discount-three-item bg-img rounded-16 overflow-hidden'
              style={{
                backgroundImage:
                  `linear-gradient(to right, rgb(255 253 250 / 96%), rgb(255 253 250 / 40%)), url(${B[1].img})`, backgroundSize: 'cover, contain', backgroundPosition: 'center, right center', backgroundRepeat: 'no-repeat', backgroundColor: '#FFFDFA',
              }}
            >
              <div className='text-start'>
                <span className='fw-medium text-neutral-600 mb-4 text-uppercase'>
                  {B[1].discountLabel}
                </span>
                <h6 className='fw-semibold mb-0 max-w-375'>
                  {B[1].shortName}
                </h6>
                <Link
                  to='/shop'
                  className='btn btn-black rounded-pill gap-8 mt-32 flex-align d-inline-flex'
                  tabIndex={0}
                >
                  Shop Now
                  <span className='text-xl d-flex'>
                    <i className='ph ph-shopping-cart-simple' />
                  </span>
                </Link>
              </div>
            </div>
          </div>
          <div className='col-xl-4 col-sm-6'>
            <div
              className='discount-three-item bg-img rounded-16 overflow-hidden'
              style={{
                backgroundImage:
                  `linear-gradient(to right, rgb(255 253 250 / 96%), rgb(255 253 250 / 40%)), url(${B[2].img})`, backgroundSize: 'cover, contain', backgroundPosition: 'center, right center', backgroundRepeat: 'no-repeat', backgroundColor: '#FFFDFA',
              }}
            >
              <div className='text-start'>
                <span className='fw-medium text-neutral-600 mb-4 text-uppercase'>
                  {B[2].discountLabel}
                </span>
                <h6 className='fw-semibold mb-0 max-w-375'>{B[2].shortName}</h6>
                <Link
                  to='/shop'
                  className='btn btn-black rounded-pill gap-8 mt-32 flex-align d-inline-flex'
                  tabIndex={0}
                >
                  Shop Now
                  <span className='text-xl d-flex'>
                    <i className='ph ph-shopping-cart-simple' />
                  </span>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default DiscountThree;
