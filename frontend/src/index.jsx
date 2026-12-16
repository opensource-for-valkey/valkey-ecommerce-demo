import React from "react";
import ReactDOM from "react-dom/client";
import "bootstrap/dist/js/bootstrap.bundle.min";
import select2 from 'select2/dist/js/select2.min.js';
import App from "./App";

import { ShopProvider } from "./helper/shop";
import reportWebVitals from "./reportWebVitals";
import "animate.css/animate.css";
import "slick-carousel/slick/slick.css";
import "slick-carousel/slick/slick-theme.css";
import "select2/dist/css/select2.min.css";
import "./index.scss";

// select2 is a UMD module; without AMD support in the bundler its factory must be called to attach to jQuery.
select2();

const root = ReactDOM.createRoot(document.getElementById("root"));
root.render(
  <ShopProvider>
    <App />
  </ShopProvider>
);

reportWebVitals();
