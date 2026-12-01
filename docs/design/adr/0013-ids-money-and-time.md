# ADR 0013: UUIDv7 keys, `domain:uuidv7` API IDs, integer whole rupees, UTC

- Status: accepted
- Date: 2026-11-30

## Context

HACKATHON.md fixes the API ID format (`domain:uuidv7`) and the JSON contracts. It is ambiguous about money units: product `price.amount` is `89999` and the price index comment says "score = price in paise" with `8999900`. The shipped catalog (408 products, prices 99 to 85,699) and the frontend formatter (`Intl.NumberFormat('en-IN', {currency: 'INR', maximumFractionDigits: 0})`) use whole rupees. The HACKATHON order example adds tax on top, while the frontend says prices include GST.

## Decision

- PostgreSQL keys: `uuid DEFAULT uuidv7()` (PostgreSQL 18). The `domain:` prefix exists only in the API and in Valkey keys; `shop.ids` converts and validates (version 7 only).
- Money: integer **whole rupees** everywhere (PostgreSQL `bigint` `*_amount`, Valkey, API), matching the catalog and the frontend. Percentage discounts round down; GST is included; `tax_included = (total * 18 + 59) // 118`. Formulas in conventions section 5.
- Time: `timestamptz` in PostgreSQL, ISO 8601 UTC in the API, Unix seconds in `...Ts` fields used by Valkey Search; bucket keys in UTC.

## Alternatives considered

| Option | Why not |
|--------|---------|
| Paise (minor units) everywhere | The catalog, the frontend and the HACKATHON amounts would all change; INR retail prices here are whole rupees. If paise become necessary, the `_amount` columns migrate with `* 100` and the API gains a `minorUnits` field. |
| `numeric(12,2)` | Floats-in-disguise in JSON clients; integer arithmetic is simpler and exact. |
| Storing `product:<uuid>` strings in PostgreSQL | Wastes space, breaks `uuid` typing and `uuidv7()` defaults. |

## Consequences

- Teams following HACKATHON.md literally may add tax on top; the order contract in this repo has `taxIncluded` instead of `tax` (documented in [10-checkout](../features/10-checkout.md)).

```mermaid
flowchart LR
  PGID["PostgreSQL id uuid<br/>0192d4e6-2c4e-7a6b-..."] -->|to_api_id| APIID["API / Valkey<br/>product:0192d4e6-..."]
  APIID -->|parse_id: domain + version 7| PGID
  AMT["price_amount bigint = 899"] --> JSON["price.amount = 899"] --> UI["₹899"]
```
