import React from "react";
import PageShell from "./PageShell";
import OrderTracking from "../components/OrderTracking";

const TrackPage = () => (
  <PageShell title={"Track your order"}>
    <OrderTracking />
  </PageShell>
);

export default TrackPage;
