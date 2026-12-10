import { formatPrice } from '../helper/catalog';
import React from "react";
import { Link } from "react-router-dom";
import { useBannerProducts } from '../helper/catalog'

const PromotionalThree = () => {
    const B = useBannerProducts('PromotionalThree', 2, { categories: ['shoes', 'jewelry', 'bags-travel'], deals: true });
  return (
    <section className='promo-three pt-120   overflow-hidden'>
      <div className='container container-lg'>
        <div className='row gy-4'>
          <div className='col-sm-6'>
            <div
              className='promo-three-item bg-img rounded-16 overflow-hidden'
              style={{
                backgroundImage: `linear-gradient(to right, rgb(48 23 110 / 92%), rgb(48 23 110 / 35%)), url(${B[0].img})`, backgroundSize: 'cover, contain', backgroundPosition: 'center, right center', backgroundRepeat: 'no-repeat', backgroundColor: '#30176E',
              }}
            >
              <div className='text-start'>
                <span className='text-white mb-24'>
                  Free shipping on orders over {formatPrice(999)}
                </span>
                <h2 className='text-white fw-medium mb-0 max-w-375'>
                  {B[0].category}{" "}
                  <span className='fw-normal text-white font-heading-four '>
                    New
                  </span>{" "}
                  Collection
                </h2>
                <Link
                  to='/shop'
                  className='btn btn-outline-white d-inline-flex align-items-center rounded-pill gap-8 mt-48'
                  tabIndex={0}
                >
                  Explore Now
                </Link>
              </div>
            </div>
          </div>
          <div className='col-sm-6'>
            <div
              className='promo-three-item bg-img rounded-16 overflow-hidden'
              data-background-image={B[1].img}
              style={{
                backgroundImage: `linear-gradient(to right, rgb(48 23 110 / 92%), rgb(48 23 110 / 35%)), url(${B[1].img})`, backgroundSize: 'cover, contain', backgroundPosition: 'center, right center', backgroundRepeat: 'no-repeat', backgroundColor: '#30176E',
              }}
            >
              <div className='text-start'>
                <span className='text-white mb-24'>Men Fashion Discover</span>
                <h2 className='text-white fw-medium mb-0 max-w-375'>
                  {B[1].category}{" "}
                  <span className='fw-normal text-white font-heading-four '>
                    Sale
                  </span>{" "}
                  {B[1].discountLabel}
                </h2>
                <Link
                  to='/shop'
                  className='btn btn-outline-white d-inline-flex align-items-center rounded-pill gap-8 mt-48'
                  tabIndex={0}
                >
                  Explore Now
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default PromotionalThree;
