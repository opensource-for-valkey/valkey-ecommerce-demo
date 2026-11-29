import React from 'react'
import { Link } from 'react-router-dom';
import Slider from 'react-slick';
import { useCatalogProducts } from '../helper/catalog'

const ShortProductOne = () => {
    const P = useCatalogProducts('ShortProductOne', 32);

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
        speed: 1500,
        slidesToShow: 1,
        slidesToScroll: 1,
        initialSlide: 0,
        autoplay: true,
        nextArrow: <SampleNextArrow />,
        prevArrow: <SamplePrevArrow />,
        responsive: [
            {
                breakpoint: 768,
                settings: {
                    arrows: false,
                },
            },
            {
                breakpoint: 575,
                settings: {
                    arrows: true,
                },
            },

        ],

    };
    return (
        <div className="short-product">
            <div className="container container-lg">
                <div className="row gy-4">
                    <div className="col-xxl-3 col-lg-4 col-sm-6">
                        <div className="p-16 border border-gray-100 hover-border-main-600 rounded-16 position-relative transition-2 ">
                            <div className="p-16 bg-main-50 rounded-16 mb-32">
                                <h6 className="underlined-line position-relative mb-0 pb-16 d-inline-block">
                                    Featured Products
                                </h6>
                            </div>
                            <div className="short-product-list arrow-style-two">
                                <Slider {...settings}>
                                    <div>

                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[0].url} className="link">
                                                    <img
                                                        src={P[0].img}
                                                        alt={P[0].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[0].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[0].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[0].url} className="link text-line-1">{P[0].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[0].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[0].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[1].url} className="link">
                                                    <img
                                                        src={P[1].img}
                                                        alt={P[1].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[1].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[1].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[1].url} className="link text-line-1">{P[1].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[1].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[1].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[2].url} className="link">
                                                    <img
                                                        src={P[2].img}
                                                        alt={P[2].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[2].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[2].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[2].url} className="link text-line-1">{P[2].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[2].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[2].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[3].url} className="link">
                                                    <img
                                                        src={P[3].img}
                                                        alt={P[3].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[3].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[3].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[3].url} className="link text-line-1">{P[3].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[3].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[3].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                    <div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[4].url} className="link">
                                                    <img
                                                        src={P[4].img}
                                                        alt={P[4].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[4].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[4].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[4].url} className="link text-line-1">{P[4].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[4].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[4].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[5].url} className="link">
                                                    <img
                                                        src={P[5].img}
                                                        alt={P[5].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[5].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[5].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[5].url} className="link text-line-1">{P[5].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[5].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[5].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[6].url} className="link">
                                                    <img
                                                        src={P[6].img}
                                                        alt={P[6].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[6].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[6].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[6].url} className="link text-line-1">{P[6].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[6].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[6].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[7].url} className="link">
                                                    <img
                                                        src={P[7].img}
                                                        alt={P[7].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[7].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[7].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[7].url} className="link text-line-1">{P[7].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[7].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[7].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </Slider>
                            </div>
                        </div>
                    </div>
                    <div className="col-xxl-3 col-lg-4 col-sm-6">
                        <div className="p-16 border border-gray-100 hover-border-main-600 rounded-16 position-relative transition-2 ">
                            <div className="p-16 bg-main-50 rounded-16 mb-32">
                                <h6 className="underlined-line position-relative mb-0 pb-16 d-inline-block">
                                    Top Selling Products
                                </h6>
                            </div>
                            <div className="short-product-list arrow-style-two">
                                <Slider {...settings}>
                                    <div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[8].url} className="link">
                                                    <img
                                                        src={P[8].img}
                                                        alt={P[8].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[8].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[8].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[8].url} className="link text-line-1">{P[8].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[8].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[8].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[9].url} className="link">
                                                    <img
                                                        src={P[9].img}
                                                        alt={P[9].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[9].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[9].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[9].url} className="link text-line-1">{P[9].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[9].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[9].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[10].url} className="link">
                                                    <img
                                                        src={P[10].img}
                                                        alt={P[10].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[10].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[10].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[10].url} className="link text-line-1">{P[10].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[10].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[10].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[11].url} className="link">
                                                    <img
                                                        src={P[11].img}
                                                        alt={P[11].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[11].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[11].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[11].url} className="link text-line-1">{P[11].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[11].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[11].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                    <div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[12].url} className="link">
                                                    <img
                                                        src={P[12].img}
                                                        alt={P[12].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[12].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[12].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[12].url} className="link text-line-1">{P[12].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[12].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[12].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[13].url} className="link">
                                                    <img
                                                        src={P[13].img}
                                                        alt={P[13].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[13].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[13].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[13].url} className="link text-line-1">{P[13].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[13].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[13].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[14].url} className="link">
                                                    <img
                                                        src={P[14].img}
                                                        alt={P[14].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[14].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[14].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[14].url} className="link text-line-1">{P[14].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[14].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[14].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[15].url} className="link">
                                                    <img
                                                        src={P[15].img}
                                                        alt={P[15].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[15].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[15].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[15].url} className="link text-line-1">{P[15].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[15].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[15].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </Slider>
                            </div>
                        </div>
                    </div>
                    <div className="col-xxl-3 col-lg-4 col-sm-6">
                        <div className="p-16 border border-gray-100 hover-border-main-600 rounded-16 position-relative transition-2 ">
                            <div className="p-16 bg-main-50 rounded-16 mb-32">
                                <h6 className="underlined-line position-relative mb-0 pb-16 d-inline-block">
                                    On-sale Products
                                </h6>
                            </div>
                            <div className="short-product-list arrow-style-two">
                                <Slider {...settings}>
                                    <div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[16].url} className="link">
                                                    <img
                                                        src={P[16].img}
                                                        alt={P[16].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[16].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[16].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[16].url} className="link text-line-1">{P[16].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[16].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[16].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[17].url} className="link">
                                                    <img
                                                        src={P[17].img}
                                                        alt={P[17].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[17].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[17].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[17].url} className="link text-line-1">{P[17].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[17].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[17].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[18].url} className="link">
                                                    <img
                                                        src={P[18].img}
                                                        alt={P[18].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[18].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[18].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[18].url} className="link text-line-1">{P[18].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[18].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[18].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[19].url} className="link">
                                                    <img
                                                        src={P[19].img}
                                                        alt={P[19].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[19].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[19].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[19].url} className="link text-line-1">{P[19].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[19].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[19].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                    <div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[20].url} className="link">
                                                    <img
                                                        src={P[20].img}
                                                        alt={P[20].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[20].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[20].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[20].url} className="link text-line-1">{P[20].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[20].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[20].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[21].url} className="link">
                                                    <img
                                                        src={P[21].img}
                                                        alt={P[21].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[21].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[21].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[21].url} className="link text-line-1">{P[21].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[21].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[21].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[22].url} className="link">
                                                    <img
                                                        src={P[22].img}
                                                        alt={P[22].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[22].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[22].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[22].url} className="link text-line-1">{P[22].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[22].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[22].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[23].url} className="link">
                                                    <img
                                                        src={P[23].img}
                                                        alt={P[23].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[23].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[23].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[23].url} className="link text-line-1">{P[23].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[23].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[23].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </Slider>
                            </div>
                        </div>
                    </div>
                    <div className="col-xxl-3 col-lg-4 col-sm-6">
                        <div className="p-16 border border-gray-100 hover-border-main-600 rounded-16 position-relative transition-2 ">
                            <div className="p-16 bg-main-50 rounded-16 mb-32">
                                <h6 className="underlined-line position-relative mb-0 pb-16 d-inline-block">
                                    Top Rated Products
                                </h6>
                            </div>
                            <div className="short-product-list arrow-style-two">
                                <Slider {...settings}>
                                    <div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[24].url} className="link">
                                                    <img
                                                        src={P[24].img}
                                                        alt={P[24].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[24].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[24].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[24].url} className="link text-line-1">{P[24].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[24].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[24].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[25].url} className="link">
                                                    <img
                                                        src={P[25].img}
                                                        alt={P[25].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[25].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[25].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[25].url} className="link text-line-1">{P[25].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[25].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[25].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[26].url} className="link">
                                                    <img
                                                        src={P[26].img}
                                                        alt={P[26].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[26].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[26].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[26].url} className="link text-line-1">{P[26].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[26].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[26].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[27].url} className="link">
                                                    <img
                                                        src={P[27].img}
                                                        alt={P[27].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[27].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[27].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[27].url} className="link text-line-1">{P[27].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[27].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[27].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                    <div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[28].url} className="link">
                                                    <img
                                                        src={P[28].img}
                                                        alt={P[28].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[28].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[28].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[28].url} className="link text-line-1">{P[28].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[28].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[28].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[29].url} className="link">
                                                    <img
                                                        src={P[29].img}
                                                        alt={P[29].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[29].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[29].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[29].url} className="link text-line-1">{P[29].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[29].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[29].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16 mb-40">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[30].url} className="link">
                                                    <img
                                                        src={P[30].img}
                                                        alt={P[30].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[30].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[30].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[30].url} className="link text-line-1">{P[30].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[30].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[30].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex-align gap-16">
                                            <div className="w-90 h-90 rounded-12 border border-gray-100 flex-shrink-0">
                                                <Link to={P[31].url} className="link">
                                                    <img
                                                        src={P[31].img}
                                                        alt={P[31].name}
                                                    />
                                                </Link>
                                            </div>
                                            <div className="product-card__content mt-12">
                                                <div className="flex-align gap-6">
                                                    <span className="text-xs fw-bold text-gray-500">{P[31].rating}</span>
                                                    <span className="text-15 fw-bold text-warning-600 d-flex">
                                                        <i className="ph-fill ph-star" />
                                                    </span>
                                                    <span className="text-xs fw-bold text-gray-500">({P[31].reviews})</span>
                                                </div>
                                                <h6 className="title text-lg fw-semibold mt-8 mb-8">
                                                    <Link to={P[31].url} className="link text-line-1">{P[31].name}</Link>
                                                </h6>
                                                <div className="product-card__price flex-align gap-8">
                                                    <span className="text-heading text-md fw-semibold d-block">
                                                        {P[31].price}
                                                    </span>
                                                    <span className="text-gray-400 text-md fw-semibold d-block">{P[31].oldPrice}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </Slider>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>

    )
}

export default ShortProductOne