import React from 'react'

const BottomFooter = () => {
    return (
        <div className="bottom-footer bg-color-one py-8">
            <div className="container container-lg">
                <div className="bottom-footer__inner flex-between flex-wrap gap-16 py-16">
                    <p className="bottom-footer__text ">
                        Valkey eCommerce © 2026. All Rights Reserved{" "}
                    </p>
                    <div className="flex-align gap-8 flex-wrap">
                        <span className="text-heading text-sm">We accept</span>
                        <img src="/assets/images/catalog/payment-methods.svg" alt="We accept UPI, cards, net banking and cash on delivery" />
                    </div>
                </div>
            </div>
        </div>

    )
}

export default BottomFooter