import React from "react";
import PageShell from "./PageShell";
import OrderHistory from "../components/OrderHistory";

const OrdersPage = () => (
  <PageShell title={"Order history"}>
    <OrderHistory />
  </PageShell>
);

export default OrdersPage;
