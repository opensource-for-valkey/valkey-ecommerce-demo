import React from "react";
import { Link } from "react-router-dom";
import Slider from "react-slick";
import { useCatalogCategories } from '../helper/catalog'

const FeatureThree = () => {
    const C = useCatalogCategories(7);
  const NextArrow = ({ onClick }) => (
    <button
      onClick={onClick}
      type='button'
      id='feature-item-wrapper-next'
      className='slick-next slick-arrow flex-center rounded-circle bg-white text-xl hover-bg-main-600 hover-text-white transition-1'
    >
      <i className='ph ph-caret-right' />
    </button>
  );

  const PrevArrow = ({ onClick }) => (
    <button
      onClick={onClick}
      type='button'
      id='feature-item-wrapper-prev'
      className='slick-prev slick-arrow flex-center rounded-circle bg-white text-xl hover-bg-main-600 hover-text-white transition-1'
    >
      <i className='ph ph-caret-left' />
    </button>
  );
  const settings = {
    slidesToShow: 6,
    slidesToScroll: 1,
    autoplay: true,
    autoplaySpeed: 2000,
    speed: 900,
    dots: false,
    pauseOnHover: true,
    arrows: true,
    draggable: true,
    infinite: true,
    nextArrow: <NextArrow />,
    prevArrow: <PrevArrow />,
    responsive: [
      {
        breakpoint: 1599,
        settings: {
          slidesToShow: 5,
        },
      },
      {
        breakpoint: 1399,
        settings: {
          slidesToShow: 4,
        },
      },
      {
        breakpoint: 992,
        settings: {
          slidesToShow: 3,
        },
      },
      {
        breakpoint: 768,
        settings: {
          slidesToShow: 3,
        },
      },
      {
        breakpoint: 575,
        settings: {
          slidesToShow: 2,
        },
      },
      {
        breakpoint: 424,
        settings: {
          slidesToShow: 2,
        },
      },
      {
        breakpoint: 359,
        settings: {
          slidesToShow: 1,
        },
      },
    ],
  };
  return (
    <div
      className='feature feature-three mt-0 py-120 overflow-hidden'
      id='featureSection'
    >
      <div className='container container-lg'>
        <div className='section-heading text-center'>
          <h5 className='mb-0  text-uppercase'>Popular Categories</h5>
        </div>
        <div className='position-relative arrow-center'>
          <div className='feature-three-item-wrapper'>
            <Slider {...settings}>
              <div className='feature-item text-center'>
                <div className='feature-item__thumb bg-yellow-light max-w-260 max-h-260 rounded-circle w-100 h-100'>
                  <Link to={C[0].url} className='w-100 h-100 flex-center'>
                    <img
                      src={C[0].img}
                      alt={C[0].name}
                    />
                  </Link>
                </div>
                <div className='feature-item__content mt-20'>
                  <h6 className='text-lg mb-8'>
                    <Link to={C[0].url} className='text-inherit'>{C[0].name}</Link>
                  </h6>
                  <span className='text-sm text-gray-900'>{C[0].count} Products</span>
                </div>
              </div>
              <div className='feature-item text-center'>
                <div className='feature-item__thumb bg-danger-light max-w-260 max-h-260 rounded-circle w-100 h-100'>
                  <Link to={C[1].url} className='w-100 h-100 flex-center'>
                    <img
                      src={C[1].img}
                      alt={C[1].name}
                    />
                  </Link>
                </div>
                <div className='feature-item__content mt-20'>
                  <h6 className='text-lg mb-8'>
                    <Link to={C[1].url} className='text-inherit'>{C[1].name}</Link>
                  </h6>
                  <span className='text-sm text-gray-900'>{C[1].count} Products</span>
                </div>
              </div>
              <div className='feature-item text-center'>
                <div className='feature-item__thumb bg-purple-light max-w-260 max-h-260 rounded-circle w-100 h-100'>
                  <Link to={C[2].url} className='w-100 h-100 flex-center'>
                    <img
                      src={C[2].img}
                      alt={C[2].name}
                    />
                  </Link>
                </div>
                <div className='feature-item__content mt-20'>
                  <h6 className='text-lg mb-8'>
                    <Link to={C[2].url} className='text-inherit'>{C[2].name}</Link>
                  </h6>
                  <span className='text-sm text-gray-900'>{C[2].count} Products</span>
                </div>
              </div>
              <div className='feature-item text-center'>
                <div className='feature-item__thumb bg-danger-light max-w-260 max-h-260 rounded-circle w-100 h-100'>
                  <Link to={C[3].url} className='w-100 h-100 flex-center'>
                    <img
                      src={C[3].img}
                      alt={C[3].name}
                    />
                  </Link>
                </div>
                <div className='feature-item__content mt-20'>
                  <h6 className='text-lg mb-8'>
                    <Link to={C[3].url} className='text-inherit'>{C[3].name}</Link>
                  </h6>
                  <span className='text-sm text-gray-900'>{C[3].count} Products</span>
                </div>
              </div>
              <div className='feature-item text-center'>
                <div className='feature-item__thumb bg-warning-light max-w-260 max-h-260 rounded-circle w-100 h-100'>
                  <Link to={C[4].url} className='w-100 h-100 flex-center'>
                    <img
                      src={C[4].img}
                      alt={C[4].name}
                    />
                  </Link>
                </div>
                <div className='feature-item__content mt-20'>
                  <h6 className='text-lg mb-8'>
                    <Link to={C[4].url} className='text-inherit'>{C[4].name}</Link>
                  </h6>
                  <span className='text-sm text-gray-900'>{C[4].count} Products</span>
                </div>
              </div>
              <div className='feature-item text-center'>
                <div className='feature-item__thumb bg-success-light max-w-260 max-h-260 rounded-circle w-100 h-100'>
                  <Link to={C[5].url} className='w-100 h-100 flex-center'>
                    <img
                      src={C[5].img}
                      alt={C[5].name}
                    />
                  </Link>
                </div>
                <div className='feature-item__content mt-20'>
                  <h6 className='text-lg mb-8'>
                    <Link to={C[5].url} className='text-inherit'>{C[5].name}</Link>
                  </h6>
                  <span className='text-sm text-gray-900'>{C[5].count} Products</span>
                </div>
              </div>
              <div className='feature-item text-center'>
                <div className='feature-item__thumb max-w-260 max-h-260 rounded-circle w-100 h-100'>
                  <Link to={C[6].url} className='w-100 h-100 flex-center'>
                    <img
                      src={C[6].img}
                      alt={C[6].name}
                    />
                  </Link>
                </div>
                <div className='feature-item__content mt-20'>
                  <h6 className='text-lg mb-8'>
                    <Link to={C[6].url} className='text-inherit'>{C[6].name}</Link>
                  </h6>
                  <span className='text-sm text-gray-900'>{C[6].count} Products</span>
                </div>
              </div>
            </Slider>
          </div>
        </div>
      </div>
    </div>
  );
};

export default FeatureThree;
