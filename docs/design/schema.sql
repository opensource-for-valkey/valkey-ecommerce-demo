-- Reference schema for the Valkey e-commerce backend (PostgreSQL 18).
-- The Alembic migrations in backend/migrations implement this file; feature documents quote parts of it.
-- Validated with: docker run --rm -e POSTGRES_PASSWORD=test postgres:18 + psql -v ON_ERROR_STOP=1 -f schema.sql
-- Conventions: docs/design/conventions.md, sections 4, 5 and 10.

CREATE SCHEMA IF NOT EXISTS shop;
SET search_path = shop;

-- Bumps updated_at and version on every UPDATE. Projections compare version (ADR 0006).
CREATE FUNCTION touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- global reference data (ADR 0016)
-- Which currencies, countries, tax rules and shipping fees exist is data, not code.

CREATE TABLE currencies (
  code        char(3) PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  exponent    smallint NOT NULL CHECK (exponent BETWEEN 0 AND 4),   -- ISO 4217 minor units: JPY 0, USD 2, KWD 3
  name        text NOT NULL,
  enabled     boolean NOT NULL DEFAULT false,                       -- shown to shoppers, usable in carts
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     bigint NOT NULL DEFAULT 1
);

CREATE TABLE countries (
  code               char(2) PRIMARY KEY CHECK (code ~ '^[A-Z]{2}$'),      -- ISO 3166-1 alpha-2
  name               text NOT NULL,
  default_currency   char(3) NOT NULL REFERENCES currencies (code),
  default_locale     text NOT NULL DEFAULT 'en',
  enabled            boolean NOT NULL DEFAULT false,                       -- we sell to and ship to this country
  postal_code_regex  text,                                                 -- NULL = no postal codes or free text
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            bigint NOT NULL DEFAULT 1
);

CREATE TABLE fx_rates (                   -- latest rate per currency; the pivot is EUR (per_pivot = 1)
  currency    char(3) PRIMARY KEY REFERENCES currencies (code),
  per_pivot   numeric(24,10) NOT NULL CHECK (per_pivot > 0),               -- units of this currency per 1 EUR
  as_of       timestamptz NOT NULL,
  source      text NOT NULL,                                               -- 'ecb', 'manual', 'seed'
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tax_rates (                  -- destination-based; one row per country or country + region
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  country     char(2) NOT NULL REFERENCES countries (code),
  region      text NOT NULL DEFAULT '',                                    -- '' = whole country, else ISO 3166-2 subdivision code
  name        text NOT NULL,                                               -- 'GST', 'VAT', 'Sales tax'
  rate_bps    integer NOT NULL CHECK (rate_bps BETWEEN 0 AND 5000),        -- basis points: 1800 = 18%
  inclusive   boolean NOT NULL,                                            -- true: prices already include the tax
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     bigint NOT NULL DEFAULT 1,
  UNIQUE (country, region)
);

CREATE TABLE shipping_rates (             -- flat fee per destination country, in that country's currency
  country           char(2) PRIMARY KEY REFERENCES countries (code),
  currency          char(3) NOT NULL REFERENCES currencies (code),
  fee_amount        bigint NOT NULL CHECK (fee_amount >= 0),               -- minor units
  free_from_amount  bigint CHECK (free_from_amount > 0),                   -- NULL = never free
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  version           bigint NOT NULL DEFAULT 1
);

-- ---------------------------------------------------------------- catalog

CREATE TABLE vendors (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  name         text NOT NULL,
  slug         text NOT NULL UNIQUE,
  email        text NOT NULL,
  phone        text CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),             -- E.164
  logo_key     text,                       -- object key in the assets bucket
  rating       numeric(2,1) CHECK (rating BETWEEN 0 AND 5),
  verified     boolean NOT NULL DEFAULT false,
  line1        text, line2 text, city text, region text, postal_code text,
  country      char(2) NOT NULL REFERENCES countries (code),
  lat          double precision CHECK (lat BETWEEN -90 AND 90),
  lng          double precision CHECK (lng BETWEEN -180 AND 180),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  joined_at    timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      bigint NOT NULL DEFAULT 1
);

CREATE TABLE brands (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  name         text NOT NULL UNIQUE,
  slug         text NOT NULL UNIQUE,
  logo_key     text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      bigint NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX brands_name_lower_key ON brands (lower(name));  -- 'Solimo' and 'SOLIMO' are one brand

CREATE TABLE categories (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  parent_id    uuid REFERENCES categories (id),
  name         text NOT NULL,
  slug         text NOT NULL,
  path         text NOT NULL UNIQUE CHECK (path ~ '^(/[a-z0-9-]+)+$'),  -- '/electronics/smartphones'
  icon         text,
  sort_order   integer NOT NULL DEFAULT 0,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      bigint NOT NULL DEFAULT 1,
  UNIQUE (parent_id, slug),
  CHECK (parent_id IS DISTINCT FROM id)
);
CREATE INDEX categories_parent_idx ON categories (parent_id);

CREATE TABLE category_translations (
  category_id  uuid NOT NULL REFERENCES categories (id) ON DELETE CASCADE,
  locale       text NOT NULL CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  name         text NOT NULL,
  machine_translated boolean NOT NULL DEFAULT false,
  PRIMARY KEY (category_id, locale)
);

CREATE TABLE products (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  sku                  text NOT NULL UNIQUE,
  name                 text NOT NULL,
  slug                 text NOT NULL UNIQUE,
  description          text NOT NULL DEFAULT '',
  short_description    text NOT NULL DEFAULT '',
  features             jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(features) = 'array'),
  category_id          uuid NOT NULL REFERENCES categories (id),
  vendor_id            uuid NOT NULL REFERENCES vendors (id),
  brand_id             uuid NOT NULL REFERENCES brands (id),
  default_locale       text NOT NULL DEFAULT 'en',                       -- language of name/description
  price_amount         bigint NOT NULL CHECK (price_amount >= 0),       -- minor units of `currency` (the base price)
  compare_at_amount    bigint CHECK (compare_at_amount >= 0),
  currency             char(3) NOT NULL REFERENCES currencies (code),   -- base currency of the price
  attributes           jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(attributes) = 'object'),
  tags                 text[] NOT NULL DEFAULT '{}',
  popularity           real NOT NULL DEFAULT 0 CHECK (popularity BETWEEN 0 AND 1),
  rating_average       numeric(3,2) NOT NULL DEFAULT 0 CHECK (rating_average BETWEEN 0 AND 5),
  rating_count         integer NOT NULL DEFAULT 0 CHECK (rating_count >= 0),
  embedding            bytea,                                            -- float16 little-endian, 384 x 2 bytes
  embedding_model      text,
  status               text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  source               jsonb,                                            -- dataset attribution (ABO)
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  version              bigint NOT NULL DEFAULT 1,
  CHECK (embedding IS NULL OR octet_length(embedding) = 768),
  CHECK ((embedding IS NULL) = (embedding_model IS NULL))
);
CREATE INDEX products_category_idx ON products (category_id);
CREATE INDEX products_vendor_idx   ON products (vendor_id);
CREATE INDEX products_brand_idx    ON products (brand_id);

CREATE TABLE product_prices (             -- optional explicit price in another currency; otherwise converted from the base price
  product_id         uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  currency           char(3) NOT NULL REFERENCES currencies (code),
  amount             bigint NOT NULL CHECK (amount >= 0),
  compare_at_amount  bigint CHECK (compare_at_amount >= 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, currency)
);

CREATE TABLE product_translations (
  product_id         uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  locale             text NOT NULL CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),   -- BCP 47: 'de', 'pt-BR', 'zh-Hans'
  name               text NOT NULL,
  short_description  text NOT NULL DEFAULT '',
  description        text NOT NULL DEFAULT '',
  features           jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(features) = 'array'),
  machine_translated boolean NOT NULL DEFAULT false,                          -- true until a person reviews it
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, locale)
);

CREATE TABLE product_images (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  product_id   uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  object_key   text NOT NULL,
  alt          text NOT NULL DEFAULT '',
  is_primary   boolean NOT NULL DEFAULT false,
  position     integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX product_images_product_idx ON product_images (product_id);
CREATE UNIQUE INDEX product_images_one_primary ON product_images (product_id) WHERE is_primary;

-- ---------------------------------------------------------------- users

CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  email          text NOT NULL CHECK (position('@' IN email) > 1),
  password_hash  text NOT NULL CHECK (password_hash LIKE '$2b$%'),
  first_name     text NOT NULL,
  last_name      text NOT NULL DEFAULT '',                    -- not every culture has a family name
  phone          text CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),   -- E.164
  avatar_key     text,
  role           text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'vendor', 'admin')),
  vendor_id      uuid REFERENCES vendors (id),
  country        char(2) REFERENCES countries (code),         -- home country (tax, defaults), set by the user
  currency       char(3) REFERENCES currencies (code),        -- preferred display currency
  locale         text NOT NULL DEFAULT 'en' CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  timezone       text,                                        -- IANA name, for display only
  preferences    jsonb NOT NULL DEFAULT '{"notifications": true}',
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deleted')),
  deleted_at     timestamptz,
  last_login_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  version        bigint NOT NULL DEFAULT 1,
  CHECK ((role = 'vendor') = (vendor_id IS NOT NULL)),
  CHECK ((status = 'deleted') = (deleted_at IS NOT NULL))
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));
CREATE INDEX users_vendor_idx ON users (vendor_id);

CREATE TABLE addresses (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  label           text NOT NULL,
  recipient_name  text NOT NULL,
  phone           text CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),         -- E.164, for the courier
  line1           text NOT NULL,
  line2           text NOT NULL DEFAULT '',
  city            text NOT NULL,
  region          text NOT NULL DEFAULT '',                           -- state, province, prefecture; '' where none
  postal_code     text NOT NULL DEFAULT '',                           -- validated against countries.postal_code_regex
  country         char(2) NOT NULL REFERENCES countries (code),
  lat             double precision CHECK (lat BETWEEN -90 AND 90),    -- needed for last-mile delivery zones only
  lng             double precision CHECK (lng BETWEEN -180 AND 180),
  is_default      boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         bigint NOT NULL DEFAULT 1,
  CHECK ((lat IS NULL) = (lng IS NULL))
);
CREATE INDEX addresses_user_idx ON addresses (user_id);
CREATE UNIQUE INDEX addresses_one_default ON addresses (user_id) WHERE is_default;

CREATE TABLE consent_events (             -- append-only proof of consent; survives account deletion (no PII beyond a pseudonymous subject)
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  subject         text NOT NULL,                                          -- 'user:<uuid>' or 'guest:<id>'
  purpose         text NOT NULL CHECK (purpose IN ('analytics', 'personalization', 'marketing')),
  granted         boolean NOT NULL,
  policy_version  text NOT NULL,
  country         char(2),                                                -- viewer country at the time
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consent_events_subject_idx ON consent_events (subject, purpose, id DESC);

CREATE TABLE user_preferences (           -- long-term preferences learned by the agent (Challenge 14)
  user_id      uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  prefs        jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(prefs) = 'object'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      bigint NOT NULL DEFAULT 1
);

-- ---------------------------------------------------------------- inventory

CREATE TABLE warehouses (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  code         text NOT NULL UNIQUE,            -- 'HYD-WH-01'
  name         text NOT NULL,
  country      char(2) NOT NULL REFERENCES countries (code),
  lat          double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng          double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      bigint NOT NULL DEFAULT 1
);

CREATE TABLE inventory (
  product_id    uuid PRIMARY KEY REFERENCES products (id),
  warehouse_id  uuid NOT NULL REFERENCES warehouses (id),
  on_hand       integer NOT NULL CHECK (on_hand >= 0),
  reserved      integer NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  version       bigint NOT NULL DEFAULT 1,
  CHECK (reserved <= on_hand)
);
CREATE INDEX inventory_warehouse_idx ON inventory (warehouse_id);

-- ---------------------------------------------------------------- coupons

CREATE TABLE coupons (
  id                       uuid PRIMARY KEY DEFAULT uuidv7(),
  code                     text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{3,32}$'),
  type                     text NOT NULL CHECK (type IN ('percentage', 'fixed')),
  value                    integer NOT NULL CHECK (value > 0),               -- percent, or minor units of `currency` for 'fixed'
  currency                 char(3) NOT NULL REFERENCES currencies (code),    -- currency of value, min order and max discount; carts in another currency can't use it
  min_order_amount         bigint NOT NULL DEFAULT 0 CHECK (min_order_amount >= 0),
  max_discount_amount      bigint CHECK (max_discount_amount > 0),
  valid_from               timestamptz NOT NULL,
  valid_until              timestamptz NOT NULL,
  usage_limit              integer CHECK (usage_limit > 0),           -- NULL = unlimited
  used_count               integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  applicable_category_ids  uuid[] NOT NULL DEFAULT '{}',               -- empty = every category
  active                   boolean NOT NULL DEFAULT true,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  version                  bigint NOT NULL DEFAULT 1,
  CHECK (valid_until > valid_from),
  CHECK (type <> 'percentage' OR value <= 100),
  CHECK (usage_limit IS NULL OR used_count <= usage_limit)
);

-- ---------------------------------------------------------------- orders

CREATE TABLE orders (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id               uuid NOT NULL REFERENCES users (id),
  status                text NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'confirmed', 'cancelled', 'shipped', 'delivered')),
  subtotal_amount       bigint NOT NULL CHECK (subtotal_amount >= 0),
  discount_amount       bigint NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  shipping_amount       bigint NOT NULL DEFAULT 0 CHECK (shipping_amount >= 0),
  tax_amount            bigint NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),     -- the tax portion of the total (inclusive) or the tax added on top (exclusive)
  tax_inclusive         boolean NOT NULL,
  tax_rate_bps          integer NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 5000),
  total_amount          bigint NOT NULL CHECK (total_amount >= 0),
  currency              char(3) NOT NULL REFERENCES currencies (code),
  shipping_country      char(2) NOT NULL REFERENCES countries (code),
  locale                text NOT NULL DEFAULT 'en',
  reporting_currency    char(3) REFERENCES currencies (code),                  -- set at confirm, for analytics across currencies
  reporting_total_amount bigint CHECK (reporting_total_amount >= 0),
  fx_as_of              timestamptz,
  coupon_id             uuid REFERENCES coupons (id),
  shipping_address      jsonb NOT NULL CHECK (jsonb_typeof(shipping_address) = 'object'),  -- snapshot
  idempotency_key       text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  request_hash          char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),  -- sha256 of the checkout request; same key + other body = 422
  expires_at            timestamptz NOT NULL,           -- reservation deadline while pending
  cancel_reason         text CHECK (cancel_reason IN ('expired', 'user', 'payment_failed')),
  confirmed_at          timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  version               bigint NOT NULL DEFAULT 1,
  UNIQUE (user_id, idempotency_key),
  CHECK (discount_amount <= subtotal_amount),
  CHECK (total_amount = subtotal_amount - discount_amount + shipping_amount
                        + CASE WHEN tax_inclusive THEN 0 ELSE tax_amount END),
  CHECK ((reporting_total_amount IS NULL) = (reporting_currency IS NULL)),
  CHECK (status NOT IN ('confirmed', 'shipped', 'delivered') OR reporting_total_amount IS NOT NULL),
  CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL))
);
CREATE INDEX orders_user_created_idx ON orders (user_id, id DESC);
CREATE INDEX orders_pending_expiry_idx ON orders (expires_at) WHERE status = 'pending';
CREATE INDEX orders_coupon_idx ON orders (coupon_id);
CREATE INDEX orders_country_idx ON orders (shipping_country);

CREATE TABLE order_items (
  order_id           uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  line_no            smallint NOT NULL CHECK (line_no > 0),
  product_id         uuid NOT NULL REFERENCES products (id),
  vendor_id          uuid NOT NULL REFERENCES vendors (id),
  sku                text NOT NULL,
  name               text NOT NULL,
  quantity           integer NOT NULL CHECK (quantity BETWEEN 1 AND 10),
  unit_price_amount  bigint NOT NULL CHECK (unit_price_amount >= 0),     -- minor units of the order's currency, after conversion
  PRIMARY KEY (order_id, line_no),
  UNIQUE (order_id, product_id)
);
CREATE INDEX order_items_product_idx ON order_items (product_id);
CREATE INDEX order_items_vendor_idx  ON order_items (vendor_id);

CREATE TABLE inventory_reservations (     -- what a pending order holds; deleted on confirm or cancel
  order_id     uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  product_id   uuid NOT NULL REFERENCES inventory (product_id),
  quantity     integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);
CREATE INDEX inventory_reservations_product_idx ON inventory_reservations (product_id);

CREATE TABLE coupon_redemptions (
  coupon_id    uuid NOT NULL REFERENCES coupons (id),
  user_id      uuid NOT NULL REFERENCES users (id),
  order_id     uuid NOT NULL UNIQUE REFERENCES orders (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (coupon_id, user_id)          -- a user redeems a coupon once
);
CREATE INDEX coupon_redemptions_user_idx ON coupon_redemptions (user_id);

CREATE TABLE payments (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  order_id       uuid NOT NULL REFERENCES orders (id),
  provider       text NOT NULL,                       -- 'mock' in v1
  provider_ref   text NOT NULL,                       -- provider transaction ID
  method         text NOT NULL CHECK (method ~ '^[a-z0-9_]{2,40}$'),   -- provider-defined: 'card', 'upi', 'ideal', 'sepa_debit', 'apple_pay', 'cod'
  status         text NOT NULL CHECK (status IN ('pending', 'requires_action', 'captured', 'failed', 'refunded')),   -- requires_action: 3-D Secure / SCA
  amount         bigint NOT NULL CHECK (amount >= 0),
  currency       char(3) NOT NULL REFERENCES currencies (code),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  version        bigint NOT NULL DEFAULT 1,
  UNIQUE (provider, provider_ref)
);
CREATE INDEX payments_order_idx ON payments (order_id);
CREATE UNIQUE INDEX payments_one_capture ON payments (order_id) WHERE status = 'captured';

-- ---------------------------------------------------------------- ads

CREATE TABLE ads (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  vendor_id             uuid NOT NULL REFERENCES vendors (id),
  title                 text NOT NULL,
  image_key             text NOT NULL,
  target_url            text NOT NULL CHECK (target_url ~ '^/([^/\\]|$)'),  -- same-site paths only; rejects //host and /\host
  target_category_ids   uuid[] NOT NULL DEFAULT '{}',
  target_keywords       text[] NOT NULL DEFAULT '{}',
  currency              char(3) NOT NULL REFERENCES currencies (code),    -- the advertiser's billing currency
  bid_amount            bigint NOT NULL CHECK (bid_amount > 0),           -- minor units of `currency`
  daily_budget_amount   bigint NOT NULL CHECK (daily_budget_amount > 0),
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'archived')),
  starts_at             timestamptz,
  ends_at               timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  version               bigint NOT NULL DEFAULT 1,
  CHECK (bid_amount <= daily_budget_amount),
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX ads_vendor_idx ON ads (vendor_id);

CREATE TABLE ad_daily_stats (             -- nightly roll-up of the Valkey counters
  ad_id          uuid NOT NULL REFERENCES ads (id),
  day            date NOT NULL,
  impressions    bigint NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  clicks         bigint NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  spend_amount   bigint NOT NULL DEFAULT 0 CHECK (spend_amount >= 0),   -- minor units of the ad's currency
  PRIMARY KEY (ad_id, day)
);

-- ---------------------------------------------------------------- delivery

CREATE TABLE delivery_agents (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  code         text NOT NULL UNIQUE,                 -- 'agent_raj_001'
  name         text NOT NULL,
  phone        text CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),
  user_id      uuid UNIQUE REFERENCES users (id),    -- login used by the agent app
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      bigint NOT NULL DEFAULT 1
);

CREATE TABLE delivery_zones (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  geohash_prefix  text NOT NULL UNIQUE CHECK (geohash_prefix ~ '^[0-9b-hjkmnp-z]{1,7}$'),  -- Valkey GEOHASH differs from standard tools past 7 characters
  country         char(2) NOT NULL REFERENCES countries (code),
  zone_code       text NOT NULL,
  sla_minutes     integer NOT NULL CHECK (sla_minutes > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         bigint NOT NULL DEFAULT 1
);

CREATE TABLE deliveries (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  tracking_code  text NOT NULL UNIQUE,                -- 'DEL-HYD-98765'
  order_id       uuid NOT NULL UNIQUE REFERENCES orders (id),
  warehouse_id   uuid NOT NULL REFERENCES warehouses (id),
  agent_id       uuid REFERENCES delivery_agents (id),
  status         text NOT NULL DEFAULT 'created'
                 CHECK (status IN ('created', 'assigned', 'picked_up', 'in_transit', 'delivered', 'failed')),
  drop_lat       double precision NOT NULL CHECK (drop_lat BETWEEN -90 AND 90),
  drop_lng       double precision NOT NULL CHECK (drop_lng BETWEEN -180 AND 180),
  estimated_at   timestamptz,
  delivered_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  version        bigint NOT NULL DEFAULT 1,
  CHECK ((status = 'delivered') = (delivered_at IS NOT NULL))
);
CREATE INDEX deliveries_agent_idx ON deliveries (agent_id);
CREATE INDEX deliveries_warehouse_idx ON deliveries (warehouse_id);

CREATE TABLE delivery_events (            -- status changes
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  delivery_id   uuid NOT NULL REFERENCES deliveries (id) ON DELETE CASCADE,
  status        text NOT NULL,
  lat           double precision,
  lng           double precision,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX delivery_events_delivery_idx ON delivery_events (delivery_id, created_at);

CREATE TABLE delivery_locations (         -- pings archived from the Valkey stream when a delivery ends
  delivery_id   uuid NOT NULL REFERENCES deliveries (id) ON DELETE CASCADE,
  recorded_at   timestamptz NOT NULL,
  lat           double precision NOT NULL,
  lng           double precision NOT NULL,
  PRIMARY KEY (delivery_id, recorded_at)
);

-- ---------------------------------------------------------------- platform

CREATE TABLE rate_limit_rules (
  path_prefix     text PRIMARY KEY CHECK (path_prefix LIKE '/api%'),  -- synced to ratelimit:rules by a CronJob (text key, so no outbox)
  anonymous       integer NOT NULL CHECK (anonymous >= 0),
  authenticated   integer NOT NULL CHECK (authenticated >= 0),
  window_seconds  integer NOT NULL CHECK (window_seconds BETWEEN 1 AND 86400),
  algorithm       text NOT NULL DEFAULT 'fixed' CHECK (algorithm IN ('fixed', 'sliding', 'token_bucket')),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         bigint NOT NULL DEFAULT 1
);

CREATE TABLE notifications (              -- durable notifications (order and delivery status)
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind         text NOT NULL,
  payload      jsonb NOT NULL,
  read_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, id DESC);

CREATE TABLE agent_feedback (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  conversation_id  text NOT NULL,
  user_id          uuid REFERENCES users (id) ON DELETE SET NULL,
  turn_index       integer NOT NULL CHECK (turn_index >= 0),
  rating           smallint NOT NULL CHECK (rating IN (-1, 1)),
  comment          text CHECK (length(comment) <= 2000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, turn_index)
);

-- Transactional outbox (ADR 0006). Written in the same transaction as the change it describes.
CREATE TABLE outbox (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  aggregate      text NOT NULL CHECK (aggregate IN
                   ('product', 'category', 'vendor', 'brand', 'user', 'order', 'coupon', 'ad',
                    'delivery', 'inventory')),   -- 'brand': a rename re-projects the brand's products;
                                                 -- events:interaction is written by the API, not the outbox
  aggregate_id   uuid NOT NULL,
  event_type     text NOT NULL,                       -- 'product.updated', 'order.confirmed', ...
  version        bigint NOT NULL,                     -- row version after the change
  payload        jsonb NOT NULL DEFAULT '{}',
  traceparent    text CHECK (traceparent ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$'),  -- W3C trace context of the writing request
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz
);
CREATE INDEX outbox_unpublished_idx ON outbox (id) WHERE published_at IS NULL;

CREATE FUNCTION outbox_notify() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('outbox', NEW.aggregate);
  RETURN NULL;
END $$;
CREATE TRIGGER outbox_notify AFTER INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION outbox_notify();

-- touch_row() on every table that has a version column
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT c.table_name FROM information_schema.columns c
           WHERE c.table_schema = 'shop' AND c.column_name = 'version' AND c.table_name <> 'outbox'
  LOOP
    EXECUTE format('CREATE TRIGGER touch_row BEFORE UPDATE ON shop.%I FOR EACH ROW EXECUTE FUNCTION shop.touch_row()', t);
  END LOOP;
END $$;
