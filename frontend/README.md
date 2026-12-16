# Frontend

React 18 storefront built with Vite.

```bash
npm install
npm start        # dev server on http://localhost:3000
npm test         # Vitest, run once
npm run build    # production build in build/
npm audit        # should report 0 vulnerabilities
```

Mock features that need no backend (state lives in the browser's localStorage): cart, checkout, order history (`/orders`), delivery tracking with a moving car (`/track`), profile (`/profile`), display currency, and the trending leaderboard on the home page.
