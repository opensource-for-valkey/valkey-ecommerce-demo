# 21. Staff console

> Not a HACKATHON.md challenge: the screens and admin endpoints that let staff run the shop. Depends on: 18-ldap (staff sign-in, `staff_session:<tokenHash>`), 19-storefront-api (API client and adapter pattern), 02-catalog (product writes, images), 03-cart-coupons (coupon model and projection), 05-ads (ad writes and stats), 08-analytics (dashboard API, `idx:orders`), 09-observability (logs, traces, errors, health), 10-checkout (orders, cancel), 11-delivery (deliveries, agents, assignment), 17-global-commerce (translation approval, money).

## 1. Goal and scope

Staff sign in with their directory account (feature 18) at `/staff` and run the shop from the browser instead of `psql` and `curl`:

- **Admins** see everything and can do everything below, including the audit log.
- **Merchandisers** run the catalog, coupons and ads, and see the business dashboard.
- **Support** answers customers: orders, deliveries, coupons (read), traces, errors and health.

The feature has two halves:

1. **Backend.** One authorization layer, `require_staff(permission)`, used by every admin route, old and new; the missing admin endpoints (coupon create and update, staff lists of products, translations, ads, orders, deliveries and agents, staff order cancel, delivery reassignment); and an append-only audit log of every staff write and every view of customer personal data.
2. **Frontend.** A lazy-loaded React area under `/staff/*` in the existing storefront app: sign-in, a role-aware shell, and the screens in section 4.2.

Out of scope:

- Screens owned by other features, which plug into the shell of [`21-staff-console/01`](../../issues/21-staff-console/01-staff-shell.md): review moderation, returns and refunds of confirmed orders, seller approval, the contact inbox.
- Refunds, partial or full, of confirmed orders (feature 10 refunds only late payments; the returns feature adds the refund action to the order screen).
- Stock editing (`inventory.adjusted` is handled by feature 10; the screen is a later issue), vendor management, user management (disabling a user stays the ops command `flask users disable`), rate-limit rule editing, Grafana embedding.
- The vendor's own dashboard (vendors use a customer session with `role = 'vendor'`, not a staff session).
- A mock mode: the static CloudFront demo has no backend, so `/staff` in `VITE_API_MODE=mock` shows "The staff console needs the backend".

### Changes to earlier designs

| Earlier design | This design | Why |
|----------------|-------------|-----|
| 08 and 09 admin routes check "session, `users.role = 'admin'`"; 18 says `/api/admin/*` takes a staff session | Every admin route uses `require_staff(<permission>)`, which reads only the `__Host-staff` session. The customer-session fallback (`users.role = 'admin'`) exists only with `LDAP_ENABLED=false` and is refused at start-up when `APP_ENV=production` | Two ways to be an admin means two things to secure; staff and customers have separate cookies, sessions and lockouts |
| 18 maps `shop-admins` → `admin`, `shop-support` → `support` | Adds `cn=shop-merchandisers` → `merchandiser` | Least privilege: catalog and coupon work does not need traces, orders or customer addresses |
| 02 and 05: product and ad writes on behalf of a vendor are "admin" | A staff session with `catalog.write` (products) or `ads.manage` (ads) acts as that admin: it must pass `vendorId`, as the existing tests (`test_admin_must_pass_vendor_id`) require | Same rules, explicit permission |
| 03: "coupon administration endpoints (coupons are seeded or inserted by operators in PostgreSQL)" | `POST` and `PATCH /api/staff/coupons` (section 4.1) | Operators editing PostgreSQL by hand bypass the outbox, so `coupon:<CODE>` would go stale |
| 10: `cancel_reason IN ('expired', 'user', 'payment_failed')` | Adds `'staff'` | A support agent can cancel a pending order for a customer; the audit log records who |

## 2. Requirements traceability

| Requirement | Where this design meets it | Test |
|-------------|----------------------------|------|
| Staff sign in with the directory, not with a customer account | `/staff/login` calls `POST /api/staff/login` (18/03); CSRF token kept in memory | `StaffLogin.test.jsx`, `test_staff_routes_ignore_customer_session` |
| Each screen and endpoint is limited to the roles that need it | Permission matrix (section 7.1) in `platform/staff_authz.py`; nav and route guards from `GET /api/staff/me` `permissions` | `test_permission_matrix` (every route × every role), `RequirePermission.test.jsx` |
| Hiding a menu item is not the protection | Every staff route is checked on the server; the UI only mirrors it | `test_every_staff_route_has_a_permission` (static: no route under the staff blueprints without `require_staff`) |
| Coupons can be created, changed and switched off without SQL | `POST /api/staff/coupons`, `PATCH /api/staff/coupons/:code`; PostgreSQL + outbox in one transaction; the existing coupon projector updates `coupon:<CODE>` | `test_created_coupon_applies_within_1_s`, `test_deactivated_coupon_is_rejected_at_apply` |
| A used coupon's terms don't change under the shoppers who used it | `code` never changes; the terms (`type`, `value`, `currency`, `minOrder`, `maxDiscount`, `applicableCategoryIds`) are fixed once `used_count > 0` or a pending order holds the coupon; `usage_limit` can't go below `used_count` | `test_used_coupon_terms_are_frozen`, `test_usage_limit_below_used_count_is_409` |
| Staff can find any order quickly | `GET /api/staff/orders` runs `FT.AGGREGATE` on `idx:orders` (status, country, currency, user, time range) with a search cursor | `test_staff_orders_filters_and_cursor` |
| Customer personal data is shown only to support and admins, and each view is recorded | Order detail with `shippingAddress` needs `orders.read_pii`; the read inserts `order.view_pii` into the audit log before the response | `test_order_pii_view_is_audited`, `test_merchandiser_cannot_see_address` |
| A support agent can cancel a pending order | `POST /api/staff/orders/:id/cancel` reuses feature 10's cancel (row lock, stock and coupon release), `cancel_reason = 'staff'` | `test_staff_cancel_releases_stock_and_coupon`, `test_staff_cancel_confirmed_order_is_409` |
| A delivery stuck without an agent, or with an agent who went offline, can be moved | `POST /api/staff/deliveries/:trackingId/assign` with the agent row lock of feature 11; only while `created` or `assigned` | `test_reassign_moves_delivery_to_free_agent`, `test_reassign_after_pickup_is_409`, `test_two_reassigns_race_for_one_agent` |
| Staff see which agents are online and where | `GET /api/staff/agents`: PostgreSQL agents + `HGETALL agents:online` (field TTL 30 s: only live fields come back) + `GEOPOS geo:agents` | `test_agents_online_follows_field_ttl` |
| Every staff write is recorded and can't be edited | `shop.staff_audit_log`, inserted in the same transaction as the write; a trigger refuses `UPDATE`, `TRUNCATE`, and any `DELETE` except the purge job's on rows older than the retention | `test_audit_row_in_same_transaction`, `test_audit_log_refuses_update_and_delete`, `test_purge_deletes_only_old_rows` |
| The console doesn't slow the shop down for shoppers | `/staff/*` is a lazy chunk (`React.lazy`); shopper pages never load it | `test_shop_bundle_has_no_staff_code` (build check) |
| Optional network restriction for staff routes | `STAFF_ALLOWED_CIDRS` checked against the client IP of 12/03 before the session check | `test_staff_routes_refused_outside_allowed_cidrs` |

## 3. Data model

### PostgreSQL

New table (appended to `schema.sql`; it has no `version` column because rows never change, so the `touch_row()` loop skips it):

```sql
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
```

- The purge CronJob `staff-audit-purge` (nightly) runs `SET LOCAL shop.audit_purge = 'on'; DELETE FROM shop.staff_audit_log WHERE created_at < now() - make_interval(days => :retention)` with `STAFF_AUDIT_RETENTION_DAYS` (default 730). The trigger's 365-day floor means a wrong setting can't erase recent history.
- `target_id` is text, not a foreign key: an audit row must outlive an archived product or a deleted account.
- `changes` lists field names and, for non-personal fields, before and after values (`{"active": [true, false], "usageLimit": [100, 200]}`). The writer builds it from an allow list per target type, never by dumping a row.

Changed column (edit in place in `schema.sql`, `orders`):

```sql
cancel_reason text CHECK (cancel_reason IN ('expired', 'user', 'payment_failed', 'staff')),
```

Tables read: `coupons`, `coupon_redemptions`, `inventory_reservations` (pending holds of a coupon, through `orders.coupon_id`), `products`, `product_translations`, `product_images`, `vendors`, `ads`, `ad_daily_stats`, `orders`, `order_items`, `payments`, `deliveries`, `delivery_events`, `delivery_agents`.

Writes, each with its outbox row and audit row in one transaction:

```sql
-- coupon create (outbox coupon.created, aggregate 'coupon')
INSERT INTO shop.coupons (code, type, value, currency, min_order_amount, max_discount_amount,
                          valid_from, valid_until, usage_limit, applicable_category_ids, active)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
RETURNING id, version;

-- coupon update: terms are frozen once used or held; the WHERE decides, not a prior SELECT
UPDATE shop.coupons c SET value = %s, valid_until = %s, usage_limit = %s, active = %s
 WHERE c.code = %s AND c.version = %s
   AND (%s::boolean IS FALSE                       -- true when the request changes a term (type, value, currency, min order, max discount, categories)
        OR (c.used_count = 0 AND NOT EXISTS (SELECT 1 FROM shop.orders o
                                             WHERE o.coupon_id = c.id AND o.status = 'pending')))
RETURNING id, version, used_count;
-- no row: re-read to answer 404 coupon_not_found, 409 version_conflict or 409 coupon_in_use;
-- usage_limit < used_count fails the existing CHECK -> 409 usage_limit_below_used

-- staff cancel: feature 10's cancel transaction with a different reason
UPDATE shop.orders SET status = 'cancelled', cancel_reason = 'staff'
 WHERE id = %s AND status = 'pending'
RETURNING version, user_id, coupon_id;

-- delivery (re)assignment, feature 11's lock order: the agent row first
SELECT id FROM shop.delivery_agents WHERE id = %s AND status = 'active' FOR UPDATE;
SELECT count(*) FROM shop.deliveries WHERE agent_id = %s AND status IN ('assigned', 'picked_up', 'in_transit');
UPDATE shop.deliveries SET agent_id = %s, status = 'assigned'
 WHERE id = %s AND status IN ('created', 'assigned') AND agent_id IS DISTINCT FROM %s
RETURNING version, agent_id;
INSERT INTO shop.delivery_events (delivery_id, status) VALUES (%s, 'assigned');
-- outbox delivery.status_changed when it was 'created', delivery.agent_changed when it was 'assigned'
```

### Valkey

No new keys. The feature reads keys other features own:

| Key | Command | Reply | Used by |
|-----|---------|-------|---------|
| `staff_session:<tokenHash>` | `HGETEX ... EX 28800 FIELDS 5 uid role csrf createdAt ip` (18) | values | every staff request |
| `idx:orders` | `FT.AGGREGATE idx:orders "@status:{pending} @shippingCountry:{DE} @createdAt:[1765000000 +inf]" LOAD 1 @__key SORTBY 4 @createdAt DESC @__key ASC MAX 1000 WITHCURSOR COUNT 50 MAXIDLE 60000` | rows of `__key`, cursor ID | `GET /api/staff/orders` (then `JSON.MGET <keys> '$["id","status","total","currency","shippingCountry","createdAt","userId"]'`) |
| `agents:online` | `HGETALL agents:online` | only fields whose 30 s TTL has not expired | `GET /api/staff/agents` |
| `geo:agents` | `GEOPOS geo:agents <agentId> ...` | `[lng, lat]` or nil | same |
| `coupon_uses:<CODE>` | `GET` | pending + confirmed uses | coupon list and detail (`usesNow`) |
| `ad_impressions:<adId>:<YYYYMMDD>`, `ad_clicks:...`, `ad_spend:...` | through `GET /api/ads/:adId/stats` (05) | | ads screen |
| `metrics:*`, `active_users:*` | through `GET /api/analytics/*` (08) | | dashboard |
| `logs:app`, `errors:h:<bucket>`, `trace:<traceId>` | through `GET /api/observability/*` (09) | | observability screens |

Search queries escape every user value with `escape_tag` (06); `userId` is parsed with `parse_id("user", ...)` first.

## 4. API

### 4.1 New endpoints

All under the `staff` blueprint; every one needs the `__Host-staff` session, CSRF on unsafe methods, and the permission shown (section 7.1). Lists use the conventions' cursors (`limit` 1 to 100, default 20).

| Method | Path | Permission | Request | Response | Errors |
|--------|------|------------|---------|----------|--------|
| GET | `/api/staff/me` | any staff | | `200 {"uid", "role", "permissions": ["catalog.write", ...], "expiresAt"}` (extends 18's `/me`) | `401 staff_authentication_required` |
| GET | `/api/staff/coupons` | `coupons.read` | `?active=true\|false&q=<code prefix>&cursor&limit` | `200 {"items": [{"code", "type", "value", "currency", "minOrder": {amount, currency}, "maxDiscount", "validFrom", "validUntil", "usageLimit", "usedCount", "usesNow", "applicableCategoryIds", "active", "version"}], "nextCursor"}` | `400 invalid_cursor` |
| POST | `/api/staff/coupons` | `coupons.write` | `{"code", "type": "percentage"\|"fixed", "value", "currency", "minOrder"?: {amount, currency}, "maxDiscount"?: {amount, currency}, "validFrom", "validUntil", "usageLimit"?, "applicableCategoryIds"?: [<=50 leaf ids], "active"?}` (money pairs in `currency`) | `201` coupon, `Location` | `400 validation_error`, `400 currency_mismatch` (a money pair in another currency), `400 unsupported_currency`, `400 invalid_category`, `409 coupon_code_taken` |
| PATCH | `/api/staff/coupons/:code` | `coupons.write` | `If-Match: "<version>"` required; any of `value`, `type`, `currency`, `minOrder`, `maxDiscount`, `validFrom`, `validUntil`, `usageLimit` (`null` = unlimited), `applicableCategoryIds`, `active` | `200` coupon, `ETag` | `404 coupon_not_found`, `409 version_conflict`, `409 coupon_in_use` (`details.fields` frozen, `details.usedCount`, `details.pendingOrders`), `409 usage_limit_below_used`, `428 if_match_required` |
| GET | `/api/staff/products` | `catalog.read` | `?status=draft\|active\|archived&vendorId&categoryId&q=<sku or name prefix>&cursor&limit` (PostgreSQL: drafts are not in `idx:products`) | `200 {"items": [{"id", "sku", "name", "status", "vendorId", "categoryId", "price": {amount, currency}, "stock", "imageCount", "version", "updatedAt"}], "nextCursor"}` | `400 invalid_filter` |
| GET | `/api/staff/translations` | `catalog.read` | `?state=machine\|approved&locale&cursor&limit` | `200 {"items": [{"productId", "locale", "name", "shortDescription", "machineTranslated", "updatedAt", "source": {"locale", "name"}}], "nextCursor"}` | `400 unsupported_locale` |
| GET | `/api/staff/ads` | `ads.read` | `?status&vendorId&cursor&limit` | `200 {"items": [ad documents with `vendorName`, today's `impressions`, `clicks`, `spend`]}` | |
| GET | `/api/staff/orders` | `orders.read` | `?status&country&currency&userId&from&to&cursor&limit` (search cursor) | `200 {"items": [{"id", "status", "total": {amount, currency}, "shippingCountry", "createdAt", "userId"}], "nextCursor", "approximateTotal"}` | `400 invalid_filter`, `400 invalid_cursor` |
| GET | `/api/staff/orders/:id` | `orders.read`; `shippingAddress` only with `orders.read_pii` | `?include=address` | `200` order contract (10) plus `delivery` and `payments` history; `shippingAddress` is `null` unless `include=address` and the permission is held | `404 order_not_found`, `403 forbidden` (`include=address` without `orders.read_pii`) |
| POST | `/api/staff/orders/:id/cancel` | `orders.cancel` | `{"note": 1..500 chars}` (stored in the audit row, not on the order) | `200` order (`cancelled`, `cancelReason: "staff"`) | `404 order_not_found`, `409 order_not_pending` (`details.status`; confirmed orders go through the returns feature) |
| GET | `/api/staff/deliveries` | `deliveries.read` | `?status&warehouseId&agentId&cursor&limit` | `200 {"items": [{"trackingId", "orderId", "status", "warehouseId", "agentId", "agentName", "estimatedAt", "createdAt", "stuckSeconds"}]}` (`stuckSeconds`: time in `created`) | |
| GET | `/api/staff/agents` | `deliveries.read` | `?warehouseId` | `200 {"items": [{"id", "code", "name", "status", "online", "lat", "lng", "activeDelivery"}]}`; position only for online agents | |
| POST | `/api/staff/deliveries/:trackingId/assign` | `deliveries.assign` | `{"agentId": "<uuid>"}` | `200` delivery document (11) | `404 delivery_not_found`, `404 agent_not_found`, `409 agent_inactive`, `409 agent_busy`, `409 agent_offline` (not in `agents:online`; `details.force` allowed for admins only), `409 delivery_not_assignable` (`details.status`) |
| GET | `/api/staff/audit` | `audit.read` | `?actor&targetType&targetId&action&from&to&cursor&limit` | `200 {"items": [{"id", "actorUid", "actorRole", "action", "targetType", "targetId", "changes", "traceId", "createdAt"}], "nextCursor"}` | `400 invalid_filter` |

### 4.2 Existing endpoints, now behind `require_staff`

| Route (owner) | Permission | Notes |
|---------------|------------|-------|
| `GET /api/analytics/dashboard`, `/revenue`, `/orders`, `/active-users` (08) | `analytics.read` | |
| `GET /api/observability/logs` (09) | `observability.logs` | Logs can hold routes and messages: admin only |
| `GET /api/observability/traces/:traceId`, `/errors`, `/health` (09) | `observability.read` | |
| `POST /api/products`, `PATCH /api/products/:id`, `POST /api/products/:id/images`, `.../images/confirm` (02) | `catalog.write` | Staff act as "admin": `vendorId` required on create. Vendor customer sessions keep working unchanged |
| `POST /api/admin/translations/<productId>/<locale>/approve` (17/12) | `catalog.write` | Audit `translation.approve` |
| `POST /api/ads/image-uploads`, `POST /api/ads`, `PATCH /api/ads/:adId`, `GET /api/ads/:adId/stats` (05) | `ads.manage` (writes), `ads.read` (stats) | As admin with `vendorId` |
| `GET /api/leaderboards/vendors` (04) | `analytics.read` | Full board |
| `POST /api/delivery/:trackingId/status` (11), status `failed` | `deliveries.assign` | Audit `delivery.fail` |
| `GET /api/orders/:id` (10), `GET /api/delivery/:trackingId` (11) "or admin" | none: staff use `/api/staff/orders/:id` | The shopper routes become owner-only (and agent-only for delivery), so PII reads by staff always go through the audited route |

Routes for customer, vendor and agent sessions are unchanged.

### 4.3 Frontend routes

| Path | Screen | Permission | API |
|------|--------|------------|-----|
| `/staff/login` | Sign-in (uid, password; `429` shows `Retry-After`) | none | `POST /api/staff/login` |
| `/staff` | Dashboard: orders per minute, revenue per hour (reporting currency, currency picker), active users, cart abandonment, stock gauges, top vendors; polls every 2 s while visible | `analytics.read` (support lands on `/staff/orders`) | 08, 04 |
| `/staff/observability` | Health (dependencies, stream backlog, hot keys), top errors with "open trace", log search (admins) | `observability.read` | 09 |
| `/staff/observability/traces/:traceId` | Span waterfall of one trace | `observability.read` | 09 |
| `/staff/catalog` | Product list with filters; create and edit form (prices per currency, translations, attributes, status) with `If-Match` | `catalog.read`, `catalog.write` | 02, 4.1 |
| `/staff/catalog/:productId/images` | Upload with presigned URL, confirm, alt text | `catalog.write` | 02 |
| `/staff/translations` | Machine-translated queue, side by side with the source text, approve or edit | `catalog.read`, `catalog.write` | 17/12, 02 |
| `/staff/coupons` | List, create, edit; frozen fields are read-only with the reason | `coupons.read`, `coupons.write` | 4.1 |
| `/staff/ads` | All ads, pause, activate, archive; per-ad stats chart | `ads.read`, `ads.manage` | 05, 4.1 |
| `/staff/orders`, `/staff/orders/:id` | Search, detail, "show address" (audited), cancel pending | `orders.read`, `orders.read_pii`, `orders.cancel` | 4.1 |
| `/staff/deliveries` | Stuck and active deliveries, agent list and map (OpenStreetMap tiles, same as `OrderTracking.jsx`), reassign, mark failed | `deliveries.read`, `deliveries.assign` | 4.1, 11 |
| `/staff/audit` | Audit log with filters | `audit.read` | 4.1 |

Other features add routes through the shell's registry (`staffRoutes.register({path, label, permission, element})`): the nav shows an item only when `permissions` contains its permission.

## 5. Flows

```mermaid
sequenceDiagram
  participant B as Staff browser
  participant S as /staff shell (lazy chunk)
  participant A as Flask api
  participant V as valkey-state
  B->>S: open /staff/coupons
  S->>A: GET /api/staff/me (cookie __Host-staff)
  A->>V: HGETEX staff_session EX 28800 FIELDS 5 ...
  A-->>S: uid, role, permissions
  alt no session
    S-->>B: redirect /staff/login?next=/staff/coupons
  else permission missing
    S-->>B: "Not available for your role"
  else
    S->>A: GET /api/staff/coupons
    A-->>S: items
  end
```

```mermaid
sequenceDiagram
  participant S as Staff UI
  participant A as Flask api
  participant P as PostgreSQL
  participant R as relay + projector
  participant V as valkey-state
  S->>A: PATCH /api/staff/coupons/VALKEY10 If-Match 3 active false
  A->>A: require_staff(coupons.write), CSRF
  A->>P: BEGIN, then UPDATE coupons ... WHERE version = 3 RETURNING
  A->>P: INSERT outbox coupon.updated, then INSERT staff_audit_log coupon.update
  A->>P: COMMIT
  A-->>S: 200 coupon, ETag 4
  P-->>R: NOTIFY outbox
  R->>V: XADD events:coupon, then projector JSON.SET coupon:VALKEY10 (version guard)
  Note over V: next POST /api/cart/coupon gets 422 coupon_inactive
```

```mermaid
sequenceDiagram
  participant S as Staff UI
  participant A as Flask api
  participant P as PostgreSQL
  participant V as valkey-state
  S->>A: POST /api/staff/deliveries/DEL-HYD-1/assign agentId
  A->>V: HGETALL agents:online
  A->>P: BEGIN, then SELECT agent FOR UPDATE, then count active deliveries
  A->>P: UPDATE deliveries ... WHERE status IN (created, assigned)
  A->>P: INSERT delivery_events, outbox, staff_audit_log, then COMMIT
  A-->>S: 200 delivery
  Note over V: projector updates delivery:DEL-HYD-1, notify consumer tells both agents
```

## 6. Consistency, concurrency and failure modes

| Failure or race | Effect | Handling |
|-----------------|--------|----------|
| Two staff edit the same coupon or product | Lost update | `If-Match` is required on staff `PATCH`; the `UPDATE ... WHERE version` decides; `409 version_conflict` and the UI reloads the record and shows both values |
| Coupon terms changed while a checkout is pending with it | Shopper pays a different discount than shown | Terms freeze while `used_count > 0` or any pending order holds the coupon (in the `UPDATE`'s `WHERE`, so no window between check and write); `active = false` and `validUntil` stay editable: they stop new uses only, and checkout's own validation (10) decides for pending orders |
| Coupon created with `usageLimit`, counter missing | Apply reads 0 uses | The coupon projector seeds `coupon_uses:<CODE>` with `SET ... NX` on `coupon.created` (03/03), as for seeded coupons |
| Projection lag after a staff write | The shop shows the old coupon or product for up to about a second | Staff responses read PostgreSQL, so the screen is right at once; the read model catches up through the outbox |
| Staff cancel races the shopper's payment confirm | Two winners | Both run `UPDATE orders ... WHERE status = 'pending'` under the order row lock (10): one wins; a capture that loses is refunded by feature 10 section 5.5 |
| Two staff assign two deliveries to one agent | Agent double-booked | The agent row lock (`FOR UPDATE`) and the active-delivery count, as in 11; the loser gets `409 agent_busy` |
| Reassign while the agent is picking up | Wrong agent drives | `WHERE status IN ('created', 'assigned')`; after `picked_up` the answer is `409 delivery_not_assignable` |
| Audit insert fails | The staff write would go unrecorded | Same transaction: the write rolls back and the API answers `503 dependency_unavailable` |
| `idx:orders` missing or being rebuilt | Order search fails | `GET /api/staff/orders` falls back to a PostgreSQL keyset query on `orders (status, id)` with the same filters, slower, and returns `"source": "postgres"` |
| `valkey-state` down | No staff sessions | Staff can't sign in; shoppers' sessions are down too, which is feature 01's failure mode. No bypass |
| LDAP down | No new staff sign-ins | Open staff sessions keep working until their 8 h TTL (18) |
| Staff removed from the directory group | Permissions linger | 18 re-checks groups every 15 minutes and deletes the staff session; the UI's next call gets `401` and returns to `/staff/login` |

## 7. Security

### 7.1 Permission matrix

| Permission | admin | merchandiser | support |
|------------|:-----:|:------------:|:-------:|
| `analytics.read` | yes | yes | |
| `observability.read` (health, errors, traces) | yes | | yes |
| `observability.logs` | yes | | |
| `catalog.read`, `catalog.write` | yes | yes | |
| `coupons.read` | yes | yes | yes |
| `coupons.write` | yes | yes | |
| `ads.read`, `ads.manage` | yes | yes | |
| `orders.read`, `orders.read_pii`, `orders.cancel` | yes | | yes |
| `deliveries.read`, `deliveries.assign` | yes | | yes |
| `audit.read` | yes | | |

The matrix is one dict in `platform/staff_authz.py`; `GET /api/staff/me` returns the row of the caller, and `test_permission_matrix` calls every staff route with every role and compares the status (`2xx`/`4xx` other than `403` versus `403`) with the matrix. A role not in the matrix gets nothing.

### 7.2 Rules

- **Separate identity.** Staff routes read only `__Host-staff`; a customer session, even with `users.role = 'admin'`, gets `401 staff_authentication_required`. The fallback for `LDAP_ENABLED=false` maps such a session to role `admin` and is refused at start-up when `APP_ENV=production` (`test_ldap_fallback_refused_in_production`).
- **CSRF** on every unsafe staff method: `X-CSRF-Token` equals the staff session's `csrf` (`hmac.compare_digest`); the token lives in memory in the browser, never in `localStorage`.
- **Network.** `STAFF_ALLOWED_CIDRS` (comma list, empty = any) is checked against the client IP that 12/03 trusts (CloudFront's `CloudFront-Viewer-Address` after `X-Origin-Verify`), before the session lookup. A refused request gets `404`, so the routes don't advertise themselves.
- **Rate limits.** `rate_limit_rules` rows (12/01): `/api/staff/` 300 requests per minute per staff uid; `/api/staff/orders/` with `include=address` 60 per hour per uid (bulk export of addresses through the UI is the abuse case).
- **Personal data.** Lists never contain addresses, emails or phones. The address comes only from `GET /api/staff/orders/:id?include=address`, which inserts the `order.view_pii` audit row first; if that insert fails the address is not returned. The UI shows it behind a "Show address" button so it is never fetched by just opening the order.
- **Input.** Pydantic models with the same limits as the owning feature (02 products, 05 ads); coupon codes upper-cased and `^[A-Z0-9]{3,32}$`; `applicableCategoryIds` must be leaf categories (`400 invalid_category`); search filters through `escape_tag`; `note` is stored as text and rendered as text (React escapes it).
- **Clickjacking and caching.** The CloudFront response headers policy already sends `X-Frame-Options: DENY` and `frame-ancestors 'none'`; staff API responses add `Cache-Control: no-store`.
- **The audit log is evidence.** Append-only trigger (section 3); the `api` PostgreSQL role has `INSERT` and `SELECT` on it, not `UPDATE` or `DELETE`; only the purge job's role has `DELETE`. Rows hold the staff uid, never a customer's name or address.
- **No privilege escalation through the console.** No endpoint changes roles or directory groups (the directory is their system of record, 18).

## 8. Observability

- Metrics: `staff_requests_total{route,role,status}`, `staff_permission_denied_total{route,role}`, `staff_audit_rows_total{action}`, `staff_pii_views_total{role}`, `staff_audit_purge_rows_total`.
- Logs: `staff_action` (uid hash, role, action, target, trace ID) for each audited write; `staff_permission_denied` (warning); `staff_pii_view` (no address in the log line).
- Alerts: `staff_permission_denied_total` above 20 in 5 minutes for one uid (probing); `staff_pii_views_total` above 100 per hour for one uid.
- Every staff response carries `X-Trace-Id`; the audit row stores it, so `/staff/audit` links each action to its trace for the first hour.

## 9. Test plan (TDD)

Backend (pytest, real containers, OpenLDAP from 18/01):

1. Unit `test_permission_matrix_is_total`: every permission used by a route is in the matrix; every role row lists only known permissions.
2. Unit `test_audit_changes_allow_list`: building `changes` for an order or delivery never includes `shippingAddress`, `recipient`, `phone` or `email` (hypothesis over arbitrary dicts).
3. Unit `test_coupon_frozen_fields`: changing a term (`type`, `value`, `currency`, `minOrder`, `maxDiscount`, `applicableCategoryIds`) sets the frozen flag; `active`, `validUntil`, `usageLimit` don't.
4. Integration (PG) `test_audit_log_refuses_update_and_delete`, `test_audit_log_refuses_truncate`, `test_purge_deletes_only_old_rows` (flag on, 400-day-old row deleted, 10-day-old row refused).
5. Integration `test_staff_routes_ignore_customer_session`, `test_ldap_fallback_refused_in_production`, `test_staff_routes_refused_outside_allowed_cidrs`.
6. Contract `test_permission_matrix`: every staff route × `admin`, `merchandiser`, `support`, customer, anonymous.
7. Integration `test_created_coupon_applies_within_1_s`, `test_deactivated_coupon_is_rejected_at_apply`, `test_used_coupon_terms_are_frozen`, `test_pending_order_freezes_coupon_terms`, `test_usage_limit_below_used_count_is_409`, `test_coupon_patch_requires_if_match`.
8. Integration `test_audit_row_in_same_transaction` (audit insert forced to fail: the coupon is unchanged and no outbox row exists).
9. Integration `test_staff_orders_filters_and_cursor` (`idx:orders`), `test_staff_orders_falls_back_to_postgres`, `test_order_pii_view_is_audited`, `test_merchandiser_cannot_see_address`, `test_shopper_order_route_is_owner_only`.
10. Integration `test_staff_cancel_releases_stock_and_coupon`, `test_staff_cancel_confirmed_order_is_409`; concurrency `test_staff_cancel_races_confirm` (one winner; losing capture refunded).
11. Integration `test_reassign_moves_delivery_to_free_agent`, `test_assign_created_delivery`, `test_reassign_after_pickup_is_409`, `test_reassign_to_offline_agent_is_409_unless_admin_forces`; concurrency `test_two_reassigns_race_for_one_agent`.
12. Integration `test_agents_online_follows_field_ttl` (field expires after 30 s: `online: false`, no position).

Frontend (Vitest, React Testing Library; API adapter with recorded responses from the contract tests):

13. `staffClient.test.js`: staff CSRF header on unsafe methods; `401` → `/staff/login?next=` (same-site paths only); `403` → "Not available for your role"; `409 version_conflict` exposes the server's record.
14. `StaffShell.test.jsx`: nav items per role from `permissions`; a registered route from another feature appears only with its permission.
15. Screen tests per issue (dashboard polling pauses when the tab is hidden; coupon form shows frozen fields read-only; order detail fetches the address only on click; reassign dialog lists online, free agents first).
16. Build check `test_shop_bundle_has_no_staff_code`: the entry chunk contains no `src/staff/` module.
17. End-to-end (Playwright, Compose stack with OpenLDAP): `ana` signs in, creates coupon `STAFF15`, a shopper applies it, `ana` deactivates it, the shopper's next apply is refused; `sam` (support) cancels a pending order and can't open `/staff/coupons/new`.

## 10. Issue breakdown

- [`21-staff-console/02`](../../issues/21-staff-console/02-staff-authz-and-audit.md) `require_staff` permission matrix on every admin route, audit log, `GET /api/staff/audit`
- [`21-staff-console/01`](../../issues/21-staff-console/01-staff-shell.md) React `/staff` shell: sign-in, route guard, role-aware nav, staff adapter, route registry
- [`21-staff-console/03`](../../issues/21-staff-console/03-coupon-admin-api.md) Coupon create, update and list
- [`21-staff-console/04`](../../issues/21-staff-console/04-staff-list-endpoints.md) Staff lists: products, translations, ads, orders (`idx:orders`), deliveries, agents
- [`21-staff-console/05`](../../issues/21-staff-console/05-order-and-delivery-actions.md) Order detail with audited address, staff cancel, delivery assignment
- [`21-staff-console/06`](../../issues/21-staff-console/06-dashboard-and-observability-screens.md) Dashboard and observability screens
- [`21-staff-console/07`](../../issues/21-staff-console/07-catalog-and-translation-screens.md) Catalog, images and translation screens
- [`21-staff-console/08`](../../issues/21-staff-console/08-coupon-and-ads-screens.md) Coupon and ads screens
- [`21-staff-console/09`](../../issues/21-staff-console/09-orders-deliveries-screens-and-e2e.md) Orders, deliveries and audit screens, end-to-end test

## 11. Open questions

- Should approving a translation by editing it (a staff `PATCH` of `translations`) also set `machine_translated = false`? This design says yes for staff edits and no for vendor edits; 17/12 should confirm.
- Should refunds of confirmed orders need two people (four-eyes) above an amount? Left to the returns feature, which adds the refund action to `/staff/orders/:id`.
