import React from 'react'
import { statusAt } from '../helper/orders'

const COLORS = ['bg-gray-100 text-gray-700', 'bg-gray-100 text-gray-700', 'bg-main-50 text-main-600', 'bg-warning-50 text-warning-600', 'bg-success-50 text-success-600'];

const OrderStatusBadge = ({ order, now }) => {
    const s = statusAt(order, now);
    return <span className={`px-12 py-4 rounded-pill text-xs fw-semibold ${COLORS[s.index]}`}>{s.stage.label}</span>
}

export default OrderStatusBadge
