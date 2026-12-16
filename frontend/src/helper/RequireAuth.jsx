import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useSession } from './auth';

// Sends guests to the sign-in page and brings them back afterwards.
const RequireAuth = ({ children }) => {
  const session = useSession();
  const location = useLocation();
  if (session) return children;
  const next = `${location.pathname}${location.search}`;
  return <Navigate to={`/account?next=${encodeURIComponent(next)}`} replace />;
};

export default RequireAuth;

// Only same-site paths are allowed as a return target, so ?next= can't send people elsewhere.
export function safeNext(raw, fallback = '/profile') {
  return typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\') ? raw : fallback;
}
