import React from 'react'
import { Link } from 'react-router-dom'
import { useBannerProducts } from '../helper/catalog'

const DiscountOne = () => {
    const B = useBannerProducts('DiscountOne', 2, { deals: true });
    return (
        <section className="discount py-80">
            <div className="container container-lg">
                <div className="row gy-4">
                    <div className="col-xl-6">
                        <div className="discount-item rounded-16 overflow-hidden position-relative z-1 h-100 d-flex flex-column align-items-start justify-content-center">
                            <img
                                src="assets/images/bg/discount-bg1.jpg"
                                alt=""
                                className="position-absolute inset-block-start-0 inset-inline-start-0 w-100 h-100 z-n1"
                            />
                            <div className="w-100 flex-between gap-20">
                                <div className="discount-item__content">
                                    <span className="fw-semibold text-tertiary-600 mb-20">
                                        {B[0].discountLabel}
                                    </span>
                                    <h6 className="mb-20">
                                        {B[0].shortName}
                                    </h6>
                                    <Link
                                        to="/shop"
                                        className="btn btn-outline-black rounded-pill gap-8"
                                        tabIndex={0}
                                    >
                                        Shop Now
                                    </Link>
                                </div>
                                <img
                                    src={B[0].img} style={{ '--slot-w': '328px', '--slot-h': '146px' }}
                                    alt=""
                                    className="d-sm-block d-none"
                                />
                            </div>
                        </div>
                    </div>
                    <div className="col-xl-6">
                        <div className="discount-item rounded-16 overflow-hidden position-relative z-1 h-100 d-flex flex-column align-items-center justify-content-center">
                            <img
                                src="assets/images/bg/discount-bg2.jpg"
                                alt=""
                                className="position-absolute inset-block-start-0 inset-inline-start-0 w-100 h-100 z-n1"
                            />
                            <div className="w-100 flex-between gap-20">
                                <div className="discount-item__content">
                                    <span className="fw-semibold text-tertiary-600 mb-20">
                                        {B[1].discountLabel}
                                    </span>
                                    <h6 className="mb-20">
                                        {B[1].shortName}
                                    </h6>
                                    <Link
                                        to="/shop"
                                        className="btn btn-outline-black rounded-pill gap-8"
                                        tabIndex={0}
                                    >
                                        Shop Now
                                    </Link>
                                </div>
                                <img
                                    src={B[1].img} style={{ '--slot-w': '203px', '--slot-h': '204px' }}
                                    alt=""
                                    className="d-sm-block d-none"
                                />
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </section>

    )
}

export default DiscountOne