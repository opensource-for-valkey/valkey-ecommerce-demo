import { useSession } from '../helper/auth'

// Header text for the account link: the first name once signed in.
const AccountLabel = ({ guest }) => {
    const session = useSession();
    return session ? `Hi, ${session.firstName}` : guest;
}

export default AccountLabel
