import React from 'react'
import { Link, NavLink } from 'react-router-dom'
import { useSession } from '../helper/auth'

const TABS = [
    ['/profile', 'Profile', 'ph-user-circle'],
    ['/orders', 'Order history', 'ph-receipt'],
];

const AccountNav = () => {
    const session = useSession();
    return (
        <div className="flex-between flex-wrap gap-12 mb-24">
            <ul className="nav nav-pills gap-8 mb-0">
                {TABS.map(([to, label, icon]) => (
                    <li key={to} className="nav-item">
                        <NavLink to={to} className={({ isActive }) => `nav-link flex-align gap-8 ${isActive ? 'bg-main-600 text-white' : 'bg-gray-50 text-gray-700'}`}>
                            <i className={`ph ${icon}`} /> {label}
                        </NavLink>
                    </li>
                ))}
            </ul>
            {session && (
                <div className="flex-align gap-12">
                    <span className="text-sm text-gray-500">Signed in as {session.email}</span>
                    <Link to="/signout" className="btn btn-outline-main btn-sm rounded-pill flex-align gap-8">
                        <i className="ph ph-sign-out" /> Sign out
                    </Link>
                </div>
            )}
        </div>
    );
}

export default AccountNav
