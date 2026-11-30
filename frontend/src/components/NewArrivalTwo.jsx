import React from 'react'
import { Link, useSearchParams } from 'react-router-dom';
import Slider from 'react-slick';
import { useCatalogProducts } from '../helper/catalog'
import { useShop } from '../helper/shop'

const NewArrivalTwo = () => {
    const { addToCart } = useShop();
    const [params] = useSearchParams();
    const P = useCatalogProducts('NewArrivalTwo', 7, { relatedTo: params.get('id') });
    function SampleNextArrow(props) {
        const { className, onClick } = props;
        return (
            <button
                type="button" onClick={onClick}
                className={` ${className} slick-next slick-arrow flex-center rounded-circle border border-gray-100 hover-border-main-600 text-xl hover-bg-main-600 hover-text-white transition-1`}
            >
                <i className="ph ph-caret-right" />
            </button>
        );
    }
    function SamplePrevArrow(props) {
        const { className, onClick } = props;

        return (

            <button
                type="button"
                onClick={onClick}
                className={`${className} slick-prev slick-arrow flex-center rounded-circle border border-gray-100 hover-border-main-600 text-xl hover-bg-main-600 hover-text-white transition-1`}
            >
                <i className="ph ph-caret-left" />
            </button>
        );
    }
    const settings = {
        dots: false,
        arrows: true,
        infinite: true,
        speed: 1000,
        slidesToShow: 6,
        slidesToScroll: 1,
        initialSlide: 0,
        nextArrow: <SampleNextArrow />,
        prevArrow: <SamplePrevArrow />,
        responsive: [
            {
                breakpoint: 1599,
                settings: {
                    slidesToShow: 6,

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
                breakpoint: 575,
                settings: {
                    slidesToShow: 2,

                },
            },
            {
                breakpoint: 424,
                settings: {
                    slidesToShow: 1,

                },
            },

        ],
    };
    return (
        <section className="new-arrival pb-80">
            <div className="container container-lg">
                <div className="section-heading">
                    <div className="flex-between flex-wrap gap-8">
                        <h5 className="mb-0">You Might Also Like</h5>
                        <div className="flex-align mr-point gap-16">
                            <Link
                                to="/shop"
                                className="text-sm fw-medium text-gray-700 hover-text-main-600 hover-text-decoration-underline"
                            >
                                All Products
                            </Link>

                        </div>
                    </div>
                </div>
                <div className="new-arrival__slider arrow-style-two">
                    <Slider {...settings}>
                        <div>
                            <div className="product-card h-100 p-8 border border-gray-100 hover-border-main-600 rounded-16 position-relative transition-2">
                                <Link
                                    to={P[0].url}
                                    className="product-card__thumb flex-center"
                                >
                                    <img src={P[0].img} alt={P[0].name} />
                                </Link>
                                <div className="product-card__content p-sm-2">
                                    <h6 className="title text-lg fw-semibold mt-12 mb-8">
                                        <Link to={P[0].url} className="link text-line-2">{P[0].name}</Link>
                                    </h6>
                                    <div className="flex-align gap-4">
                                        <span className="text-main-600 text-md d-flex">
                                            <i className="ph-fill ph-storefront" />
                                        </span>
                                        <span className="text-gray-500 text-xs">
                                            By {P[0].vendor}
                                        </span>
                                    </div>
                                    <div className="product-card__content mt-12">
                                        <div className="product-card__price mb-8">
                                            <span className="text-heading text-md fw-semibold ">
                                                {P[0].price} <span className="text-gray-500 fw-normal">/Qty</span>{" "}
                                            </span>
                                            <span className="text-gray-400 text-md fw-semibold text-decoration-line-through">{P[0].oldPrice}
                                            </span>
                                        </div>
                                        <div className="flex-align gap-6">
                                            <span className="text-xs fw-bold text-gray-600">{P[0].rating}</span>
                                            <span className="text-15 fw-bold text-warning-600 d-flex">
                                                <i className="ph-fill ph-star" />
                                            </span>
                                            <span className="text-xs fw-bold text-gray-600">({P[0].reviews})</span>
                                        </div>
                                        <Link
                                            to="/cart" onClick={() => addToCart(P[0].id)}
                                            className="product-card__cart btn bg-main-50 text-main-600 hover-bg-main-600 hover-text-white py-11 px-24 rounded-pill flex-align gap-8 mt-24 w-100 justify-content-center"
                                        >
                                            Add To Cart <i className="ph ph-shopping-cart" />
                                        </Link>
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div>
                            <div className="product-card h-100 p-8 border border-gray-100 hover-border-main-600 rounded-16 position-relative transition-2">
                                <span className="product-card__badge bg-danger-600 px-8 py-4 text-sm text-white">
                                    Sale 50%{" "}
                                </span>
                                <Link
                                    to={P[1].url}
                                    className="product-card__thumb flex-center"
                                >
                                    <img src={P[1].img} alt={P[1].name} />
                                </Link>
                                <div className="product-card__content p-sm-2">
                                    <h6 className="title text-lg fw-semibold mt-12 mb-8">
                                        <Link to={P[1].url} className="link text-line-2">{P[1].name}</Link>
                                    </h6>
                                    <div className="flex-align gap-4">
                                        <span className="text-main-600 text-md d-flex">
                                            <i className="ph-fill ph-storefront" />
                                        </span>
                                        <span className="text-gray-500 text-xs">
                                            By {P[1].vendor}
                                        </span>
                                    </div>
                                    <div className="product-card__content mt-12">
                                        <div className="product-card__price mb-8">
                                            <span className="text-heading text-md fw-semibold ">
                                                {P[1].price} <span className="text-gray-500 fw-normal">/Qty</span>{" "}
                                            </span>
                                            <span className="text-gray-400 text-md fw-semibold text-decoration-line-through">{P[1].oldPrice}
                                            </span>
                                        </div>
                                        <div className="flex-align gap-6">
                                            <span className="text-xs fw-bold text-gray-600">{P[1].rating}</span>
                                            <span className="text-15 fw-bold text-warning-600 d-flex">
                                                <i className="ph-fill ph-star" />
                                            </span>
                                            <span className="text-xs fw-bold text-gray-600">({P[1].reviews})</span>
                                        </div>
                                        <Link
                                            to="/cart" onClick={() => addToCart(P[1].id)}
                                            className="product-card__cart btn bg-main-50 text-main-600 hover-bg-main-600 hover-text-white py-11 px-24 rounded-pill flex-align gap-8 mt-24 w-100 justify-content-center"
                                        >
                                            Add To Cart <i className="ph ph-shopping-cart" />
                                        </Link>
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div>
                            <div className="product-card h-100 p-8 border border-gray-100 hover-border-main-600 rounded-16 position-relative transition-2">
                                <span className="product-card__badge bg-danger-600 px-8 py-4 text-sm text-white">
                                    Sale 50%{" "}
                                </span>
                                <Link
                                    to={P[2].url}
                                    className="product-card__thumb flex-center"
                                >
                                    <img src={P[2].img} alt={P[2].name} />
                                </Link>
                                <div className="product-card__content p-sm-2">
                                    <h6 className="title text-lg fw-semibold mt-12 mb-8">
                                        <Link to={P[2].url} className="link text-line-2">{P[2].name}</Link>
                                    </h6>
                                    <div className="flex-align gap-4">
                                        <span className="text-main-600 text-md d-flex">
                                            <i className="ph-fill ph-storefront" />
                                        </span>
                                        <span className="text-gray-500 text-xs">
                                            By {P[2].vendor}
                                        </span>
                                    </div>
                                    <div className="product-card__content mt-12">
                                        <div className="product-card__price mb-8">
                                            <span className="text-heading text-md fw-semibold ">
                                                {P[2].price} <span className="text-gray-500 fw-normal">/Qty</span>{" "}
                                            </span>
                                            <span className="text-gray-400 text-md fw-semibold text-decoration-line-through">{P[2].oldPrice}
                                            </span>
                                        </div>
                                        <div className="flex-align gap-6">
                                            <span className="text-xs fw-bold text-gray-600">{P[2].rating}</span>
                                            <span className="text-15 fw-bold text-warning-600 d-flex">
                                                <i className="ph-fill ph-star" />
                                            </span>
                                            <span className="text-xs fw-bold text-gray-600">({P[2].reviews})</span>
                                        </div>
                                        <Link
                                            to="/cart" onClick={() => addToCart(P[2].id)}
                                            className="product-card__cart btn bg-main-50 text-main-600 hover-bg-main-600 hover-text-white py-11 px-24 rounded-pill flex-align gap-8 mt-24 w-100 justify-content-center"
                                        >
                                            Add To Cart <i className="ph ph-shopping-cart" />
                                        </Link>
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div>
                            <div className="product-card h-100 p-8 border border-gray-100 hover-border-main-600 rounded-16 position-relative transition-2">
                                <span className="product-card__badge bg-info-600 px-8 py-4 text-sm text-white">
                                    Best Sale{" "}
                                </span>
                                <Link
                                    to={P[3].url}
                                    className="product-card__thumb flex-center"
                                >
                                    <img src={P[3].img} alt={P[3].name} />
                                </Link>
                                <div className="product-card__content p-sm-2">
                                    <h6 className="title text-lg fw-semibold mt-12 mb-8">
                                        <Link to={P[3].url} className="link text-line-2">{P[3].name}</Link>
                                    </h6>
                                    <div className="flex-align gap-4">
                                        <span className="text-main-600 text-md d-flex">
                                            <i className="ph-fill ph-storefront" />
                                        </span>
                                        <span className="text-gray-500 text-xs">
                                            By {P[3].vendor}
                                        </span>
                                    </div>
                                    <div className="product-card__content mt-12">
                                        <div className="product-card__price mb-8">
                                            <span className="text-heading text-md fw-semibold ">
                                                {P[3].price} <span className="text-gray-500 fw-normal">/Qty</span>{" "}
                                            </span>
                                            <span className="text-gray-400 text-md fw-semibold text-decoration-line-through">{P[3].oldPrice}
                                            </span>
                                        </div>
                                        <div className="flex-align gap-6">
                                            <span className="text-xs fw-bold text-gray-600">{P[3].rating}</span>
                                            <span className="text-15 fw-bold text-warning-600 d-flex">
                                                <i className="ph-fill ph-star" />
                                            </span>
                                            <span className="text-xs fw-bold text-gray-600">({P[3].reviews})</span>
                                        </div>
                                        <Link
                                            to="/cart" onClick={() => addToCart(P[3].id)}
                                            className="product-card__cart btn bg-main-50 text-main-600 hover-bg-main-600 hover-text-white py-11 px-24 rounded-pill flex-align gap-8 mt-24 w-100 justify-content-center"
                                        >
                                            Add To Cart <i className="ph ph-shopping-cart" />
                                        </Link>
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div>
                            <div className="product-card h-100 p-8 border border-gray-100 hover-border-main-600 rounded-16 position-relative transition-2">
                                <Link
                                    to={P[4].url}
                                    className="product-card__thumb flex-center"
                                >
                                    <img src={P[4].img} alt={P[4].name} />
                                </Link>
                                <div className="product-card__content p-sm-2">
                                    <h6 className="title text-lg fw-semibold mt-12 mb-8">
                                        <Link to={P[4].url} className="link text-line-2">{P[4].name}</Link>
                                    </h6>
                                    <div className="flex-align gap-4">
                                        <span className="text-main-600 text-md d-flex">
                                            <i className="ph-fill ph-storefront" />
                                        </span>
                                        <span className="text-gray-500 text-xs">
                                            By {P[4].vendor}
                                        </span>
                                    </div>
                                    <div className="product-card__content mt-12">
                                        <div className="product-card__price mb-8">
                                            <span className="text-heading text-md fw-semibold ">
                                                {P[4].price} <span className="text-gray-500 fw-normal">/Qty</span>{" "}
                                            </span>
                                            <span className="text-gray-400 text-md fw-semibold text-decoration-line-through">{P[4].oldPrice}
                                            </span>
                                        </div>
                                        <div className="flex-align gap-6">
                                            <span className="text-xs fw-bold text-gray-600">{P[4].rating}</span>
                                            <span className="text-15 fw-bold text-warning-600 d-flex">
                                                <i className="ph-fill ph-star" />
                                            </span>
                                            <span className="text-xs fw-bold text-gray-600">({P[4].reviews})</span>
                                        </div>
                                        <Link
                                            to="/cart" onClick={() => addToCart(P[4].id)}
                                            className="product-card__cart btn bg-main-50 text-main-600 hover-bg-main-600 hover-text-white py-11 px-24 rounded-pill flex-align gap-8 mt-24 w-100 justify-content-center"
                                        >
                                            Add To Cart <i className="ph ph-shopping-cart" />
                                        </Link>
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div>
                            <div className="product-card h-100 p-8 border border-gray-100 hover-border-main-600 rounded-16 position-relative transition-2">
                                <span className="product-card__badge bg-danger-600 px-8 py-4 text-sm text-white">
                                    Sale 50%{" "}
                                </span>
                                <Link
                                    to={P[5].url}
                                    className="product-card__thumb flex-center"
                                >
                                    <img src={P[5].img} alt={P[5].name} />
                                </Link>
                                <div className="product-card__content p-sm-2">
                                    <h6 className="title text-lg fw-semibold mt-12 mb-8">
                                        <Link to={P[5].url} className="link text-line-2">{P[5].name}</Link>
                                    </h6>
                                    <div className="flex-align gap-4">
                                        <span className="text-main-600 text-md d-flex">
                                            <i className="ph-fill ph-storefront" />
                                        </span>
                                        <span className="text-gray-500 text-xs">
                                            By {P[5].vendor}
                                        </span>
                                    </div>
                                    <div className="product-card__content mt-12">
                                        <div className="product-card__price mb-8">
                                            <span className="text-heading text-md fw-semibold ">
                                                {P[5].price} <span className="text-gray-500 fw-normal">/Qty</span>{" "}
                                            </span>
                                            <span className="text-gray-400 text-md fw-semibold text-decoration-line-through">{P[5].oldPrice}
                                            </span>
                                        </div>
                                        <div className="flex-align gap-6">
                                            <span className="text-xs fw-bold text-gray-600">{P[5].rating}</span>
                                            <span className="text-15 fw-bold text-warning-600 d-flex">
                                                <i className="ph-fill ph-star" />
                                            </span>
                                            <span className="text-xs fw-bold text-gray-600">({P[5].reviews})</span>
                                        </div>
                                        <Link
                                            to="/cart" onClick={() => addToCart(P[5].id)}
                                            className="product-card__cart btn bg-main-50 text-main-600 hover-bg-main-600 hover-text-white py-11 px-24 rounded-pill flex-align gap-8 mt-24 w-100 justify-content-center"
                                        >
                                            Add To Cart <i className="ph ph-shopping-cart" />
                                        </Link>
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div>
                            <div className="product-card h-100 p-8 border border-gray-100 hover-border-main-600 rounded-16 position-relative transition-2">
                                <span className="product-card__badge bg-info-600 px-8 py-4 text-sm text-white">
                                    Best Sale{" "}
                                </span>
                                <Link
                                    to={P[6].url}
                                    className="product-card__thumb flex-center"
                                >
                                    <img src={P[6].img} alt={P[6].name} />
                                </Link>
                                <div className="product-card__content p-sm-2">
                                    <h6 className="title text-lg fw-semibold mt-12 mb-8">
                                        <Link to={P[6].url} className="link text-line-2">{P[6].name}</Link>
                                    </h6>
                                    <div className="flex-align gap-4">
                                        <span className="text-main-600 text-md d-flex">
                                            <i className="ph-fill ph-storefront" />
                                        </span>
                                        <span className="text-gray-500 text-xs">
                                            By {P[6].vendor}
                                        </span>
                                    </div>
                                    <div className="product-card__content mt-12">
                                        <div className="product-card__price mb-8">
                                            <span className="text-heading text-md fw-semibold ">
                                                {P[6].price} <span className="text-gray-500 fw-normal">/Qty</span>{" "}
                                            </span>
                                            <span className="text-gray-400 text-md fw-semibold text-decoration-line-through">{P[6].oldPrice}
                                            </span>
                                        </div>
                                        <div className="flex-align gap-6">
                                            <span className="text-xs fw-bold text-gray-600">{P[6].rating}</span>
                                            <span className="text-15 fw-bold text-warning-600 d-flex">
                                                <i className="ph-fill ph-star" />
                                            </span>
                                            <span className="text-xs fw-bold text-gray-600">({P[6].reviews})</span>
                                        </div>
                                        <Link
                                            to="/cart" onClick={() => addToCart(P[6].id)}
                                            className="product-card__cart btn bg-main-50 text-main-600 hover-bg-main-600 hover-text-white py-11 px-24 rounded-pill flex-align gap-8 mt-24 w-100 justify-content-center"
                                        >
                                            Add To Cart <i className="ph ph-shopping-cart" />
                                        </Link>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </Slider>
                </div>
            </div>
        </section>

    )
}

export default NewArrivalTwo