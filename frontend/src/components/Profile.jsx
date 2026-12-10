import React, { useState } from 'react'
import { formatPrice } from '../helper/catalog'
import { resetAccount, updateProfile, useAccount } from '../helper/orders'
import AccountNav from './AccountNav'

const FIELDS = [
    ['firstName', 'First name', 'col-sm-6'],
    ['lastName', 'Last name', 'col-sm-6'],
    ['email', 'Email address', 'col-sm-6'],
    ['phone', 'Phone', 'col-sm-6'],
    ['country', 'Country', 'col-12'],
    ['line1', 'Street address', 'col-12'],
    ['line2', 'Apartment, suite, unit', 'col-12'],
    ['city', 'City', 'col-sm-4'],
    ['region', 'State or region', 'col-sm-4'],
    ['postal', 'Postal code', 'col-sm-4'],
];

const Profile = () => {
    const { profile, orders } = useAccount();
    const [form, setForm] = useState({ ...profile });
    const [saved, setSaved] = useState(false);
    const [error, setError] = useState('');

    const save = (e) => {
        e.preventDefault();
        if (!form.firstName.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) {
            setError('Enter your first name and a valid email address.');
            setSaved(false);
            return;
        }
        setError('');
        updateProfile(form);
        setSaved(true);
    };
    const reset = () => {
        if (!window.confirm('Delete this account\'s saved address and order history from this browser?')) return;
        resetAccount();
        setSaved(false);
    };
    // Reset leaves the form showing old values; sync it.
    React.useEffect(() => setForm({ ...profile }), [profile]);

    const spent = orders.reduce((sum, o) => sum + o.total, 0);

    return (
        <section className="py-80">
            <div className="container container-lg">
                <AccountNav />
                <div className="row gy-4">
                    <div className="col-lg-8">
                        <form onSubmit={save} noValidate className="border border-gray-100 rounded-16 p-24">
                            <div className="flex-align gap-16 mb-24">
                                <span className="w-64 h-64 flex-center rounded-circle bg-main-600 text-white text-xl fw-semibold">
                                    {((profile.firstName || '?')[0]).toUpperCase()}{((profile.lastName || ' ')[0]).toUpperCase()}
                                </span>
                                <div>
                                    <h6 className="mb-4">{profile.firstName} {profile.lastName}</h6>
                                    <span className="text-sm text-gray-500">{profile.email}</span>
                                </div>
                            </div>
                            <div className="row gy-3">
                                {FIELDS.map(([key, label, col]) => (
                                    <div key={key} className={col}>
                                        <label htmlFor={`p-${key}`} className="text-sm text-gray-600 mb-4">{label}</label>
                                        <input
                                            id={`p-${key}`}
                                            readOnly={key === 'email'}
                                            title={key === 'email' ? 'Your sign-in email cannot be changed in the demo' : undefined}
                                            type={key === 'email' ? 'email' : 'text'}
                                            className="common-input border-gray-100"
                                            value={form[key] ?? ''}
                                            onChange={(e) => { setForm({ ...form, [key]: e.target.value }); setSaved(false); }}
                                        />
                                    </div>
                                ))}
                            </div>
                            {error && <p className="text-danger-600 mt-16 mb-0" role="alert">{error}</p>}
                            {saved && <p className="text-success-600 mt-16 mb-0" role="status">Profile saved.</p>}
                            <button type="submit" className="btn btn-main rounded-pill mt-24">Save changes</button>
                        </form>
                    </div>
                    <div className="col-lg-4">
                        <div className="border border-gray-100 rounded-16 p-24 mb-24">
                            <h6 className="text-md mb-16">Your activity</h6>
                            <div className="flex-between mb-8"><span className="text-gray-500">Orders</span><strong>{orders.length}</strong></div>
                            <div className="flex-between"><span className="text-gray-500">Total spent</span><strong>{formatPrice(spent)}</strong></div>
                        </div>
                        <div className="border border-gray-100 rounded-16 p-24">
                            <h6 className="text-md mb-8">Demo data</h6>
                            <p className="text-sm text-gray-500">The profile and orders are kept in this browser only. Nothing is sent to a server.</p>
                            <button type="button" className="btn btn-outline-danger btn-sm rounded-pill" onClick={reset}>Reset demo data</button>
                        </div>
                    </div>
                </div>
            </div>
        </section>
    )
}

export default Profile
