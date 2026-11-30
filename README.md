# Valkey E-Commerce Demo

An e-commerce platform starter built with React, designed to showcase [Valkey](https://valkey.io/) capabilities across multiple subsystems. Created for the **Build Beyond Limits** hackathon powered by Valkey, hosted by React Hyderabad.

## Overview

This project provides a fully-featured e-commerce frontend that teams can extend with Valkey-powered backend services including authentication, search, caching, real-time recommendations, and more.

## Tech Stack

**Frontend:**
- React 18 (Create React App)
- React Router v6
- Bootstrap 5 + SCSS
- Phosphor Icons, React Slick, AOS animations

**Backend (to be implemented by teams):**
- [Valkey Bundle](https://github.com/valkey-io/valkey-bundle) (all modules included)

## Prerequisites

- [Node.js](https://nodejs.org/) (v16 or higher recommended)
- npm (comes with Node.js)
- [Docker](https://www.docker.com/) (for running Valkey)

## Getting Started

### 1. Clone the repository

```bash
git clone https://github.com/opensource-for-valkey/valkey-ecommerce-demo.git
cd valkey-ecommerce-demo
```

### 2. Start Valkey

Pull and run the Valkey bundle image which includes all modules:

```bash
docker pull valkey/valkey-bundle:9.2-alpine
docker run -d --name valkey -p 127.0.0.1:6379:6379 valkey/valkey-bundle:9.2-alpine
```

### 3. Install frontend dependencies

```bash
cd frontend
npm install
```

### 4. Run the frontend

```bash
npm start
```

The app will be available at [http://localhost:3000](http://localhost:3000).

## Product Catalog

The shop uses 408 real products from the [Amazon Berkeley Objects](https://registry.opendata.aws/amazon-berkeley-objects/) dataset (Amazon.com, CC BY 4.0), in 14 categories and 34 subcategories. Prices, ratings, stock and sellers are synthetic. See [ATTRIBUTION.md](frontend/public/data/catalog/ATTRIBUTION.md).

The generated files are committed, so the site works right after cloning:

| Path | Contents |
|------|----------|
| `frontend/public/data/catalog/products.json` | Products in the contract from [HACKATHON.md](HACKATHON.md) |
| `frontend/public/data/catalog/categories.json` | Two-level category tree |
| `frontend/public/data/catalog/vendors.json` | Six fictional Hyderabad sellers |
| `frontend/public/data/catalog/brands.json` | The 12 most common brands, for the brand sliders |
| `frontend/public/assets/images/catalog/` | Text badges standing in for vendor and brand logos, plus app and payment badges |
| `frontend/public/assets/products/abo/` | Product images (256 px) |
| `frontend/public/assets/products/abo-large/` | 640 px images for banners (84 products; made with `ffmpeg`) |

Load the catalog into Valkey (product JSON documents, category Path Hash, stock counters, listing indexes and the `idx:products` search index):

```bash
scripts/seed-valkey.sh            # uses the "valkey" Docker container from step 2
```

Rebuild it, for example with more products per subcategory (downloads about 90 MB into `.cache/abo` the first time):

```bash
scripts/import-catalog.sh -n 24
```

Both scripts need `gum` and Node.js. The import also uses `ffmpeg` for the banner images; without it, banners fall back to the small images.

## Running Tests

The frontend uses Jest and React Testing Library (included with Create React App).

```bash
cd frontend

# Run tests in watch mode (interactive)
npm test

# Run tests once (CI mode)
CI=true npm test

# Run tests with coverage report
CI=true npm test -- --coverage
```

## Building for Production

```bash
cd frontend
npm run build
```

This creates an optimized production build in the `frontend/build` folder.

## Deploying to AWS

`infra/` is an AWS CDK app that serves the storefront from a private S3 bucket through CloudFront, with AWS WAF and security headers. See [infra/README.md](infra/README.md).

```bash
cd infra
cp .env.example .env   # set ACCOUNT_ID
./deploy.sh
```

## Project Structure

```
valkey-ecommerce-demo/
├── frontend/                  # React application
│   ├── public/
│   │   └── assets/           # Static CSS, JS, images
│   ├── src/
│   │   ├── components/       # Reusable UI components (header, footer, cards, etc.)
│   │   ├── helper/           # Utility components (animations, preloader, scroll)
│   │   ├── pages/            # Page-level components
│   │   │   ├── HomePageOne.jsx
│   │   │   ├── ShopPage.jsx
│   │   │   ├── CartPage.jsx
│   │   │   ├── CheckoutPage.jsx
│   │   │   ├── ProductDetailsPageOne.jsx
│   │   │   ├── AccountPage.jsx
│   │   │   ├── WishlistPage.jsx
│   │   │   ├── VendorPage.jsx
│   │   │   ├── BlogPage.jsx
│   │   │   └── ...
│   │   ├── App.js            # Root component with routing
│   │   └── index.js          # Entry point
│   └── package.json
├── documentation/            # Project documentation site
├── scripts/                  # Catalog import and Valkey seed scripts
├── infra/                    # AWS CDK app: S3 + CloudFront deployment
└── README.md
```

## Hackathon Challenge Areas

Teams will implement backend subsystems using Valkey:

| Subsystem | Description |
|-----------|-------------|
| User Authentication | Login, registration, session management |
| Catalog | Product catalog with DocumentDB |
| Shopping Cart | Cart management with coupon support |
| Trending Products | Track and display trending items |
| Ads | Advertisement placement and targeting |
| Full-Text Search | Product search with Valkey Search |
| Vector Similarity Search | Semantic product search |
| Analytics | Metrics with Prometheus |
| Observability | Logging and tracing with OpenSearch |
| Checkout | Order processing with inventory tracking |
| Delivery | Delivery tracking with geolocation |
| Rate Limiting | API rate limiting |
| Real-time Recommendations | Personalized product suggestions |
| Agentic Search | AI-powered search experience |

## Connecting to Valkey

Use the [valkey-bundle](https://github.com/valkey-io/valkey-bundle) Docker image to access all Valkey modules:

```bash
docker pull valkey/valkey-bundle:9.2-alpine
docker run -d --name valkey -p 127.0.0.1:6379:6379 valkey/valkey-bundle:9.2-alpine
```

Connect from your backend service:
```
Host: localhost
Port: 6379
```

## Useful Commands

| Command | Description |
|---------|-------------|
| `npm start` | Start development server |
| `npm test` | Run tests in watch mode |
| `CI=true npm test` | Run tests once |
| `CI=true npm test -- --coverage` | Run tests with coverage |
| `npm run build` | Create production build |
| `docker exec -it valkey valkey-cli` | Open Valkey CLI |

## License

This project is open source and available for educational and hackathon purposes.
