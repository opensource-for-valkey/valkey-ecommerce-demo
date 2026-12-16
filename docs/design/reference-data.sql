-- Demo reference data for the global commerce model (ADR 0016). Apply after schema.sql.
--
-- LAUNCH CONFIGURATION (ADR 0016): currencies EUR, USD, MXN, INR, JPY; countries IN, DE, FR, JP, MX; locales en (primary) and es.
-- ILLUSTRATIVE VALUES. Tax rates, shipping fees and the enabled countries are demo settings, not tax advice:
-- an operator must verify every rate for the countries they sell to. FX rates are the ECB reference rates
-- of 2026-12-02 (https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml); the pivot currency is EUR.
-- The `fx-sync` CronJob replaces them in production.
SET search_path = shop;

INSERT INTO currencies (code, exponent, name, enabled) VALUES
  ('EUR', 2, 'Euro',                  true),
  ('USD', 2, 'US dollar',             true),
  ('MXN', 2, 'Mexican peso',          true),
  ('INR', 2, 'Indian rupee',          true),
  ('JPY', 0, 'Japanese yen',          true),
  ('GBP', 2, 'Pound sterling',        false),
  ('CAD', 2, 'Canadian dollar',       false),
  ('AUD', 2, 'Australian dollar',     false),
  ('SGD', 2, 'Singapore dollar',      false),
  ('CHF', 2, 'Swiss franc',           false),
  ('KRW', 0, 'South Korean won',      false),
  ('AED', 2, 'UAE dirham',            false),
  ('KWD', 3, 'Kuwaiti dinar',         false);

INSERT INTO fx_rates (currency, per_pivot, as_of, source) VALUES
  ('EUR', 1,          '2026-12-02T00:00:00Z', 'ecb'),
  ('USD', 1.0856,     '2026-12-02T00:00:00Z', 'ecb'),
  ('GBP', 0.83385,    '2026-12-02T00:00:00Z', 'ecb'),
  ('INR', 100.9490,   '2026-12-02T00:00:00Z', 'ecb'),
  ('JPY', 175.17,     '2026-12-02T00:00:00Z', 'ecb'),
  ('CAD', 1.5477,     '2026-12-02T00:00:00Z', 'ecb'),
  ('AUD', 1.6386,     '2026-12-02T00:00:00Z', 'ecb'),
  ('SGD', 1.4055,     '2026-12-02T00:00:00Z', 'ecb'),
  ('CHF', 0.9223,     '2026-12-02T00:00:00Z', 'ecb'),
  ('KRW', 1441.01,    '2026-12-02T00:00:00Z', 'ecb'),
  ('MXN', 21.2887,    '2026-12-02T00:00:00Z', 'ecb');
-- AED and KWD are not in the ECB feed: they have no row, so they stay disabled until another provider fills them.

INSERT INTO countries (code, name, default_currency, default_locale, enabled, postal_code_regex) VALUES
  ('IN', 'India',          'INR', 'en-IN', true,  '^[1-9][0-9]{5}$'),
  ('MX', 'Mexico',         'MXN', 'es-MX', true,  '^[0-9]{5}$'),
  ('GB', 'United Kingdom', 'GBP', 'en-GB', false, '^[A-Za-z]{1,2}[0-9][A-Za-z0-9]? ?[0-9][A-Za-z]{2}$'),   -- disabled: GBP is not a launch currency
  ('DE', 'Germany',        'EUR', 'de',    true,  '^[0-9]{5}$'),
  ('FR', 'France',         'EUR', 'fr',    true,  '^[0-9]{5}$'),
  ('JP', 'Japan',          'JPY', 'ja',    true,  '^[0-9]{3}-?[0-9]{4}$'),
  ('US', 'United States',  'USD', 'en-US', false, '^[0-9]{5}(-[0-9]{4})?$'),   -- disabled: US sales tax is state and local, needs a tax provider
  ('CA', 'Canada',         'CAD', 'en-CA', false, '^[A-Za-z][0-9][A-Za-z] ?[0-9][A-Za-z][0-9]$'),
  ('AU', 'Australia',      'AUD', 'en-AU', false, '^[0-9]{4}$'),
  ('SG', 'Singapore',      'SGD', 'en-SG', false, '^[0-9]{6}$'),
  ('AE', 'United Arab Emirates', 'AED', 'ar', false, NULL);

INSERT INTO tax_rates (country, region, name, rate_bps, inclusive) VALUES
  ('IN', '', 'GST',               1800, true),
  ('DE', '', 'VAT',               1900, true),
  ('FR', '', 'VAT',               2000, true),
  ('JP', '', 'Consumption tax',   1000, true),
  ('MX', '', 'IVA',               1600, true);      -- the 8% northern-border rate is a region row an operator adds if needed

INSERT INTO shipping_rates (country, currency, fee_amount, free_from_amount) VALUES
  ('IN', 'INR', 4900,  99900),    -- 49 and 999 rupees: the storefront's current rule
  ('DE', 'EUR', 490,   5000),
  ('FR', 'EUR', 490,   5000),
  ('JP', 'JPY', 500,   5000),
  ('MX', 'MXN', 9900,  99900);   -- MX$99 fee, free from MX$999 (demo values)

-- Return windows (feature 26); the default is 14 days (EU withdrawal right)
UPDATE countries SET return_window_days = 30 WHERE code IN ('MX', 'GB', 'US', 'CA', 'AU');
UPDATE countries SET return_window_days = 7 WHERE code = 'IN';
