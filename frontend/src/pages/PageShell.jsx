import React from "react";
import ScrollToTop from "react-scroll-to-top";
import ColorInit from "../helper/ColorInit";
import Preloader from "../helper/Preloader";
import HeaderTwo from "../components/HeaderTwo";
import Breadcrumb from "../components/Breadcrumb";
import ShippingOne from "../components/ShippingOne";
import FooterTwo from "../components/FooterTwo";
import BottomFooter from "../components/BottomFooter";

// Common frame for the account, order and tracking pages.
const PageShell = ({ title, children }) => (
  <>
    <ColorInit color={true} />
    <ScrollToTop smooth color="#30176E" />
    <Preloader />
    <HeaderTwo category={true} />
    <Breadcrumb title={title} />
    {children}
    <ShippingOne />
    <FooterTwo />
    <BottomFooter />
  </>
);

export default PageShell;
