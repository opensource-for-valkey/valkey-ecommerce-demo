import React from 'react'
import { Link } from 'react-router-dom';
import Slider from 'react-slick';
import { useCatalogCategories } from '../helper/catalog'

const FeatureOne = () => {
    const C = useCatalogCategories(11);

    function SampleNextArrow(props) {
        const { className, onClick } = props;
        return (
            <button
                type="button" onClick={onClick}
                className={` ${className} slick-next slick-arrow flex-center rounded-circle bg-white text-xl hover-bg-main-600 hover-text-white transition-1`}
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
                className={`${className} slick-prev slick-arrow flex-center rounded-circle bg-white text-xl hover-bg-main-600 hover-text-white transition-1`}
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
        slidesToShow: 10,
        slidesToScroll: 1,
        initialSlide: 0,
        nextArrow: <SampleNextArrow />,
        prevArrow: <SamplePrevArrow />,
        responsive: [
            {
                breakpoint: 1699,
                settings: {
                    slidesToShow: 9,
                },
            },
            {
                breakpoint: 1599,
                settings: {
                    slidesToShow: 8,
                },
            },
            {
                breakpoint: 1399,
                settings: {
                    slidesToShow: 6,
                },
            },
            {
                breakpoint: 992,
                settings: {
                    slidesToShow: 5,
                },
            },
            {
                breakpoint: 768,
                settings: {
                    slidesToShow: 4,
                },
            },
            {
                breakpoint: 575,
                settings: {
                    slidesToShow: 3,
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
        <div className="feature" id="featureSection">
            <div className="container container-lg">
                <div className="position-relative arrow-center">
                    <div className="flex-align">
                        <button
                            type="button"
                            id="feature-item-wrapper-prev"
                            className="slick-prev slick-arrow flex-center rounded-circle bg-white text-xl hover-bg-main-600 hover-text-white transition-1"
                        >
                            <i className="ph ph-caret-left" />
                        </button>
                        <button
                            type="button"
                            id="feature-item-wrapper-next"
                            className="slick-next slick-arrow flex-center rounded-circle bg-white text-xl hover-bg-main-600 hover-text-white transition-1"
                        >
                            <i className="ph ph-caret-right" />
                        </button>
                    </div>
                    <div className="feature-item-wrapper">
                        <Slider {...settings}>
                            <div className="feature-item text-center">
                                <div className="feature-item__thumb rounded-circle">
                                    <Link to={C[0].url} className="w-100 h-100 flex-center">
                                        <img src={C[0].img} alt={C[0].name} />
                                    </Link>
                                </div>
                                <div className="feature-item__content mt-16">
                                    <h6 className="text-lg mb-8">
                                        <Link to={C[0].url} className="text-inherit">{C[0].name}</Link>
                                    </h6>
                                    <span className="text-sm text-gray-400">{C[0].count} Products</span>
                                </div>
                            </div>
                            <div className="feature-item text-center">
                                <div className="feature-item__thumb rounded-circle">
                                    <Link to={C[1].url} className="w-100 h-100 flex-center">
                                        <img src={C[1].img} alt={C[1].name} />
                                    </Link>
                                </div>
                                <div className="feature-item__content mt-16">
                                    <h6 className="text-lg mb-8">
                                        <Link to={C[1].url} className="text-inherit">{C[1].name}</Link>
                                    </h6>
                                    <span className="text-sm text-gray-400">{C[1].count} Products</span>
                                </div>
                            </div>
                            <div className="feature-item text-center">
                                <div className="feature-item__thumb rounded-circle">
                                    <Link to={C[2].url} className="w-100 h-100 flex-center">
                                        <img src={C[2].img} alt={C[2].name} />
                                    </Link>
                                </div>
                                <div className="feature-item__content mt-16">
                                    <h6 className="text-lg mb-8">
                                        <Link to={C[2].url} className="text-inherit">{C[2].name}</Link>
                                    </h6>
                                    <span className="text-sm text-gray-400">{C[2].count} Products</span>
                                </div>
                            </div>
                            <div className="feature-item text-center">
                                <div className="feature-item__thumb rounded-circle">
                                    <Link to={C[3].url} className="w-100 h-100 flex-center">
                                        <img src={C[3].img} alt={C[3].name} />
                                    </Link>
                                </div>
                                <div className="feature-item__content mt-16">
                                    <h6 className="text-lg mb-8">
                                        <Link to={C[3].url} className="text-inherit">{C[3].name}</Link>
                                    </h6>
                                    <span className="text-sm text-gray-400">{C[3].count} Products</span>
                                </div>
                            </div>
                            <div className="feature-item text-center">
                                <div className="feature-item__thumb rounded-circle">
                                    <Link to={C[4].url} className="w-100 h-100 flex-center">
                                        <img src={C[4].img} alt={C[4].name} />
                                    </Link>
                                </div>
                                <div className="feature-item__content mt-16">
                                    <h6 className="text-lg mb-8">
                                        <Link to={C[4].url} className="text-inherit">{C[4].name}</Link>
                                    </h6>
                                    <span className="text-sm text-gray-400">{C[4].count} Products</span>
                                </div>
                            </div>
                            <div className="feature-item text-center">
                                <div className="feature-item__thumb rounded-circle">
                                    <Link to={C[5].url} className="w-100 h-100 flex-center">
                                        <img src={C[5].img} alt={C[5].name} />
                                    </Link>
                                </div>
                                <div className="feature-item__content mt-16">
                                    <h6 className="text-lg mb-8">
                                        <Link to={C[5].url} className="text-inherit">{C[5].name}</Link>
                                    </h6>
                                    <span className="text-sm text-gray-400">{C[5].count} Products</span>
                                </div>
                            </div>
                            <div className="feature-item text-center">
                                <div className="feature-item__thumb rounded-circle">
                                    <Link to={C[6].url} className="w-100 h-100 flex-center">
                                        <img src={C[6].img} alt={C[6].name} />
                                    </Link>
                                </div>
                                <div className="feature-item__content mt-16">
                                    <h6 className="text-lg mb-8">
                                        <Link to={C[6].url} className="text-inherit">{C[6].name}</Link>
                                    </h6>
                                    <span className="text-sm text-gray-400">{C[6].count} Products</span>
                                </div>
                            </div>
                            <div className="feature-item text-center">
                                <div className="feature-item__thumb rounded-circle">
                                    <Link to={C[7].url} className="w-100 h-100 flex-center">
                                        <img src={C[7].img} alt={C[7].name} />
                                    </Link>
                                </div>
                                <div className="feature-item__content mt-16">
                                    <h6 className="text-lg mb-8">
                                        <Link to={C[7].url} className="text-inherit">{C[7].name}</Link>
                                    </h6>
                                    <span className="text-sm text-gray-400">{C[7].count} Products</span>
                                </div>
                            </div>
                            <div className="feature-item text-center">
                                <div className="feature-item__thumb rounded-circle">
                                    <Link to={C[8].url} className="w-100 h-100 flex-center">
                                        <img src={C[8].img} alt={C[8].name} />
                                    </Link>
                                </div>
                                <div className="feature-item__content mt-16">
                                    <h6 className="text-lg mb-8">
                                        <Link to={C[8].url} className="text-inherit">{C[8].name}</Link>
                                    </h6>
                                    <span className="text-sm text-gray-400">{C[8].count} Products</span>
                                </div>
                            </div>
                            <div className="feature-item text-center">
                                <div className="feature-item__thumb rounded-circle">
                                    <Link to={C[9].url} className="w-100 h-100 flex-center">
                                        <img src={C[9].img} alt={C[9].name} />
                                    </Link>
                                </div>
                                <div className="feature-item__content mt-16">
                                    <h6 className="text-lg mb-8">
                                        <Link to={C[9].url} className="text-inherit">{C[9].name}</Link>
                                    </h6>
                                    <span className="text-sm text-gray-400">{C[9].count} Products</span>
                                </div>
                            </div>
                            <div className="feature-item text-center">
                                <div className="feature-item__thumb rounded-circle">
                                    <Link to={C[10].url} className="w-100 h-100 flex-center">
                                        <img src={C[10].img} alt={C[10].name} />
                                    </Link>
                                </div>
                                <div className="feature-item__content mt-16">
                                    <h6 className="text-lg mb-8">
                                        <Link to={C[10].url} className="text-inherit">{C[10].name}</Link>
                                    </h6>
                                    <span className="text-sm text-gray-400">{C[10].count} Products</span>
                                </div>
                            </div>
                        </Slider>
                    </div>
                </div>
            </div>
        </div>

    )
}

export default FeatureOne