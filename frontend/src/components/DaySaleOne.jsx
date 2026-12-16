import React from 'react'
import { Link } from 'react-router-dom'
import { useBannerProducts } from '../helper/catalog'

const DaySaleOne = () => {
    const B = useBannerProducts('DaySaleOne', 2, { deals: true, sameCategory: true });
    return (
        <section className="day-sale">
            <div className="container container-lg">
                <div className="day-sale-box rounded-16 overflow-hidden flex-between position-relative mb-24 z-1">
                    <img
                        src="assets/images/bg/day-sale-bg.png"
                        alt=""
                        className="position-absolute inset-block-start-0 inset-inline-start-0 z-n1 w-100 h-100 cover-img"
                    />
                    <div className="d-xl-block d-none">
                        <img src={B[0].img} style={{ '--slot-w': '431px', '--slot-h': '372px' }} alt="" />
                    </div>
                    <div className="day-sale-box__content d-block w-100 text-start py-32 ps-lg-0 ps-24">
                        <h3 className="text-white fw-medium mb-24">CYBER MONDAY SALE</h3>
                        <h6 className="text-white fw-medium mb-8">{B[0].discount ? `UP TO ${B[0].discount}% OFF` : "NEW ARRIVALS"}</h6>
                        <h6 className="text-white fw-medium mb-0">
                            <span className="text-uppercase">{B[0].category}</span>
                        </h6>
                        <Link
                            to="/shop"
                            className="btn btn-outline-white flex-align d-inline-flex rounded-pill gap-8 mt-28"
                            tabIndex={0}
                        >
                            Shop Now <i className="ph ph-plus text-xl d-flex" />
                        </Link>
                    </div>
                    <div className="d-md-block d-none pe-xxl-5 pe-md-4">
                        <img src={B[1].img} style={{ '--slot-w': '607px', '--slot-h': '303px' }} alt="" />
                    </div>
                </div>
            </div>
        </section>

    )
}

export default DaySaleOne