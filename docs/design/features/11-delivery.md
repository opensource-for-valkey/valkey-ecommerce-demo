# 11. Delivery with geolocation

> HACKATHON.md: Challenge 11. Depends on: 00-platform (outbox, projector, jobs, realtime SSE), 01-auth (sessions, roles), 10-checkout (`order.confirmed`), and [17-global-commerce](17-global-commerce.md) (reference data: `countries`, ADR 0016 section 5).

## 1. Goal and scope

When an order is confirmed, the backend creates a delivery from the nearest warehouse **in the destination country**, assigns the nearest free agent who is online, and lets the shopper follow the agent on a map in real time with an ETA that updates as the agent moves. Addresses outside the delivery zones, or in a country with no warehouse, are rejected before checkout with `422 address_not_serviceable`. The full location history is kept after the delivery ends.

Delivery is **per country** (ADR 0016 section 5). Our own agents deliver last mile only inside `delivery_zones` rows, which carry a `country`, from `warehouses` in the same country. A shop can run in any number of countries; each country needs at least one warehouse and one zone before it is serviceable. Cross-border and carrier shipping are out of scope (backlog). The seeded Hyderabad rows (`HYD-WH-01`..`03`, zones `tepg` and `tepg0`) are **demo data** in country `IN`; this document also shows Berlin (`DE`) and Tokyo (`JP`) rows, which are examples to load in a test database, not seeds.

Units and time: distances are in kilometres everywhere (Valkey `GEOSEARCH ... km`, `distanceKm` in the API, the ETA formula); the client converts to miles if its locale wants them. Times are UTC ISO 8601 (`...Z`) in the API, streams and PostgreSQL; `slaMinutes` and ETAs are durations, so no time zone is involved. A customer sees the ETA in the browser's time zone.

In scope: delivery zones and serviceability, nearest warehouse, agent presence and assignment, location pings, status changes, live tracking over SSE, ETA, archiving the location history to PostgreSQL.

Out of scope: route planning on a road network (ETA uses straight-line distance), batching several orders per agent, multi-warehouse orders (v1 ships each order from the warehouse nearest the customer **in the destination country** and assumes stock can be moved there; `inventory.warehouse_id` is not used for routing), cross-border and carrier shipping, delivery windows chosen by the shopper, the agent mobile app itself.

### Changes from HACKATHON.md

| HACKATHON.md | This design | Why |
|--------------|-------------|-----|
| `GEOADD delivery_agents ... "drop:DEL-HYD-98765"` so `GEODIST` can measure agent to drop | Drops in their own set `geo:drops`; agent to drop distance computed in Python with the haversine formula and Valkey's earth radius | A drop point inside the agents set is returned by `GEOSEARCH delivery_agents ... COUNT 1` as the "nearest agent". Python and `GEODIST` agree to within 0.05 mm (verified on 2000 point pairs) |
| Keys `warehouses`, `delivery_agents`, `customer_locations`, `{trackingId}` | `geo:warehouses:<CC>` (one set per country), `geo:agents`, `geo:drops`, `delivery:<trackingId>` (registry) | One naming scheme; `{}` is a hash tag in cluster mode (conventions section 6) |
| `GEOADD customer_locations ... addr:...` to compute a geohash | Probe member added, hashed and removed inside one Lua script; drop members removed when the delivery ends | The HACKATHON set keeps every customer location forever |
| "Geohash of the customer address (11 characters)" compared with zone prefixes from any geohash tool | Zone prefixes are 1 to 7 characters and are matched only against Valkey's own `GEOHASH` | Valkey stores 52-bit positions. On 5000 random points in India its 11-character `GEOHASH` matched a standard geohash encoder in full only 110 times. The first difference was at character 10 or 11 in 4824 cases, at character 9 in 52 and at character 8 in 14; the first 7 characters always matched |
| `PUBLISH delivery:location:{trackingId} '{"lat": ..., "eta": "11:25"}'` | `{"id": "<streamEntryId>", "lat": ..., "lng": ..., "eta": "2025-05-22T11:25:00Z"}` | "11:25" has no date or time zone; the entry ID lets a reconnecting browser replay what it missed |
| `history` array inside the tracking document | `history` holds status changes only; pings go to the stream `delivery_track:<trackingId>` | A ping every 10 s would grow the JSON document without bound |
| Agent pushes location: no rule on who may | Only the agent assigned to that delivery (`delivery_agents.user_id`), checked in PostgreSQL on every ping | Otherwise anyone could move an agent on the customer's map |
| `GEOSEARCH delivery_agents ... COUNT 1` as the assignment | Up to 20 candidates, filtered by `agents:online` and by "no active delivery" under a row lock | The nearest member may be offline or busy |
| One warehouse set, nearest warehouse with no radius limit | One warehouse set per country; the nearest warehouse **within the destination country**; no warehouse or no zone there means not serviceable (`422 address_not_serviceable`); the 50 km alert stays | A Hyderabad warehouse must never serve Berlin: the nearest warehouse worldwide could be in another country (ADR 0016 section 5) |
| `GET /api/delivery/check-serviceability?lat=&lng=` | `?country=&lat=&lng=` | The zone and warehouse must belong to the address country |

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Geospatial indexing of agents and warehouses | `geo:agents` (pings), `geo:warehouses:<CC>` per country (synced from PG `warehouses`) | `test_geo_sync_loads_warehouses` |
| Agents push location every 10 s | `POST /api/delivery/:trackingId/location` (section 5.3) | `test_ping_updates_geo_stream_read_model_and_publishes` |
| Nearest warehouse to customer | `GEOSEARCH geo:warehouses:<CC> FROMLONLAT <drop> BYRADIUS 20000 km ASC COUNT 1 WITHDIST` at delivery creation, where `<CC>` is the order's `shipping_country` (the radius only means "all of the country"; alert when the warehouse is over 50 km away) | `test_nearest_warehouse_is_selected` (three Hyderabad demo warehouses, plus Berlin and Tokyo), `test_warehouse_never_crosses_country`, `test_far_warehouse_is_used_and_alerts` |
| Nearest agent to warehouse | `GEOSEARCH geo:agents FROMLONLAT <warehouse> BYRADIUS 5 km ASC COUNT 20 WITHDIST`, online and free filter | `test_assigns_nearest_online_free_agent` |
| ETA from distance and average speed | `eta = now + ceil(distance / speed) + handling`, speed `DELIVERY_AVG_SPEED_KMH` (default 20), handling `DELIVERY_HANDLING_SECONDS` (default 300) per stop left | `test_eta_formula`, `test_eta_updates_as_agent_moves` |
| Delivery zones, validate addresses | `delivery_zones` Path Hash, `PHPREFIXES ... COUNT 1 WITHVALUES` on the Valkey geohash; the zone's `country` must equal the address country and that country needs a warehouse; checkout start rejects with `422 address_not_serviceable` | `test_serviceability_longest_prefix`, `test_zone_of_other_country_is_not_serviceable`, `test_country_without_warehouse_is_not_serviceable`, `test_checkout_rejects_unserviceable_address` |
| Location updates in real time on the frontend map | SSE `GET /api/delivery/:trackingId/track`, routed to the realtime process by Traefik and CloudFront (section 5.4), Pub/Sub signal + stream replay | `test_sse_receives_ping_within_500_ms`, `test_sse_replays_after_reconnect` |
| Nearest warehouse selection is correct | As above | as above |
| ETA updates as the agent moves | ETA recomputed on every ping, published and stored in `delivery:<trackingId>` `$.estimatedArrival` | `test_eta_updates_as_agent_moves` |
| Non-serviceable areas are rejected | `GET /api/delivery/check-serviceability` returns `serviceable: false` with a `reason`; checkout start returns `422 address_not_serviceable` | `test_unserviceable_point_is_rejected` |
| Location history preserved for the full lifecycle | Stream while active (`MAXLEN ~ 10000`, about 27 h of pings), copied to PG `delivery_locations` by `delivery-archive`, stream kept 7 more days | `test_archive_is_idempotent_and_complete` |
| `GET /api/delivery/:trackingId` | Section 4 | contract test |
| `GET /api/delivery/:trackingId/track` | Section 4 | contract test |
| `POST /api/delivery/:trackingId/location` | Section 4 | contract test |
| `GET /api/delivery/check-serviceability?country=&lat=&lng=` | Section 4 | contract test |
| `GET /api/delivery/eta?from=&to=` | Section 4 | contract test |
| Online agents expire when they stop reporting | `HSETEX agents:online EX 30 FIELDS 1 <agentCode> <tsMs>` | `test_agent_goes_offline_after_30_s` |
| Recipient contact reaches only the assigned agent | Name and phone are read from the order's address snapshot through the delivery record at request time (section 7) | `test_agent_sees_recipient_only_while_delivery_is_active`, `test_recipient_never_in_valkey_events_or_logs` |

## 3. Data model

### PostgreSQL

From [`schema.sql`](../schema.sql) (global model, ADR 0016):

```sql
CREATE TABLE warehouses (id uuid PRIMARY KEY, code text NOT NULL UNIQUE,  -- 'HYD-WH-01' (demo data)
  name text NOT NULL, country char(2) NOT NULL REFERENCES countries (code),
  lat double precision NOT NULL, lng double precision NOT NULL, ...);

CREATE TABLE delivery_agents (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  code         text NOT NULL UNIQUE,                 -- 'agent_raj_001'
  name         text NOT NULL,
  phone        text,
  user_id      uuid UNIQUE REFERENCES users (id),    -- login used by the agent app
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  ...
);

CREATE TABLE delivery_zones (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  geohash_prefix  text NOT NULL UNIQUE CHECK (geohash_prefix ~ '^[0-9b-hjkmnp-z]{1,7}$'),
  country         char(2) NOT NULL REFERENCES countries (code),
  zone_code       text NOT NULL,
  sla_minutes     integer NOT NULL CHECK (sla_minutes > 0),
  ...
);

CREATE TABLE deliveries (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  tracking_code  text NOT NULL UNIQUE,                -- 'DEL-HYD-98765'
  order_id       uuid NOT NULL UNIQUE REFERENCES orders (id),
  warehouse_id   uuid NOT NULL REFERENCES warehouses (id),
  agent_id       uuid REFERENCES delivery_agents (id),
  status         text NOT NULL DEFAULT 'created'
                 CHECK (status IN ('created', 'assigned', 'picked_up', 'in_transit', 'delivered', 'failed')),
  drop_lat       double precision NOT NULL, drop_lng double precision NOT NULL,   -- from the address; last mile needs coordinates
  estimated_at   timestamptz,                         -- UTC
  delivered_at   timestamptz,
  ...
  CHECK ((status = 'delivered') = (delivered_at IS NOT NULL))
);

CREATE TABLE delivery_events (id uuid PRIMARY KEY, delivery_id uuid NOT NULL REFERENCES deliveries (id),
  status text NOT NULL, lat double precision, lng double precision, created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE delivery_locations (delivery_id uuid NOT NULL REFERENCES deliveries (id),
  recorded_at timestamptz NOT NULL, lat double precision NOT NULL, lng double precision NOT NULL,
  PRIMARY KEY (delivery_id, recorded_at));
```

Delivery state machine; each arrow is `UPDATE deliveries SET status = '<to>' WHERE id = :d AND status = '<from>' RETURNING version` plus a `delivery_events` row and an outbox row in the same transaction:

```mermaid
stateDiagram-v2
  [*] --> created: order.confirmed consumer
  created --> assigned: assignment job (agent row locked)
  assigned --> picked_up: agent at warehouse, order becomes shipped
  picked_up --> in_transit: agent leaves
  in_transit --> delivered: agent at drop, order becomes delivered
  assigned --> failed: agent or admin
  picked_up --> failed: agent or admin
  in_transit --> failed: agent or admin
  delivered --> [*]
  failed --> [*]
```

A `failed` delivery does not move the order (v1 rule): the order stays `shipped` (or `confirmed` if the agent never picked it up) and the status change raises the admin alert `DeliveryFailed`; an admin resolves the order by hand.

Outbox events of the `delivery` aggregate (`events:delivery`):

| `event_type` | When | Payload (bare UUIDs) | Read by |
|--------------|------|----------------------|---------|
| `delivery.created` | the delivery row is inserted | `{}` | `projector` |
| `delivery.status_changed` | every status arrow above, including `created -> assigned` | `{"trackingId": "DEL-HYD-04817263", "orderId": "<uuid>", "userId": "<uuid>", "status": "assigned"}` (`userId` is the order owner) | `projector`, `notify` (00-platform notification consumer, jobs process) |

The order moves (`shipped`, `delivered`) are `UPDATE orders` statements in the same transaction, with their own `order` outbox row for the projector.

**Verified statements** (PostgreSQL 18.7 with `schema.sql`):

Create (consumer group `delivery` on `events:order`, projector process, idempotent on `order_id`):

```sql
INSERT INTO shop.deliveries (tracking_code, order_id, warehouse_id, drop_lat, drop_lng, estimated_at)
VALUES (%s, %s, %s, %s, %s, now() + make_interval(mins => %s))
ON CONFLICT (order_id) DO NOTHING
RETURNING id, version;                   -- no row: already created by an earlier delivery of the event
INSERT INTO shop.delivery_events (delivery_id, status) VALUES (%s, 'created');
INSERT INTO shop.outbox (aggregate, aggregate_id, event_type, version) VALUES ('delivery', %s, 'delivery.created', %s);
```

`tracking_code` is `DEL-<CITY>-<8 random digits>`, `CITY` being the part of the warehouse code before the first `-` (`HYD-WH-01` gives `HYD`, `BER-WH-01` gives `BER`). A unique violation on `tracking_code` retries with new digits. The warehouse chosen must be in the order's `shipping_country`; the schema doesn't enforce it, so the consumer does, and `SELECT d.tracking_code FROM shop.deliveries d JOIN shop.orders o ON o.id = d.order_id JOIN shop.warehouses w ON w.id = d.warehouse_id WHERE w.country <> o.shipping_country` is an operations check that must return no rows (verified empty on the test database).

Assign (agent row locked so two deliveries can't take the same agent):

```sql
SELECT id FROM shop.delivery_agents WHERE id = %s AND status = 'active' FOR UPDATE;
SELECT count(*) FROM shop.deliveries WHERE agent_id = %s AND status IN ('assigned', 'picked_up', 'in_transit');
UPDATE shop.deliveries SET agent_id = %s, status = 'assigned' WHERE id = %s AND status = 'created' RETURNING version;
INSERT INTO shop.delivery_events (delivery_id, status) VALUES (%s, 'assigned');
INSERT INTO shop.outbox (aggregate, aggregate_id, event_type, version, payload)
VALUES ('delivery', %s, 'delivery.status_changed', %s, %s);
```

Ping authorization (the caller must be the assigned, active agent of an active delivery):

```sql
SELECT d.id, d.status, d.drop_lat, d.drop_lng, a.code
FROM shop.deliveries d JOIN shop.delivery_agents a ON a.id = d.agent_id
WHERE d.tracking_code = %s AND a.user_id = %s AND a.status = 'active'
  AND d.status IN ('assigned', 'picked_up', 'in_transit');
```

Status change (verified: a repeated `assigned -> picked_up` returns no row; `delivered` sets `delivered_at` to satisfy the `CHECK`):

```sql
UPDATE shop.deliveries SET status = 'picked_up' WHERE id = %s AND status = 'assigned' RETURNING version;
UPDATE shop.deliveries SET status = 'delivered', delivered_at = now() WHERE id = %s AND status = 'in_transit' RETURNING version;
UPDATE shop.orders SET status = 'shipped' WHERE id = %s AND status = 'confirmed' RETURNING version;      -- on picked_up
UPDATE shop.orders SET status = 'delivered' WHERE id = %s AND status = 'shipped' RETURNING version;      -- on delivered
INSERT INTO shop.delivery_events (delivery_id, status, lat, lng) VALUES (%s, %s, %s, %s);
INSERT INTO shop.outbox (aggregate, aggregate_id, event_type, version, payload)
VALUES ('delivery', %s, 'delivery.status_changed', %s, %s);
INSERT INTO shop.outbox (aggregate, aggregate_id, event_type, version)
VALUES ('order', %s, %s, %s);                        -- order.shipped or order.delivered, when the order moved
```

Recipient contact for the assigned agent. Name, phone and address lines are read from the order's address snapshot through the delivery, only while the delivery is active, and returned to the agent; they are not copied anywhere else (verified: the row is returned while `assigned`, and the same query returns no rows after `delivered`):

```sql
SELECT d.tracking_code,
       o.shipping_address->>'recipientName' AS recipient_name,
       o.shipping_address->>'phone'         AS phone,          -- E.164 or NULL
       o.shipping_address->>'line1' AS line1, o.shipping_address->>'line2' AS line2,
       o.shipping_address->>'city' AS city, o.shipping_address->>'postalCode' AS postal_code
FROM shop.deliveries d
JOIN shop.orders o ON o.id = d.order_id
JOIN shop.delivery_agents a ON a.id = d.agent_id
WHERE d.tracking_code = %s AND a.user_id = %s AND a.status = 'active'
  AND d.status IN ('assigned', 'picked_up', 'in_transit');
```

Viewer authorization data:

```sql
SELECT d.tracking_code, o.user_id AS owner, a.user_id AS agent_user
FROM shop.deliveries d JOIN shop.orders o ON o.id = d.order_id LEFT JOIN shop.delivery_agents a ON a.id = d.agent_id
WHERE d.tracking_code = %s;
```

Archive (verified idempotent: running the batch twice, then a batch with one more ping, left 3 rows):

```sql
INSERT INTO shop.delivery_locations (delivery_id, recorded_at, lat, lng)
SELECT %(d)s, to_timestamp(t.ms / 1000.0), t.lat, t.lng
FROM unnest(%(ms)s::bigint[], %(lat)s::float8[], %(lng)s::float8[]) AS t(ms, lat, lng)
ON CONFLICT (delivery_id, recorded_at) DO NOTHING;

SELECT id, tracking_code FROM shop.deliveries
WHERE status IN ('delivered', 'failed') AND updated_at > now() - interval '1 day' ORDER BY id LIMIT 500;
```

`recorded_at` is the millisecond time of the stream entry ID (server time, strictly increasing per stream), so two pings never share a primary key unless they arrive in the same millisecond, in which case the second is the duplicate that is dropped.

### Roles: no `agent` role

`users.role` stays `customer | vendor | admin`. Agent rights come from an active `delivery_agents` row whose `user_id` is the caller, checked per request. A role would duplicate that fact and could disagree with it (an agent set `inactive` keeps a stale role). No shared change is needed.

### Valkey

All keys on `valkey-state`; verified with `valkey-cli` and GLIDE 2.6.0 against Valkey 9.2.0.

| Key | Command | Reply (verified) |
|-----|---------|------------------|
| `geo:warehouses:<CC>` (one set per country; the Hyderabad rows are demo data) | `GEOADD geo:warehouses:IN 78.4347 17.4156 HYD-WH-01 78.3772 17.4435 HYD-WH-02 78.4867 17.3850 HYD-WH-03 72.8777 19.0760 BOM-WH-01` | `4` |
| | `GEOADD geo:warehouses:DE 13.4050 52.5200 BER-WH-01 11.5820 48.1351 MUC-WH-01`, `GEOADD geo:warehouses:JP 139.6917 35.6895 TYO-WH-01 135.5023 34.6937 OSA-WH-01` | `2`, `2` |
| | `GEOSEARCH geo:warehouses:IN FROMLONLAT 78.4100 17.4300 BYRADIUS 15 km ASC COUNT 3 WITHDIST` | `HYD-WH-01 3.0718`, `HYD-WH-02 3.7905`, `HYD-WH-03 9.5561` |
| | `GEOSEARCH geo:warehouses:<CC> FROMLONLAT <drop> BYRADIUS 20000 km ASC COUNT 1 WITHDIST` (delivery creation; 20000 km means "anywhere in this country's set") | Hyderabad drop in `IN`: `HYD-WH-01 3.0718`; Berlin drop (13.4132, 52.5219) in `DE`: `BER-WH-01 0.5937`; Tokyo drop (139.7016, 35.6580) in `JP`: `TYO-WH-01 3.6161` |
| | The same Hyderabad drop searched in `geo:warehouses:DE` | `BER-WH-01 6797.9237`: the set of another country answers with a far warehouse, so the code must pick the set from the **address country**, never from the coordinates, and the 50 km alert would fire |
| | `GEOSEARCH geo:warehouses:FR ...` when France has no warehouse (the key does not exist) | empty: not serviceable |
| `geo:agents` | `GEOADD geo:agents 78.4100 17.4300 agent_raj_001 78.4500 17.4200 agent_kumar_002` | `2` |
| | `GEOSEARCH geo:agents FROMLONLAT 78.4347 17.4156 BYRADIUS 5 km ASC COUNT 20 WITHDIST` | `agent_kumar_002 1.6956`, `agent_raj_001 3.0719` |
| | `GEOPOS geo:agents agent_raj_001` | `78.4100005030632019 17.43000118067023863` (52-bit precision) |
| `agents:online` | `HSETEX agents:online EX 30 FIELDS 1 agent_raj_001 <tsMs>` | `1`; `HTTL agents:online FIELDS 1 agent_raj_001` gives `30` |
| | `HMGET agents:online agent_raj_001 agent_kumar_002` | `<tsMs>`, nil (offline) |
| `geo:drops` | `GEOADD geo:drops 78.4347 17.4156 drop:DEL-HYD-98765` then `GEOHASH geo:drops drop:DEL-HYD-98765` | `1`, `tepg0f6mhy0` |
| | `ZREM geo:drops drop:DEL-HYD-98765` | `1`; removing the last member deletes the key |
| `delivery_zones` | `PHSET delivery_zones tepg FIELDS 3 zone HYD-METRO slaMinutes 120 country IN`, `PHSET delivery_zones tepg0 FIELDS 3 zone HYD-BANJARA slaMinutes 30 country IN` (demo data) | `OK` |
| | `PHPREFIXES delivery_zones tepg0f6mhy0 COUNT 1 WITHVALUES` | `tepg0 zone HYD-BANJARA slaMinutes 30 country IN`: prefixes come **longest first** (`COMMAND DOCS`: "from longest to shortest"), so `COUNT 1` is the most specific zone |
| | `PHPREFIXES delivery_zones tepgz00000 COUNT 1 WITHVALUES` | `tepg zone HYD-METRO slaMinutes 120 country IN` |
| | `PHSET delivery_zones u33d FIELDS 3 zone BER-MITTE slaMinutes 90 country DE`, `PHSET delivery_zones xn76 FIELDS 3 zone TYO-CENTRAL slaMinutes 120 country JP` | `OK`; `PHPREFIXES delivery_zones u33dc1r4np0 COUNT 1 WITHVALUES` (Berlin, Valkey `GEOHASH` of 13.4132, 52.5219) gives `u33d ... country DE`; Tokyo `xn76fgrdgh0` gives `xn76 ... country JP` |
| | `PHPREFIXES delivery_zones u000000000 COUNT 1 WITHVALUES` | empty: not serviceable |
| | Rebuild: `PHSET delivery_zones:new ...` for every row, then `RENAME delivery_zones:new delivery_zones` | `OK`; `TYPE delivery_zones` is `pathhash` |
| `delivery_track:<trackingId>` | `XADD delivery_track:<t> MAXLEN ~ 10000 * kind location lat 17.425 lng 78.415 eta 2025-05-22T11:25:00Z` | entry ID |
| | `XADD ... * kind status status picked_up` | entry ID |
| | `XRANGE delivery_track:<t> (<lastEventId> + COUNT 100` (replay, exclusive start) | entries after the given ID |
| | `XREVRANGE delivery_track:<t> + - COUNT 1` | latest entry |
| | `EXPIRE delivery_track:<t> 604800 NX` after archiving | `1`, then `0` on a second run (TTL already set) |
| `delivery:<trackingId>` | Projector: `project_delivery.lua` (below) | `1` applied, `0` stale |
| | Ping: `JSON.SET delivery:<t> $.currentLocation '{"lat":..,"lng":..,"at":".."}'` and `JSON.SET delivery:<t> $.estimatedArrival '"2025-05-22T11:25:00Z"'` | `OK`; on a missing key the reply is the error `A new Valkey key's path must be root` and nothing is created |
| Channel `delivery:location:<trackingId>` | GLIDE `client.publish(message, channel)` | number of receivers |

Geohash probe for `check-serviceability`, so no stray member is left behind (`features/delivery/scripts/geohash_probe.lua`, verified through GLIDE `Script` + `invoke_script`: returns `tepg0f6mhy0` and `EXISTS geo:drops` is `0` afterwards; latitude 86 is refused by Valkey with `invalid longitude,latitude pair`):

```lua
-- KEYS[1] = geo:drops, ARGV[1] = lng, ARGV[2] = lat, ARGV[3] = probe member ('probe:<uuid>')
server.call('GEOADD', KEYS[1], ARGV[1], ARGV[2], ARGV[3])
local h = server.call('GEOHASH', KEYS[1], ARGV[3])
server.call('ZREM', KEYS[1], ARGV[3])
return h[1]
```

Read model projection. Pings write `currentLocation` and `estimatedArrival` directly, which PostgreSQL does not hold. The platform's `project_json.lua` replaces the whole document and would erase them, so deliveries use a variant that merges (`features/delivery/scripts/project_delivery.lua`, verified: after a ping and a version-2 projection, `currentLocation` survives and `history` is replaced; a version-1 event returns `0`):

```lua
-- KEYS[1] = delivery:<trackingId>, ARGV[1] = row version, ARGV[2] = JSON document from PostgreSQL (contains "version")
local cur = server.call('JSON.GET', KEYS[1], '$.version')
if cur then
  local arr = cjson.decode(cur)
  if arr[1] ~= nil and tonumber(arr[1]) >= tonumber(ARGV[1]) then
    return 0
  end
  server.call('JSON.MERGE', KEYS[1], '$', ARGV[2])
  return 1
end
server.call('JSON.SET', KEYS[1], '$', ARGV[2])
return 1
```

`JSON.MERGE` follows RFC 7396: arrays (`history`) are replaced whole, fields absent from the PostgreSQL document are kept.

`delivery:<trackingId>` document (the API strips `access` before returning it):

```json
{
  "trackingId": "DEL-HYD-04817263",
  "orderId": "order:0192d4e8-5e6f-7c8d-8a0b-2c3d4e5f6a7b",
  "agentId": "agent_raj_001",
  "status": "in_transit",
  "zone": "HYD-BANJARA",
  "country": "IN",
  "pickupLocation": {"lat": 17.4156, "lng": 78.4347, "warehouse": "HYD-WH-01"},
  "dropLocation": {"lat": 17.4300, "lng": 78.4100},
  "currentLocation": {"lat": 17.4200, "lng": 78.4200, "at": "2025-05-22T10:20:00Z"},
  "estimatedArrival": "2025-05-22T10:41:00Z",
  "history": [
    {"status": "created", "timestamp": "2025-05-22T09:17:00Z"},
    {"status": "assigned", "timestamp": "2025-05-22T09:18:00Z"},
    {"status": "picked_up", "timestamp": "2025-05-22T10:00:00Z", "lat": 17.4156, "lng": 78.4347}
  ],
  "access": {"ownerUserId": "user:0192d4e0-...", "agentUserId": "user:0192d4e0-..."},
  "version": 4
}
```

`dropLocation` is the order's shipping point. It is shown only to the owner, the assigned agent and admins (section 7). The document has no recipient name, phone or address lines: the agent app gets them from PostgreSQL through `GET /api/delivery/:trackingId` and `/assigned` (section 4), so they never sit in Valkey, streams, Pub/Sub or events. Timestamps are UTC (`...Z`).

Cluster note: the ping batch touches `geo:agents`, `agents:online`, `delivery_track:<t>` and `delivery:<t>`, but as a non-atomic batch of single-key commands, so it works in cluster mode without hash tags.

### ETA

```python
import math

EARTH_RADIUS_KM = 6372.797560856  # the radius Valkey's GEODIST uses


def distance_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dlat, dlng = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dlat / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlng / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(math.sqrt(a))


def eta_seconds(distance_km: float, speed_kmh: float = 20.0, handling_s: int = 300) -> int:
    return math.ceil(distance_km / speed_kmh * 3600) + handling_s
```

Kilometres are the only distance unit in code, Valkey calls and API fields (`distanceKm`); showing miles is the client's job. The speed setting stays `DELIVERY_AVG_SPEED_KMH`, which is a demo default for a city and should be set per deployment.

Verified: on 2000 random point pairs around Hyderabad, the haversine on the `GEOPOS` coordinates differed from `GEODIST ... m` by at most 0.00005 m (0.00000005 km). `HYD-WH-01` to `HYD-WH-02` is 6.8454 km in both. Agent `agent_raj_001` to `HYD-WH-01`: 3.0718 km, so `eta_seconds = 553 + 300 = 853` (re-run with the km code above: 853). Berlin warehouse to drop: 0.5938 km, Tokyo: 3.6160 km, from the same function (matching `GEOSEARCH ... WITHDIST` 0.5937 and 3.6161).

Distance by status: `assigned` measures agent to warehouse plus warehouse to drop, with two handling times (pickup and drop-off); `picked_up` and `in_transit` measure agent to drop, with one. Straight-line distance underestimates road distance; `shortcut: straight line at a constant speed, replace with a routing service when ETAs are judged too early`.

## 4. API

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/delivery/:trackingId` | session: order owner, assigned agent, or admin | | `200` delivery document (section 3), `access` removed. For the assigned agent (and only while the delivery is `assigned`, `picked_up` or `in_transit`) it also has `recipient: {"name", "phone", "line1", "line2", "city", "postalCode"}` read from PostgreSQL; the phone is E.164 or `null` | `404 delivery_not_found` (also for callers without access) |
| GET | `/api/delivery/:trackingId/track` | same | `Accept: text/event-stream`, optional `Last-Event-ID` | SSE: first `event: snapshot` (document), then `event: location` / `event: status` with `id: <streamEntryId>`; comment line every 15 s | `404 delivery_not_found` |
| POST | `/api/delivery/:trackingId/location` | session + CSRF (agent app); caller is the assigned agent | `{"lat": 17.425, "lng": 78.415, "accuracyM": 12}` | `202 {"eta": "2025-05-22T10:41:00Z", "distanceKm": 2.1}` | `400 invalid_location`, `404 delivery_not_found`, `409 delivery_not_active`, `429 rate_limit_exceeded` |
| POST | `/api/delivery/:trackingId/status` (added; HACKATHON has no status endpoint) | agent of the delivery, or admin | `{"status": "picked_up" \| "in_transit" \| "delivered" \| "failed", "lat": .., "lng": ..}` | `200` delivery document | `400 invalid_status`, `404 delivery_not_found`, `409 invalid_transition` |
| GET | `/api/delivery/assigned` (added, agent app) | session; caller has an active `delivery_agents` row | | `200 {"items": [delivery documents with recipient]}` | `403 not_an_agent` |
| GET | `/api/delivery/check-serviceability?country=<ISO>&lat=&lng=` or `?country=<ISO>&postal_code=<text>` | public (rate limited, feature 12) | `country` an enabled country; with `postal_code` and no coordinates the answer is country-level (`precise: false`); `lat` in [-85.05112878, 85.05112878], `lng` in [-180, 180] | `200 {"serviceable": true, "zone": "HYD-BANJARA", "slaMinutes": 30}` or `{"serviceable": false, "reason": "country_not_supported" \| "no_location" \| "no_zone" \| "zone_in_other_country" \| "no_warehouse" \| "invalid_postal_code"}` | `400 invalid_location` (bounds), `400 invalid_country`, `400 missing_location` (neither coordinates nor `postal_code`) |
| GET | `/api/delivery/eta?from=<lat>,<lng>&to=<lat>,<lng>` | session | | `200 {"distanceKm": 3.07, "minutes": 15, "speedKmh": 20}` (`minutes = ceil(eta_seconds / 60)` with one handling time) | `400 invalid_location` |

Location bounds: Valkey refuses latitudes beyond ±85.05112878 (verified at 86), so the API validates first and returns `400` instead of a Valkey error. A ping farther than 200 km from both the warehouse and the drop is refused as `400 invalid_location` (a broken GPS fix).

## 5. Flows

### 5.1 Zones, warehouses and serviceability

`flask delivery sync-geo` (run at deploy and by the admin endpoints that edit warehouses or zones) rebuilds, for every country in `countries`, `geo:warehouses:<CC>` from the `warehouses` of that country, and `delivery_zones` from every zone row (with its `country`). Each is built into a `:new` key (`geo:warehouses:<CC>:new`, `delivery_zones:new`) and `RENAME`d over the live key; a country with no warehouse gets its live key deleted. Readers never see a half-built set, and deleted rows disappear. Zone prefixes longer than 7 characters (a cell of about 153 x 153 m) are rejected by the zone admin validation (see "Changes from HACKATHON.md"). Warehouses and zones change rarely, so they are not outbox aggregates; the rename keys are short-lived (`geo:warehouses:new`, `delivery_zones:new`) and should be added to the registry as such (conventions section 6 lists `geo:warehouses`; this feature replaces it by `geo:warehouses:<CC>`, see the report to the lead).

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as api
  participant V as valkey-state
  B->>A: GET /api/delivery/check-serviceability?country=IN&lat=17.4156&lng=78.4347
  A->>A: validate country and bounds
  A->>V: EVALSHA geohash_probe KEYS geo:drops ARGV lng lat probe-uuid
  V-->>A: tepg0f6mhy0
  A->>V: PHPREFIXES delivery_zones tepg0f6mhy0 COUNT 1 WITHVALUES
  V-->>A: tepg0 zone HYD-BANJARA slaMinutes 30 country IN
  A->>A: zone country must equal the address country
  A->>V: GEOSEARCH geo:warehouses:IN FROMLONLAT lng lat BYRADIUS 20000 km ASC COUNT 1 WITHDIST
  V-->>A: HYD-WH-01 0.0 km
  A-->>B: 200 serviceable true, zone HYD-BANJARA, slaMinutes 30
```

`serviceability(country, postal_code=None, lat=None, lng=None)` is one function used by this endpoint, by checkout start (feature 10, which passes the address coordinates) and by feature 14's `check_availability` tool (which has only a country and a postal code). With coordinates it gives the exact answer below. With only `country` and `postal_code` it gives a **country-level answer** with `"precise": false`: zones are geohash prefixes and a postal code has no coordinates, so it can say whether the country is served at all, not whether that street is inside a zone. It returns `serviceable: false` with the first failing reason, in this order: `country_not_supported` (country not enabled), `no_location` (the address has no coordinates, which last mile needs), `no_zone` (no prefix matches), `zone_in_other_country` (the zone's `country` differs from the address country, for example a border address or a wrong country field), `no_warehouse` (no warehouse in that country). Checkout maps any `false` to `422 address_not_serviceable` with `details.reason`.

**Country-level check (no coordinates).** Reasons, in order: `country_not_supported` (not enabled), `invalid_postal_code` (`postal_code` does not match `countries.postal_code_regex`, when the country has one), `no_zone` (the country has no `delivery_zones` row: not a member of `delivery:zone_countries`), `no_warehouse` (`geo:warehouses:<CC>` does not exist). Otherwise `{"serviceable": true, "precise": false}`. `flask delivery sync-geo` writes `delivery:zone_countries`, a Set of country codes that have at least one zone, together with the zone Path Hash (built as `delivery:zone_countries:new` and `RENAME`d like the other build targets; registry row needed, see the report). The two checks run in one non-atomic batch (`SISMEMBER`, `EXISTS`). Verified through GLIDE 2.6.0 against Valkey 9.2.0 with IN, DE and FR warehouses and zones for IN and DE only:

| Input (country, postal code) | Result |
|------------------------------|--------|
| IN 500034 | `serviceable: true, precise: false` |
| IN 5000 | `invalid_postal_code` |
| DE 10117 | `serviceable: true, precise: false` |
| FR 75001 (warehouse, no zone) | `no_zone` |
| JP 100-0001 (nothing loaded) | `no_zone` |
| GB SW1A 1AA (not enabled) | `country_not_supported` |

A country-level `true` is a hint for the shopper (the tool tells the agent "we deliver in this country, the exact address is checked at checkout"). Checkout start still runs the coordinate check and can answer `422 address_not_serviceable`.

Verified through GLIDE 2.6.0 against Valkey 9.2.0 with the Hyderabad, Berlin and Tokyo rows above loaded:

| Input (country, lat, lng) | Result |
|---------------------------|--------|
| IN 17.4156 78.4347 | serviceable, zone `HYD-BANJARA`, SLA 30, warehouse `HYD-WH-01` |
| DE 52.5219 13.4132 | serviceable, zone `BER-MITTE`, SLA 90, warehouse `BER-WH-01` (0.59 km) |
| JP 35.6580 139.7016 | serviceable, zone `TYO-CENTRAL`, SLA 120, warehouse `TYO-WH-01` (3.62 km) |
| DE 17.4156 78.4347 (Hyderabad coordinates, German address) | `zone_in_other_country` |
| FR 48.85 2.35 with no zone and no warehouse | `no_zone`; with a zone `PAR-CENTRE` loaded but no warehouse: `no_warehouse` |
| GB 51.5 -0.12 (country not enabled) | `country_not_supported` |
| IN with no coordinates | `no_location` |
| IN latitude 86 | `invalid_location` (before Valkey) |

`EXISTS geo:drops` was `0` after every call: the probe leaves nothing behind.

### 5.2 Delivery creation and assignment

```mermaid
sequenceDiagram
  autonumber
  participant C as delivery consumer (projector process)
  participant V as valkey-state
  participant P as PostgreSQL
  participant J as jobs worker
  C->>V: XREADGROUP GROUP delivery ... STREAMS events:order (order.confirmed)
  C->>P: SELECT shipping_country and shipping_address lat lng FROM orders
  C->>V: GEOSEARCH geo:warehouses:CC FROMLONLAT drop BYRADIUS 20000 km ASC COUNT 1 WITHDIST
  C->>V: geohash_probe then PHPREFIXES delivery_zones for zone and slaMinutes
  C->>P: INSERT deliveries ON CONFLICT (order_id) DO NOTHING, delivery_events, outbox delivery.created
  C->>V: XADD jobs:delivery-assign deliveryId
  C->>V: XACKDEL events:order delivery ACKED IDS 1 entryId
  J->>V: GEOSEARCH geo:agents FROMLONLAT warehouse BYRADIUS 5 km ASC COUNT 20 WITHDIST
  J->>V: HMGET agents:online candidate codes
  loop online candidates, nearest first
    J->>P: BEGIN, SELECT agent FOR UPDATE, count active deliveries
    alt agent free
      J->>P: UPDATE deliveries SET agent, assigned WHERE status created, delivery_events, outbox, COMMIT
    else busy
      J->>P: ROLLBACK, try the next candidate
    end
  end
  J->>V: no free agent: ZADD jobs:delayed now+60s (retry), alert after 10 tries
```

Checkout start already rejected unserviceable addresses with `422 address_not_serviceable` (feature 10), so every confirmed order has a drop inside a zone of its own country and that country had a warehouse at that moment. Delivery creation takes the nearest warehouse **in the order's `shipping_country`** (the set `geo:warehouses:<CC>`; the radius of 20000 km only means "the whole set") and never creates a `failed` delivery for a missing warehouse. This **replaces the earlier rule "nearest warehouse worldwide with no radius limit"**, which could have picked a warehouse in another country. When the nearest warehouse is more than 50 km away, the consumer still creates the delivery and raises the alert `ops.delivery_far_warehouse`, because the zone table and the warehouse list disagree (a country with one warehouse and a large zone is the usual cause). An empty result means the country's set was never synced or its last warehouse was removed after checkout: the consumer leaves the entry pending (it is reclaimed and retried, 00-platform) and raises `ops.delivery_no_warehouse`.

Consumer groups on the delivery streams (00-platform section 3, all created by `flask streams init` in the pre-deploy Job, never by the processes):

| Stream | Group | Process | What it does here |
|--------|-------|---------|-------------------|
| `events:order` | `delivery` | projector | creates the delivery on `order.confirmed` (above) |
| `events:delivery` | `projector` | projector | writes `delivery:<trackingId>` with `project_delivery.lua`, runs `GEOADD geo:drops <lng> <lat> drop:<trackingId>` while the delivery is active and `ZREM` when it ends |
| `events:delivery` | `notify` | jobs | 00-platform notification consumer: turns `delivery.status_changed` into a `notifications` row and `notifications:<userId>` entry |

The projector sends no notifications.

### 5.3 Location ping

```mermaid
sequenceDiagram
  autonumber
  participant G as agent app
  participant A as api
  participant P as PostgreSQL
  participant V as valkey-state
  participant RT as realtime
  participant B as shopper browser
  G->>A: POST /api/delivery/DEL-HYD-1/location lat lng (every 10 s)
  A->>A: validate bounds
  A->>P: SELECT delivery JOIN agent WHERE tracking code and agent user is caller and active
  alt no row
    A-->>G: 404 delivery_not_found
  end
  A->>A: distance and ETA (haversine, speed, handling)
  A->>V: batch, GEOADD geo:agents, HSETEX agents:online EX 30, XADD delivery_track, JSON.SET currentLocation, JSON.SET estimatedArrival
  A->>V: PUBLISH delivery:location:DEL-HYD-1 with entry id, lat, lng, eta
  A-->>G: 202 eta, distanceKm
  V-->>RT: message on delivery:location:DEL-HYD-1
  RT-->>B: id entryId, event location, data lat lng eta
```

The batch is a GLIDE `Batch(is_atomic=False)` sent with `raise_on_error=False` (verified: replies `[0, 1, b'<entryId>', 'OK', 'OK']`; for a missing read model the two `JSON.SET` replies are errors and the other three still apply). The `PUBLISH` needs the entry ID from `XADD`, so it is a second round trip. Pub/Sub only signals; the stream holds the data, as in 00-platform notifications.

The PostgreSQL authorization query costs one indexed lookup per ping. At 100 agents pinging every 10 s that is 10 queries per second.

### 5.4 Live tracking over SSE

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant RT as realtime
  participant V as valkey-state
  B->>RT: GET /api/delivery/DEL-HYD-1/track (cookie, Last-Event-ID optional)
  RT->>V: JSON.GET delivery:DEL-HYD-1 (access check on access.ownerUserId, agentUserId, or admin)
  RT->>V: subscribe delivery:location:DEL-HYD-1 on the realtime GLIDE pubsub client
  alt Last-Event-ID present
    RT->>V: XRANGE delivery_track:DEL-HYD-1 (lastEventId + COUNT 100
    RT-->>B: replayed location and status events
  else first connection
    RT-->>B: event snapshot with the delivery document
  end
  V-->>RT: message with entry id
  RT-->>B: id entryId, event location or status
  RT-->>B: comment line every 15 s
  B->>RT: disconnect
  RT->>V: unsubscribe when no connection follows this delivery
```

Routing: `/track` must reach the realtime process, not `api` (whose threads would be held by long-lived streams and which has no Pub/Sub client). Traefik sends the path regex `^/api/delivery/[^/]+/track$` to the realtime Service, next to `/api/stream/*`; CloudFront has a behaviour `/api/delivery/*/track` with the same settings as `/api/stream/*` (00-platform section 3, ci-cd.md). Only the realtime process registers the `/track` route (`SHOP_ROUTES=realtime`); `api` does not. The deploy smoke test `test_delivery_track_routes_to_realtime` (a step of `scripts/smoke.sh`) signs in as the smoke user and calls `GET /api/delivery/DEL-XXX-00000000/track` through the public URL. It expects `404` with error `delivery_not_found`, which only the realtime route returns; a request routed to `api` gets the generic unmatched-route `404` instead. The integration suite also opens a real stream through Traefik and expects `event: snapshot` first.

The realtime process keeps one Pub/Sub client with a dispatcher that puts each message on the queue of every connection following that tracking ID (00-platform). Subscribe happens before the replay read, so an event published between the two is delivered twice rather than lost; the browser drops events whose ID is not greater than the last one it saw. A `delivered` or `failed` status event ends the stream with `event: end`.

### 5.5 Status change

The agent app calls `POST /api/delivery/:trackingId/status`. One PostgreSQL transaction runs the conditional `UPDATE`, inserts `delivery_events`, moves the order (`picked_up` makes it `shipped`, `delivered` makes it `delivered`; `failed` leaves it as it is and raises `DeliveryFailed`) and writes outbox rows for both aggregates (`delivery.status_changed`, and `order.shipped` / `order.delivered` when the order moved). Verified on PostgreSQL 18 with `schema.sql`: create, assign, `picked_up` (order `shipped`) and `failed` left the order `shipped`, with one `delivery.status_changed` row per arrow. After the commit the API appends `kind status` to `delivery_track:<trackingId>` and publishes, so SSE shows the change at once; the projector updates the read model `history` a moment later.

### 5.6 Archive

```mermaid
flowchart TD
  S[delivery-archive CronJob, every 5 min] --> Q[SELECT deliveries delivered or failed in the last day]
  Q --> T{"TTL of delivery_track key is -1?"}
  T -- "no (archived or gone)" --> N[skip]
  T -- yes --> R[XRANGE in pages of 1000 entries, kind location only]
  R --> I[INSERT delivery_locations ON CONFLICT DO NOTHING]
  I --> M{more pages?}
  M -- yes --> R
  M -- no --> E[EXPIRE delivery_track key 604800 NX]
  E --> Z[ZREM geo:drops drop member]
```

Idempotent end to end: a crash before `EXPIRE` makes the next run copy the same entries again, and `ON CONFLICT DO NOTHING` drops the duplicates. `GET /api/delivery/:trackingId/history` is not offered; admins read `delivery_locations` through feature 08's reporting or SQL.

## 6. Consistency, concurrency and failure modes

| Failure or race | Effect | Handling |
|-----------------|--------|----------|
| `order.confirmed` delivered twice | One delivery | `ON CONFLICT (order_id) DO NOTHING` |
| Two deliveries pick the same agent | One assignment | Agent row `FOR UPDATE`, then the active-delivery count |
| Agent stops pinging | Disappears from `agents:online` after 30 s; its last position stays in `geo:agents` | Assignment filters by `agents:online` |
| Duplicate or reordered status call | | Conditional `UPDATE` returns no row: `409 invalid_transition`; a repeat of the current status returns `200` unchanged |
| Ping arrives before the read model exists | `JSON.SET` errors, other writes apply | Projector creates the document within about a second; the next ping fills `currentLocation` |
| Projector rewrites the document | Live fields kept | `project_delivery.lua` merges |
| Realtime pod restarts | SSE connections drop | Browsers reconnect with `Last-Event-ID`; replay from the stream |
| Missed Pub/Sub message | | Stream replay on reconnect; Pub/Sub is only a signal |
| `valkey-state` loses the last second (AOF `everysec`) | A few pings lost | Acceptable; status history is in PostgreSQL |
| Stream trimmed by `MAXLEN ~ 10000` | Pings older than about 27 h of a single delivery lost | Deliveries longer than a day are out of scope; alert when a stream reaches 9000 entries |
| PostgreSQL down | Pings refused (authorization needs it), tracking keeps showing the last state | `503 dependency_unavailable` to the agent app, which retries the latest position only |
| Archive CronJob down | Streams stay without TTL | Next run catches up (1 day window, widened by `--since` for manual runs) |

## 7. Security

- Who can see a delivery: the order owner, the assigned agent, or an admin. Tracking codes look guessable (`DEL-HYD-04817263`) and are not treated as secrets; every read checks the session against `access` (Valkey) or the PostgreSQL join. Callers without access get `404` so codes can't be enumerated.
- Who can move a delivery: only the assigned active agent, checked in PostgreSQL on every ping and status call. Admins can set status (support cases) but not post pings.
- `check-serviceability` is public and reveals only zone code and SLA; it writes nothing that outlives the Lua call. Rate limited (feature 12, anonymous rule).
- The drop point is a customer's location: it lives in PostgreSQL, in `geo:drops` only while the delivery is active, and in the read model guarded as above. Logs record tracking codes and zone codes, never coordinates (`lat` and `lng` are in `REDACT_FIELDS`, feature 09).
- **Recipient name and phone** (personal data, E.164 phone) reach the agent only through the delivery record: `GET /api/delivery/:trackingId` and `/assigned` run the recipient query from section 3 in PostgreSQL for the assigned, active agent and only while the delivery is `assigned`, `picked_up` or `in_transit`. After `delivered` or `failed` the same request returns no recipient. The values are not in `delivery:<trackingId>`, `delivery_track:<trackingId>`, Pub/Sub messages, `events:delivery` payloads, notifications, metrics labels, span attributes or log lines; `recipientName`, `phone`, `line1`, `line2`, `postalCode` and `recipient` are in `REDACT_FIELDS` (feature 09), and the response is `Cache-Control: no-store`. The `pii-purge` job (17/08) later nulls the address snapshot with the order.
- Valkey ACL: covered by the `app-api`, `app-realtime`, `app-projector` and `app-worker` roles in 00-platform section 7 (the only role definition); this feature needs keys `geo:warehouses`, `geo:warehouses:new`, `geo:agents`, `geo:drops`, `agents:online`, `delivery_zones`, `delivery_zones:new`, `delivery_track:*`, `delivery:*`, `jobs:delivery-assign`, `jobs:delayed`, `events:order`, `events:delivery`, and the channel `delivery:location:*`.

## 8. Observability

- Metrics: `delivery_serviceability_total{result="serviceable|country_not_supported|no_location|no_zone|zone_in_other_country|no_warehouse"}`, `delivery_pings_total{result}`, `delivery_ping_duration_seconds`, `delivery_assign_attempts_total{result="assigned|no_agent|busy"}`, `deliveries_active` (gauge from PG), `agents_online` (gauge, `HLEN agents:online`, which skips expired fields), `delivery_eta_error_seconds` (histogram of `delivered_at - first ETA`), `delivery_archive_rows_total`, `sse_delivery_connections` (gauge).
- Log events: `delivery.created`, `delivery.assigned`, `delivery.status_changed`, `delivery.no_agent`, `delivery.archived`; fields are tracking code, zone code and country, never recipient, phone, address lines or coordinates.
- Spans: `delivery.ping` (children: `pg authorize`, `valkey batch`, `valkey PUBLISH`), `delivery.assign`.

## 9. Test plan (TDD)

1. Unit: `distance_km` against known values (`HYD-WH-01` to `HYD-WH-02` 6.8456 km on the exact coordinates (GEODIST says 6.8454 after 52-bit rounding), Berlin warehouse to drop 0.5938 km); `eta_seconds(3.07185) == 853`; hypothesis: ETA grows with distance; the API field is `distanceKm`.
2. Unit: tracking code format `^DEL-[A-Z]{3}-[0-9]{8}$`; city from warehouse code.
3. Unit: status transition table (every allowed and refused pair).
4. Integration (Valkey): `geohash_probe` returns `tepg0f6mhy0` for (17.4156, 78.4347) and leaves no member; out-of-range latitude is a `400` before Valkey.
4a. Integration: `test_serviceability_country_level_by_postal_code` (the six rows of the country-level table; `precise` is `false`; `invalid_postal_code` uses `countries.postal_code_regex`) and `test_sync_geo_writes_zone_countries`.
5. Integration: `test_serviceability_longest_prefix` (`tepg` and `tepg0` loaded: returns `HYD-BANJARA`; `u000000000` is not serviceable); `test_serviceability_in_three_countries` (the Hyderabad, Berlin `u33d` and Tokyo `xn76` rows of section 5.1 in one run); `test_zone_of_other_country_is_not_serviceable` (`DE` address with Hyderabad coordinates); `test_country_without_warehouse_is_not_serviceable` (zone `u09t` for `FR`, no `geo:warehouses:FR`: `no_warehouse`); `test_address_without_location_is_not_serviceable`; `test_disabled_country_is_not_serviceable`.
6. Integration: `test_geo_sync_loads_warehouses` (one set per country) and `test_sync_removes_deleted_zone_and_empty_country` (rename swap; a country whose last warehouse was deleted loses its key).
7. Integration: `test_nearest_warehouse_is_selected` with the three Hyderabad demo warehouses, `test_warehouse_never_crosses_country` (a German order never takes the closer-in-km Indian set, and an Indian order never takes `BER-WH-01`) and `test_delivery_warehouse_country_equals_order_country` (the operations query returns no rows).
8. Integration: `test_delivery_created_once_per_order` (event delivered twice).
9. Concurrency: `test_two_deliveries_do_not_share_an_agent`.
10. Integration: `test_assigns_nearest_online_free_agent` (nearest offline agent skipped, busy agent skipped); `test_no_agent_schedules_retry`.
11. Integration: `test_agent_goes_offline_after_30_s` (field TTL).
12. Integration: `test_ping_updates_geo_stream_read_model_and_publishes`; `test_ping_by_other_agent_is_404`; `test_ping_for_delivered_delivery_is_409`.
13. Integration: `test_projection_keeps_live_location` (`project_delivery.lua`).
14. Integration: `test_eta_updates_as_agent_moves` (two pings closer to the drop give an earlier ETA).
15. Integration: `test_status_change_moves_order` (`picked_up` makes the order `shipped`, `delivered` makes it `delivered`, repeats are `409` or no-ops).
16. Integration (realtime): `test_sse_receives_ping_within_500_ms`, `test_sse_replays_after_reconnect`, `test_sse_denies_other_user` (`404`), `test_sse_ends_after_delivered`.
17. Integration: `test_archive_is_idempotent_and_complete` (archive twice, all pings once, TTL 604800 set, drop member removed).
18. Integration: `test_checkout_rejects_unserviceable_address` (with feature 10).
19. Contract: every route in section 4.
20. Smoke (deploy): `test_delivery_track_routes_to_realtime` (section 5.4).
21. Integration: `test_far_warehouse_is_used_and_alerts` (only the Mumbai demo warehouse loaded in `IN`: the Hyderabad delivery is created from it and `ops.delivery_far_warehouse` fires); `test_failed_delivery_leaves_order_shipped` (order stays `shipped`, `DeliveryFailed` alert); `test_status_change_emits_status_changed_event` (payload `trackingId`, `orderId`, `userId`, `status`).
22. Integration: `test_agent_sees_recipient_only_while_delivery_is_active` (name and E.164 phone returned while `assigned`, absent after `delivered`; another agent and the owner get no `recipient`) and `test_recipient_never_in_valkey_events_or_logs` (after a full delivery, scan `delivery:*`, `delivery_track:*`, `events:delivery`, the outbox payloads and captured log output for the recipient name and phone: no hits).
23. Unit: ETA and timestamps are UTC (`estimatedArrival` ends with `Z`; no local time anywhere) and distances are kilometres in every response field.

## 10. Issue breakdown

- [`11-delivery/01-zones-warehouses-serviceability`](../../issues/11-delivery/01-zones-warehouses-serviceability.md)
- [`11-delivery/02-delivery-creation-and-assignment`](../../issues/11-delivery/02-delivery-creation-and-assignment.md)
- [`11-delivery/03-location-pings-and-eta`](../../issues/11-delivery/03-location-pings-and-eta.md)
- [`11-delivery/04-status-changes-and-read-model`](../../issues/11-delivery/04-status-changes-and-read-model.md)
- [`11-delivery/05-sse-tracking`](../../issues/11-delivery/05-sse-tracking.md)
- [`11-delivery/06-location-archive`](../../issues/11-delivery/06-location-archive.md)

## 11. Open questions

- Zones are hand-maintained geohash prefixes per country. Loading them for a new country needs a list of city or postcode areas; v1 has none beyond the demo rows. Recommendation: an admin tool that takes a polygon and writes the covering 5 to 6 character prefixes (backlog).
- `DELIVERY_AVG_SPEED_KMH` (default 20) is one number for every country. Recommendation: a per-zone speed column when a second country goes live.
- Should deliveries ship from the product's `inventory.warehouse_id` instead of the warehouse nearest the customer? The HACKATHON acceptance asks for the nearest warehouse, which v1 follows; real stock location would need multi-warehouse inventory.
