import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { signOut } from './auth';

// /signout route. Ending the session here, after the protected page has unmounted, keeps its
// sign-in guard from redirecting to /account?next=... on the way out.
const SignOut = () => {
  const navigate = useNavigate();
  useEffect(() => {
    signOut();
    navigate('/', { replace: true });
  }, [navigate]);
  return null;
};

export default SignOut;
