-- Reference schema for the Valkey e-commerce backend (PostgreSQL 18).
-- The Alembic migrations in backend/migrations implement this file; feature documents quote parts of it.
-- Validated with: docker run --rm -e POSTGRES_PASSWORD=test postgres:18 + psql -v ON_ERROR_STOP=1 -f schema.sql
-- Conventions: docs/design/conventions.md, sections 4, 5 and 10.

CREATE SCHEMA IF NOT EXISTS shop;
CREATE EXTENSION IF NOT EXISTS btree_gist;   -- one live deal per product (feature 24, exclusion constraint)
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
  return_window_days smallint NOT NULL DEFAULT 14 CHECK (return_window_days BETWEEN 0 AND 365),  -- days after delivery to request a return (feature 26)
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
  returnable           boolean NOT NULL DEFAULT true,                 -- feature 26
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
  email_verified_at timestamptz,                              -- set when a verify_email token is redeemed (feature 25)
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
  cancel_reason         text CHECK (cancel_reason IN ('expired', 'user', 'payment_failed', 'staff')),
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

-- ================================================================ M6 Complete shop (features 21 to 29)

-- ---------------------------------------------------------------- staff audit log (feature 21)
CREATE TABLE staff_audit_log (            -- append-only record of staff actions; holds no customer PII
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  actor_uid    text NOT NULL CHECK (actor_uid ~ '^([a-z][a-z0-9.-]{1,31}|user:[0-9a-f-]{36})$'),  -- directory uid; user:<uuid> only with LDAP_ENABLED=false
  actor_role   text NOT NULL CHECK (actor_role IN ('admin', 'merchandiser', 'support')),
  action       text NOT NULL CHECK (action ~ '^[a-z_]+\.[a-z_]+$'),                  -- 'coupon.create', 'order.view_pii'
  target_type  text NOT NULL CHECK (target_type IN ('product', 'translation', 'coupon', 'ad', 'order', 'delivery')),
  target_id    text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 128),             -- API id ('order:<uuid>', 'coupon:VALKEY10', 'product:<uuid>/de')
  request_id   char(32) NOT NULL CHECK (request_id ~ '^[0-9a-f]{32}$'),
  trace_id     char(32) CHECK (trace_id ~ '^[0-9a-f]{32}$'),
  ip_prefix    cidr,                                                                    -- /24 or /48, as in the logs (ADR 0016 section 8)
  changes      jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(changes) = 'object'),   -- {"field": [before, after]}; never addresses, emails or phones
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_audit_log_target_idx  ON staff_audit_log (target_type, target_id, id DESC);
CREATE INDEX staff_audit_log_actor_idx   ON staff_audit_log (actor_uid, id DESC);
CREATE INDEX staff_audit_log_created_idx ON staff_audit_log (created_at);

CREATE FUNCTION staff_audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('shop.audit_purge', true) = 'on'
     AND OLD.created_at < now() - interval '365 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'staff_audit_log is append-only' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER staff_audit_append_only BEFORE UPDATE OR DELETE ON staff_audit_log
  FOR EACH ROW EXECUTE FUNCTION staff_audit_append_only();
CREATE TRIGGER staff_audit_no_truncate BEFORE TRUNCATE ON staff_audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION staff_audit_append_only();

-- ---------------------------------------------------------------- reviews (feature 22)
CREATE TABLE reviews (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  product_id         uuid NOT NULL REFERENCES products (id),
  user_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  rating             smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  title              text NOT NULL DEFAULT '' CHECK (length(title) <= 120),
  body               text NOT NULL DEFAULT '' CHECK (length(body) <= 5000),
  locale             text NOT NULL CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  verified_purchase  boolean NOT NULL DEFAULT false,
  flags              text[] NOT NULL DEFAULT '{}' CHECK (flags <@ ARRAY['link', 'email', 'phone']),
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'rejected')),
  reject_reason      text CHECK (reject_reason IN ('spam', 'offensive', 'off_topic', 'personal_data', 'not_about_product', 'other')),
  moderated_by       text,
  moderated_at       timestamptz,
  published_at       timestamptz,
  helpful_count      integer NOT NULL DEFAULT 0 CHECK (helpful_count >= 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            bigint NOT NULL DEFAULT 1,
  UNIQUE (product_id, user_id),
  CHECK ((status = 'rejected') = (reject_reason IS NOT NULL)),
  CHECK ((status = 'published') = (published_at IS NOT NULL)),
  CHECK ((status = 'pending') = (moderated_at IS NULL))
);
CREATE INDEX reviews_user_idx ON reviews (user_id);
CREATE INDEX reviews_pending_idx ON reviews (id) WHERE status = 'pending';
CREATE INDEX reviews_pub_newest_idx  ON reviews (product_id, id DESC) WHERE status = 'published';
CREATE INDEX reviews_pub_helpful_idx ON reviews (product_id, helpful_count DESC, id DESC) WHERE status = 'published';
CREATE INDEX reviews_pub_rating_idx  ON reviews (product_id, rating, id) WHERE status = 'published';

CREATE TABLE product_rating_stats (
  product_id    uuid PRIMARY KEY REFERENCES products (id),
  review_count  integer NOT NULL DEFAULT 0 CHECK (review_count >= 0),
  rating_sum    integer NOT NULL DEFAULT 0 CHECK (rating_sum >= 0),
  histogram     integer[] NOT NULL DEFAULT '{0,0,0,0,0}' CHECK (array_length(histogram, 1) = 5 AND 0 <= ALL (histogram)),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  version       bigint NOT NULL DEFAULT 1,
  CHECK (rating_sum BETWEEN review_count AND 5 * review_count)
);


-- ---------------------------------------------------------------- email (feature 25, ADR 0017)
CREATE TABLE email_messages (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id              uuid REFERENCES users (id) ON DELETE CASCADE,              -- NULL for a recipient without an account (newsletter, feature 29)
  to_address           text CHECK (position('@' IN to_address) > 1),              -- only when user_id IS NULL; PostgreSQL only, never copied to Valkey
  template             text NOT NULL CHECK (template ~ '^[a-z][a-z0-9_]{2,40}$'), -- 'verify_email', 'order_confirmed', 'newsletter_issue'; registry in code
  category             text NOT NULL CHECK (category IN ('security', 'order', 'marketing')),
  locale               text NOT NULL CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  address_hash         char(64) NOT NULL CHECK (address_hash ~ '^[0-9a-f]{64}$'),   -- sha256(lower(address)) when queued
  params               jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(params) = 'object'),   -- template inputs; no secrets, no tokens
  headers              jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(headers) = 'object'),  -- allow-listed extra headers (section 3, Python)
  token_purpose        text CHECK (token_purpose ~ '^[a-z_]{3,30}$'),             -- worker mints a link token of this purpose at send time
  idempotency_key      text UNIQUE CHECK (length(idempotency_key) BETWEEN 1 AND 200),  -- caller-namespaced: 'order_confirmed:<orderId>'; NULL = no dedupe
  subject_id           uuid,                                                       -- order, return or campaign the email is about
  status               text NOT NULL DEFAULT 'queued'
                       CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'suppressed', 'skipped', 'bounced', 'complained')),
  attempts             smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 20),
  provider             text,
  provider_message_id  text,
  last_error           text CHECK (length(last_error) <= 500),                     -- provider error code, never the address
  sent_at              timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  version              bigint NOT NULL DEFAULT 1,
  CHECK ((user_id IS NULL) = (to_address IS NOT NULL)),
  CHECK ((status IN ('sent', 'bounced', 'complained')) = (sent_at IS NOT NULL))
);
CREATE UNIQUE INDEX email_messages_provider_ref ON email_messages (provider, provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX email_messages_user_idx ON email_messages (user_id, id DESC);
CREATE INDEX email_messages_address_idx ON email_messages (address_hash);
CREATE INDEX email_messages_open_idx ON email_messages (created_at) WHERE status IN ('queued', 'sending');

CREATE TABLE email_suppressions (          -- holds only a hash, so it survives account deletion
  address_hash       char(64) PRIMARY KEY CHECK (address_hash ~ '^[0-9a-f]{64}$'),
  reason             text NOT NULL CHECK (reason IN ('bounce', 'complaint', 'manual')),
  source_message_id  text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            bigint NOT NULL DEFAULT 1
);

-- ---------------------------------------------------------------- returns and refunds (feature 26)
CREATE TABLE returns (
  id                      uuid PRIMARY KEY DEFAULT uuidv7(),
  code                    text NOT NULL UNIQUE CHECK (code ~ '^RET-[A-Z]{2}-[0-9]{8}$'),   -- shown to people: 'RET-DE-04817263'
  order_id                uuid NOT NULL REFERENCES orders (id),
  user_id                 uuid NOT NULL REFERENCES users (id),
  status                  text NOT NULL DEFAULT 'requested'
                          CHECK (status IN ('requested', 'approved', 'rejected', 'cancelled', 'expired', 'received', 'refunded')),
  currency                char(3) NOT NULL REFERENCES currencies (code),                   -- the order's currency
  comment                 text CHECK (length(comment) <= 1000),
  reject_reason           text CHECK (reject_reason IN ('outside_policy', 'not_eligible', 'fraud_suspected', 'other')),
  decided_by              text,                                                            -- staff uid (feature 18)
  received_by             text,
  label_carrier           text,
  label_tracking          text,
  arrive_by               timestamptz,                                                     -- approved returns expire after this
  refund_amount           bigint CHECK (refund_amount >= 0),                               -- set at receive, total paid back
  refund_tax_amount       bigint CHECK (refund_tax_amount >= 0),                           -- tax portion of refund_amount (credit note)
  refund_shipping_amount  bigint CHECK (refund_shipping_amount >= 0),
  idempotency_key         text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  decided_at              timestamptz,
  received_at             timestamptz,
  refunded_at             timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  version                 bigint NOT NULL DEFAULT 1,
  UNIQUE (user_id, idempotency_key),
  UNIQUE (id, order_id),                                                                   -- target of return_items' composite key
  CHECK ((status = 'rejected') = (reject_reason IS NOT NULL)),
  CHECK (status NOT IN ('approved', 'received', 'refunded') OR arrive_by IS NOT NULL),
  CHECK ((status IN ('received', 'refunded')) = (received_at IS NOT NULL)),
  CHECK ((status IN ('received', 'refunded')) = (refund_amount IS NOT NULL)),
  CHECK ((status = 'refunded') = (refunded_at IS NOT NULL)),
  CHECK (refund_tax_amount <= refund_amount AND refund_shipping_amount <= refund_amount)
);
CREATE INDEX returns_order_idx ON returns (order_id);
CREATE INDEX returns_user_idx ON returns (user_id, id DESC);
CREATE INDEX returns_status_idx ON returns (status, id);                                  -- staff queue
CREATE INDEX returns_arrive_by_idx ON returns (arrive_by) WHERE status = 'approved';

CREATE TABLE return_items (
  return_id            uuid NOT NULL,
  order_id             uuid NOT NULL,
  line_no              smallint NOT NULL,
  quantity             integer NOT NULL CHECK (quantity BETWEEN 1 AND 10),
  reason               text NOT NULL CHECK (reason IN ('changed_mind', 'damaged', 'defective', 'wrong_item', 'not_as_described', 'arrived_late')),
  received_quantity    integer CHECK (received_quantity BETWEEN 0 AND quantity),
  resellable_quantity  integer CHECK (resellable_quantity BETWEEN 0 AND received_quantity),
  refund_amount        bigint CHECK (refund_amount >= 0),
  PRIMARY KEY (return_id, line_no),
  FOREIGN KEY (return_id, order_id) REFERENCES returns (id, order_id) ON DELETE CASCADE,
  FOREIGN KEY (order_id, line_no) REFERENCES order_items (order_id, line_no)
);
CREATE INDEX return_items_order_line_idx ON return_items (order_id, line_no);

CREATE TABLE refunds (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  order_id             uuid NOT NULL REFERENCES orders (id),
  payment_id           uuid NOT NULL REFERENCES payments (id),
  return_id            uuid UNIQUE REFERENCES returns (id),          -- one refund per return; a failed one is retried in place
  amount               bigint NOT NULL CHECK (amount > 0),
  currency             char(3) NOT NULL REFERENCES currencies (code),
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
  idempotency_key      text NOT NULL UNIQUE,                         -- 'refund:<id>', sent to the provider
  provider_refund_ref  text,
  attempts             smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 20),
  last_error           text CHECK (length(last_error) <= 500),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  version              bigint NOT NULL DEFAULT 1,
  CHECK ((status = 'succeeded') = (provider_refund_ref IS NOT NULL))
);
CREATE INDEX refunds_payment_idx ON refunds (payment_id);
CREATE INDEX refunds_order_idx ON refunds (order_id);
CREATE INDEX refunds_open_idx ON refunds (created_at) WHERE status = 'pending';

-- ---------------------------------------------------------------- flash sales (feature 24)

CREATE TABLE deals (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  product_id        uuid NOT NULL REFERENCES products (id),
  title             text NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  starts_at         timestamptz NOT NULL,
  ends_at           timestamptz NOT NULL,
  percent_off       smallint CHECK (percent_off BETWEEN 1 AND 90),       -- NULL = only explicit deal_prices
  quantity          integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000),   -- deal units, not stock
  claimed           integer NOT NULL DEFAULT 0 CHECK (claimed >= 0),     -- reserved + sold, minus releases
  per_user_limit    smallint NOT NULL DEFAULT 1 CHECK (per_user_limit BETWEEN 1 AND 10),
  coupons_allowed   boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled')),  -- live/ended follow from the clock
  created_by        text NOT NULL,                                       -- staff uid (feature 18) or 'user:<uuid>' of an admin
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  version           bigint NOT NULL DEFAULT 1,
  CHECK (ends_at > starts_at),
  CHECK (ends_at - starts_at <= interval '14 days'),
  CHECK (claimed <= quantity),
  EXCLUDE USING gist (product_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (status <> 'cancelled')
);
CREATE INDEX deals_ends_idx ON deals (ends_at) WHERE status = 'scheduled';

CREATE TABLE deal_prices (                -- explicit deal price per currency; otherwise percent_off of the viewer price
  deal_id     uuid NOT NULL REFERENCES deals (id) ON DELETE CASCADE,
  currency    char(3) NOT NULL REFERENCES currencies (code),
  amount      bigint NOT NULL CHECK (amount >= 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (deal_id, currency)
);

CREATE TABLE deal_user_claims (           -- per-user cap; the conditional upsert is the authoritative check
  deal_id     uuid NOT NULL REFERENCES deals (id),
  user_id     uuid NOT NULL REFERENCES users (id),
  quantity    integer NOT NULL CHECK (quantity >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (deal_id, user_id)
);
CREATE INDEX deal_user_claims_user_idx ON deal_user_claims (user_id);

ALTER TABLE order_items
  ADD COLUMN deal_id               uuid REFERENCES deals (id),
  ADD COLUMN list_unit_price_amount bigint CHECK (list_unit_price_amount >= 0),   -- price without the deal, same currency
  ADD CONSTRAINT order_items_deal_price CHECK ((deal_id IS NULL) = (list_unit_price_amount IS NULL)
                                               AND (list_unit_price_amount IS NULL OR unit_price_amount <= list_unit_price_amount));
CREATE INDEX order_items_deal_idx ON order_items (deal_id) WHERE deal_id IS NOT NULL;

-- ---------------------------------------------------------------- invoices (feature 27)

CREATE TABLE legal_entities (             -- who issues documents; the platform is the merchant of record
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  country     char(2) NOT NULL REFERENCES countries (code),
  name        text NOT NULL,
  tax_id      text NOT NULL,              -- GSTIN, USt-IdNr., EIN, ...
  address     jsonb NOT NULL CHECK (jsonb_typeof(address) = 'object'),
  currency    char(3) NOT NULL REFERENCES currencies (code),    -- currency the tax authority wants tax reported in
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     bigint NOT NULL DEFAULT 1
);

CREATE TABLE invoice_rules (              -- per destination country: which document a confirmed order gets
  country        char(2) PRIMARY KEY REFERENCES countries (code),
  document_kind  text NOT NULL CHECK (document_kind IN ('invoice', 'receipt')),
  issuer_id      uuid NOT NULL REFERENCES legal_entities (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  version        bigint NOT NULL DEFAULT 1
);
CREATE INDEX invoice_rules_issuer_idx ON invoice_rules (issuer_id);

CREATE TABLE invoice_series (             -- gapless numbering: the row lock is taken in the issuing transaction
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  issuer_id    uuid NOT NULL REFERENCES legal_entities (id),
  kind         text NOT NULL CHECK (kind IN ('invoice', 'receipt', 'credit_note')),
  fiscal_year  smallint NOT NULL CHECK (fiscal_year BETWEEN 2020 AND 2100),
  prefix       text NOT NULL CHECK (prefix ~ '^[A-Z0-9-]{1,16}$'),
  next_number  bigint NOT NULL DEFAULT 1 CHECK (next_number >= 1),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      bigint NOT NULL DEFAULT 1,
  UNIQUE (issuer_id, kind, fiscal_year)
);

CREATE TABLE invoices (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  kind               text NOT NULL CHECK (kind IN ('invoice', 'receipt', 'credit_note')),
  series_id          uuid NOT NULL REFERENCES invoice_series (id),
  number             bigint NOT NULL CHECK (number >= 1),
  display_number     text NOT NULL UNIQUE,                    -- '<prefix>-<fiscal_year>-<number padded to 6>'
  order_id           uuid NOT NULL REFERENCES orders (id),
  credits_invoice_id uuid REFERENCES invoices (id),           -- credit notes only
  source_ref         text NOT NULL CHECK (length(source_ref) BETWEEN 1 AND 128),  -- 'order.confirmed' or the refund ID: idempotency
  reason             text,
  issuer             jsonb NOT NULL CHECK (jsonb_typeof(issuer) = 'object'),      -- snapshot: name, tax_id, address
  buyer              jsonb NOT NULL CHECK (jsonb_typeof(buyer) = 'object'),       -- snapshot: name, address; purged after retention
  currency           char(3) NOT NULL REFERENCES currencies (code),
  subtotal_amount    bigint NOT NULL CHECK (subtotal_amount >= 0),
  discount_amount    bigint NOT NULL CHECK (discount_amount >= 0),
  shipping_amount    bigint NOT NULL CHECK (shipping_amount >= 0),
  tax_amount         bigint NOT NULL CHECK (tax_amount >= 0),
  tax_inclusive      boolean NOT NULL,
  tax_rate_bps       integer NOT NULL CHECK (tax_rate_bps BETWEEN 0 AND 5000),
  tax_name           text NOT NULL,
  total_amount       bigint NOT NULL CHECK (total_amount >= 0),   -- credit notes store positive amounts; the kind gives the sign
  local_currency     char(3) NOT NULL REFERENCES currencies (code),
  local_tax_amount   bigint NOT NULL CHECK (local_tax_amount >= 0),  -- tax in the issuer's currency at fx_rate
  fx_rate            numeric(24,10) NOT NULL CHECK (fx_rate > 0),     -- local units per order-currency unit (1 when equal)
  issued_at          timestamptz NOT NULL,
  pdf_key            text,                                     -- documents/invoices/<YYYY>/<uuid>.pdf, set once by the render job
  pdf_sha256         char(64) CHECK (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  purged_at          timestamptz,                              -- buyer snapshot and PDF removed after ORDER_RETENTION_YEARS
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            bigint NOT NULL DEFAULT 1,
  UNIQUE (series_id, number),
  UNIQUE (order_id, source_ref),
  CHECK ((kind = 'credit_note') = (credits_invoice_id IS NOT NULL)),
  CHECK (discount_amount <= subtotal_amount),
  CHECK (total_amount = subtotal_amount - discount_amount + shipping_amount
                        + CASE WHEN tax_inclusive THEN 0 ELSE tax_amount END),
  CHECK ((pdf_key IS NULL) = (pdf_sha256 IS NULL) OR purged_at IS NOT NULL)
);
CREATE UNIQUE INDEX invoices_one_per_order ON invoices (order_id) WHERE kind <> 'credit_note';
CREATE INDEX invoices_credits_idx ON invoices (credits_invoice_id);
CREATE INDEX invoices_unrendered_idx ON invoices (id) WHERE pdf_key IS NULL AND purged_at IS NULL;

CREATE TABLE invoice_lines (
  invoice_id         uuid NOT NULL REFERENCES invoices (id) ON DELETE RESTRICT,
  line_no            smallint NOT NULL CHECK (line_no > 0),
  kind               text NOT NULL CHECK (kind IN ('product', 'shipping')),
  order_line_no      smallint,                                 -- order_items.line_no for product lines
  sku                text,
  description        text NOT NULL,
  vendor_name        text,
  quantity           integer NOT NULL CHECK (quantity >= 1),
  unit_price_amount  bigint NOT NULL CHECK (unit_price_amount >= 0),
  line_amount        bigint NOT NULL CHECK (line_amount >= 0),     -- quantity * unit price
  discount_amount    bigint NOT NULL CHECK (discount_amount >= 0), -- allocated share of the order discount
  tax_amount         bigint NOT NULL CHECK (tax_amount >= 0),      -- allocated share of the order tax
  PRIMARY KEY (invoice_id, line_no),
  CHECK ((kind = 'product') = (order_line_no IS NOT NULL)),
  CHECK (line_amount = quantity * unit_price_amount),
  CHECK (discount_amount <= line_amount)
);

-- Issued documents are immutable. Allowed updates: the render job sets pdf_key/pdf_sha256 once;
-- pii-purge replaces the buyer snapshot with {"country": ...}, clears the PDF and sets purged_at.
CREATE FUNCTION invoices_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'invoices are immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['pdf_key', 'pdf_sha256', 'buyer', 'purged_at', 'updated_at', 'version'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['pdf_key', 'pdf_sha256', 'buyer', 'purged_at', 'updated_at', 'version'])
     OR (OLD.pdf_key IS NOT NULL AND NEW.purged_at IS NULL AND NEW.pdf_key IS DISTINCT FROM OLD.pdf_key)
     OR (NEW.buyer IS DISTINCT FROM OLD.buyer AND NEW.purged_at IS NULL)
     OR (OLD.purged_at IS NOT NULL AND NEW IS DISTINCT FROM OLD) THEN
    RAISE EXCEPTION 'invoices are immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_immutable BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION invoices_immutable();

CREATE FUNCTION invoice_lines_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'invoice lines are immutable' USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER invoice_lines_immutable BEFORE UPDATE OR DELETE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION invoice_lines_immutable();

-- ---------------------------------------------------------------- sellers (feature 28)

ALTER TABLE vendors
  ADD COLUMN payout_currency      char(3) REFERENCES currencies (code),       -- set from the approved application; payouts are out of scope
  ADD COLUMN low_stock_threshold  integer NOT NULL DEFAULT 5 CHECK (low_stock_threshold BETWEEN 0 AND 10000);

CREATE TABLE seller_applications (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id          uuid NOT NULL REFERENCES users (id),
  business_name    text NOT NULL CHECK (length(business_name) BETWEEN 2 AND 120),
  slug             text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 60),
  email            text NOT NULL CHECK (position('@' IN email) > 1),           -- business contact, copied to vendors.email
  phone            text CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),                -- E.164
  line1            text NOT NULL,
  line2            text NOT NULL DEFAULT '',
  city             text NOT NULL,
  region           text NOT NULL DEFAULT '',
  postal_code      text NOT NULL DEFAULT '',
  country          char(2) NOT NULL REFERENCES countries (code),
  payout_currency  char(3) NOT NULL REFERENCES currencies (code),
  tax_id           text CHECK (length(tax_id) BETWEEN 1 AND 40),
  website          text CHECK (website ~ '^https://' AND length(website) <= 200),
  description      text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  terms_version    text NOT NULL,
  kyc_status       text NOT NULL DEFAULT 'pending' CHECK (kyc_status IN ('pending', 'passed', 'failed')),
  kyc_reference    text,                                                        -- provider reference; 'mock-...' from the stub
  status           text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected', 'withdrawn')),
  reject_reason    text CHECK (length(reject_reason) BETWEEN 1 AND 500),
  reviewed_by      text,                                                        -- staff uid (LDAP) or 'user:<uuid>' of an admin
  reviewed_at      timestamptz,
  vendor_id        uuid REFERENCES vendors (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  version          bigint NOT NULL DEFAULT 1,
  CHECK ((status = 'approved') = (vendor_id IS NOT NULL)),
  CHECK ((status = 'rejected') = (reject_reason IS NOT NULL)),
  CHECK ((status IN ('approved', 'rejected')) = (reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL)),
  CHECK (status <> 'approved' OR kyc_status = 'passed')
);
CREATE INDEX seller_applications_user_idx   ON seller_applications (user_id, id DESC);
CREATE INDEX seller_applications_status_idx ON seller_applications (status, id);
CREATE INDEX seller_applications_vendor_idx ON seller_applications (vendor_id);
CREATE UNIQUE INDEX seller_applications_one_open ON seller_applications (user_id) WHERE status = 'submitted';

-- ---------------------------------------------------------------- newsletter and contact (feature 29)

CREATE TABLE newsletter_subscribers (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  email               text CHECK (position('@' IN email) > 1),                 -- NULL once unsubscribed: only the hash stays, as a suppression entry
  email_hash          char(64) NOT NULL UNIQUE CHECK (email_hash ~ '^[0-9a-f]{64}$'),   -- sha256(lower(email)) hex
  user_id             uuid REFERENCES users (id) ON DELETE SET NULL,
  locale              text NOT NULL DEFAULT 'en' CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  country             char(2) REFERENCES countries (code),
  source              text NOT NULL DEFAULT 'footer' CHECK (source IN ('footer', 'home', 'account')),
  policy_version      text NOT NULL,                                           -- consent policy in force at sign-up
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'unsubscribed')),
  confirm_token_hash  char(64) UNIQUE CHECK (confirm_token_hash ~ '^[0-9a-f]{64}$'),
  confirm_expires_at  timestamptz,
  confirmed_at        timestamptz,
  unsubscribed_at     timestamptz,
  unsubscribe_reason  text CHECK (unsubscribe_reason IN ('link', 'one_click', 'consent_withdrawn', 'account_deleted', 'staff')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             bigint NOT NULL DEFAULT 1,
  CHECK ((status = 'unsubscribed') = (email IS NULL)),
  CHECK ((status = 'unsubscribed') = (unsubscribed_at IS NOT NULL)),
  CHECK ((status = 'unsubscribed') = (unsubscribe_reason IS NOT NULL)),
  CHECK ((confirm_token_hash IS NULL) = (confirm_expires_at IS NULL)),
  CHECK (status <> 'pending' OR confirm_token_hash IS NOT NULL),
  CHECK (status <> 'confirmed' OR (confirmed_at IS NOT NULL AND confirm_token_hash IS NULL))
);
CREATE INDEX newsletter_subscribers_user_idx ON newsletter_subscribers (user_id);
CREATE INDEX newsletter_subscribers_confirmed_idx ON newsletter_subscribers (locale, id) WHERE status = 'confirmed';

CREATE TABLE contact_messages (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id      uuid REFERENCES users (id) ON DELETE SET NULL,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  email        text NOT NULL CHECK (position('@' IN email) > 1),
  email_hash   char(64) NOT NULL CHECK (email_hash ~ '^[0-9a-f]{64}$'),        -- finds a guest's messages for export and deletion
  phone        text CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),
  topic        text NOT NULL DEFAULT 'other' CHECK (topic IN ('order', 'delivery', 'payment', 'seller', 'privacy', 'other')),
  order_id     uuid REFERENCES orders (id),                                     -- only an order of the signed-in sender
  subject      text NOT NULL CHECK (length(subject) BETWEEN 1 AND 150),
  body         text NOT NULL CHECK (length(body) BETWEEN 10 AND 5000),
  locale       text NOT NULL DEFAULT 'en' CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  ip_prefix    text NOT NULL DEFAULT '',                                         -- /24 or /48 from platform/logprivacy.truncate_ip
  status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'open', 'answered', 'closed', 'spam')),
  assigned_to  text,                                                             -- staff uid
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      bigint NOT NULL DEFAULT 1,
  CHECK (order_id IS NULL OR user_id IS NOT NULL)
);
CREATE INDEX contact_messages_status_idx     ON contact_messages (status, id DESC);
CREATE INDEX contact_messages_user_idx       ON contact_messages (user_id);
CREATE INDEX contact_messages_email_hash_idx ON contact_messages (email_hash);
CREATE INDEX contact_messages_order_idx      ON contact_messages (order_id);
CREATE INDEX contact_messages_created_idx    ON contact_messages (created_at);

CREATE TABLE contact_replies (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  message_id  uuid NOT NULL REFERENCES contact_messages (id) ON DELETE CASCADE,
  staff_uid   text NOT NULL,
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX contact_replies_message_idx ON contact_replies (message_id, id);

-- Transactional outbox (ADR 0006). Written in the same transaction as the change it describes.
CREATE TABLE outbox (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  aggregate      text NOT NULL CHECK (aggregate IN
                   ('product', 'category', 'vendor', 'brand', 'user', 'order', 'coupon', 'ad',
                    'delivery', 'inventory', 'review', 'rating', 'deal', 'invoice', 'return')),   -- 'brand': a rename re-projects the brand's products;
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
