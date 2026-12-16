import React, { useState } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { DEMO_USER, LOCKOUT_SECONDS, MAX_FAILURES, MIN_PASSWORD, register, signIn, useSession } from '../helper/auth'
import { safeNext } from '../helper/RequireAuth'

const PasswordInput = ({ id, value, onChange, autoComplete, invalid }) => {
    const [show, setShow] = useState(false);
    return (
        <div className="position-relative">
            <input
                type={show ? 'text' : 'password'}
                className={`common-input ${invalid ? 'border-danger' : ''}`}
                id={id}
                placeholder="Enter password"
                autoComplete={autoComplete}
                aria-invalid={invalid}
                value={value}
                onChange={onChange}
            />
            <button
                type="button"
                className={`position-absolute top-50 inset-inline-end-0 me-16 translate-middle-y bg-transparent border-0 ph ${show ? 'ph-eye' : 'ph-eye-slash'}`}
                aria-label={show ? 'Hide password' : 'Show password'}
                onClick={() => setShow((s) => !s)}
            />
        </div>
    );
};

const Account = () => {
    const session = useSession();
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const next = safeNext(params.get('next'));

    const [login, setLogin] = useState({ email: '', password: '', remember: true });
    const [loginError, setLoginError] = useState('');
    const [reg, setReg] = useState({ firstName: '', lastName: '', email: '', password: '' });
    const [regError, setRegError] = useState({ field: '', error: '' });
    const [busy, setBusy] = useState(false);

    if (session) return <Navigate to={next} replace />;

    const onLogin = async (e) => {
        e.preventDefault();
        setBusy(true);
        const r = await signIn(login);
        setBusy(false);
        if (!r.ok) {
            setLoginError(r.attemptsLeft && r.attemptsLeft <= 2 ? `${r.error} ${r.attemptsLeft} attempt${r.attemptsLeft === 1 ? '' : 's'} left before a ${LOCKOUT_SECONDS}-second pause.` : r.error);
            return;
        }
        navigate(next, { replace: true });
    };

    const onRegister = async (e) => {
        e.preventDefault();
        setBusy(true);
        const r = await register(reg);
        setBusy(false);
        if (!r.ok) {
            setRegError({ field: r.field ?? '', error: r.error });
            return;
        }
        navigate(next, { replace: true });
    };

    const useDemo = () => {
        setLogin({ email: DEMO_USER.email, password: DEMO_USER.password, remember: true });
        setLoginError('');
    };

    return (
        <section className="account py-80">
            <div className="container container-lg">
                {params.get('next') && (
                    <div className="bg-main-50 rounded-12 p-16 mb-24 flex-align gap-12" role="status">
                        <i className="ph ph-lock-key text-xl text-main-600" />
                        <span>Log in or create an account to continue.</span>
                    </div>
                )}
                <div className="row gy-4">
                    <div className="col-xl-6 pe-xl-5">
                        <form onSubmit={onLogin} noValidate className="border border-gray-100 hover-border-main-600 transition-1 rounded-16 px-24 py-40 h-100">
                            <h6 className="text-xl mb-32">Log in</h6>
                            <div className="mb-24">
                                <label htmlFor="login-email" className="text-neutral-900 text-lg mb-8 fw-medium">Email address</label>
                                <input
                                    type="email"
                                    className="common-input"
                                    id="login-email"
                                    placeholder="you@example.com"
                                    autoComplete="username"
                                    value={login.email}
                                    onChange={(e) => setLogin({ ...login, email: e.target.value })}
                                />
                            </div>
                            <div className="mb-24">
                                <label htmlFor="login-password" className="text-neutral-900 text-lg mb-8 fw-medium">Password</label>
                                <PasswordInput
                                    id="login-password"
                                    autoComplete="current-password"
                                    invalid={!!loginError}
                                    value={login.password}
                                    onChange={(e) => setLogin({ ...login, password: e.target.value })}
                                />
                            </div>
                            {loginError && <p className="text-danger-600 mb-16" role="alert">{loginError}</p>}
                            <div className="flex-align gap-48 flex-wrap mt-32">
                                <button type="submit" className="btn btn-main py-18 px-40" disabled={busy}>Log in</button>
                                <div className="form-check common-check">
                                    <input
                                        className="form-check-input"
                                        type="checkbox"
                                        id="remember"
                                        checked={login.remember}
                                        onChange={(e) => setLogin({ ...login, remember: e.target.checked })}
                                    />
                                    <label className="form-check-label flex-grow-1" htmlFor="remember">Remember me for 30 days</label>
                                </div>
                            </div>
                            <div className="bg-gray-50 rounded-12 p-16 mt-40">
                                <p className="text-sm mb-8">
                                    Try the demo account: <strong>{DEMO_USER.email}</strong> / <strong>{DEMO_USER.password}</strong>
                                </p>
                                <button type="button" className="btn btn-outline-main btn-sm rounded-pill" onClick={useDemo}>Fill in the demo account</button>
                                <p className="text-xs text-gray-500 mt-12 mb-0">
                                    After {MAX_FAILURES} wrong passwords the form pauses for {LOCKOUT_SECONDS} seconds. With a backend this is a
                                    Valkey counter: <code>INCR login:fail:&lt;email&gt;</code> with <code>EXPIRE … {LOCKOUT_SECONDS}</code>.
                                </p>
                            </div>
                        </form>
                    </div>

                    <div className="col-xl-6">
                        <form onSubmit={onRegister} noValidate className="border border-gray-100 hover-border-main-600 transition-1 rounded-16 px-24 py-40 h-100">
                            <h6 className="text-xl mb-32">Create an account</h6>
                            <div className="row gy-3 mb-24">
                                <div className="col-sm-6">
                                    <label htmlFor="reg-first" className="text-neutral-900 text-lg mb-8 fw-medium">First name <span className="text-danger">*</span></label>
                                    <input
                                        type="text"
                                        className={`common-input ${regError.field === 'firstName' ? 'border-danger' : ''}`}
                                        id="reg-first"
                                        autoComplete="given-name"
                                        value={reg.firstName}
                                        onChange={(e) => setReg({ ...reg, firstName: e.target.value })}
                                    />
                                </div>
                                <div className="col-sm-6">
                                    <label htmlFor="reg-last" className="text-neutral-900 text-lg mb-8 fw-medium">Last name</label>
                                    <input
                                        type="text"
                                        className="common-input"
                                        id="reg-last"
                                        autoComplete="family-name"
                                        value={reg.lastName}
                                        onChange={(e) => setReg({ ...reg, lastName: e.target.value })}
                                    />
                                </div>
                            </div>
                            <div className="mb-24">
                                <label htmlFor="reg-email" className="text-neutral-900 text-lg mb-8 fw-medium">Email address <span className="text-danger">*</span></label>
                                <input
                                    type="email"
                                    className={`common-input ${regError.field === 'email' ? 'border-danger' : ''}`}
                                    id="reg-email"
                                    placeholder="you@example.com"
                                    autoComplete="email"
                                    value={reg.email}
                                    onChange={(e) => setReg({ ...reg, email: e.target.value })}
                                />
                            </div>
                            <div className="mb-24">
                                <label htmlFor="reg-password" className="text-neutral-900 text-lg mb-8 fw-medium">Password <span className="text-danger">*</span></label>
                                <PasswordInput
                                    id="reg-password"
                                    autoComplete="new-password"
                                    invalid={regError.field === 'password'}
                                    value={reg.password}
                                    onChange={(e) => setReg({ ...reg, password: e.target.value })}
                                />
                                <span className="text-xs text-gray-500">At least {MIN_PASSWORD} characters.</span>
                            </div>
                            {regError.error && <p className="text-danger-600 mb-16" role="alert">{regError.error}</p>}
                            <p className="text-gray-500 text-sm">
                                This is a demo shop. Your account is stored in this browser only, and the password is kept as a salted hash.
                                See the <Link to="/contact" className="text-main-600 text-decoration-underline">contact page</Link> for questions.
                            </p>
                            <button type="submit" className="btn btn-main py-18 px-40 mt-16" disabled={busy}>Create account</button>
                        </form>
                    </div>
                </div>
            </div>
        </section>
    )
}

export default Account
