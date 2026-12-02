# ADR 0013: UUIDv7 keys, `domain:uuidv7` API IDs, integer money, UTC

> **Money and tax are superseded by [ADR 0016](0016-global-commerce.md)**: amounts are integers in the minor unit of a currency, shown with the currency code, and tax is destination based. The ID and time decisions below stand.

- Status: accepted
- Date: 2026-11-30

## Context

HACKATHON.md fixes the API ID format (`domain:uuidv7`) and the JSON contracts. It is ambiguous about money units: product `price.amount` is `89999` and the price index comment says "score = price in paise" with `8999900`. The shipped catalog (408 products, prices 99 to 85,699) and the frontend formatter (`Intl.NumberFormat('en-IN', {currency: 'INR', maximumFractionDigits: 0})`) use whole rupees. The HACKATHON order example adds tax on top, while the frontend says prices include GST.

## Decision

- PostgreSQL keys: `uuid DEFAULT uuidv7()` (PostgreSQL 18). The `domain:` prefix exists only in the API and in Valkey keys; `shop.ids` converts and validates (version 7 only).
- Money: integer **minor units plus a currency code** everywhere (ADR 0016). Percentage discounts round down. Formulas in conventions section 5.
- Time: `timestamptz` in PostgreSQL, ISO 8601 UTC in the API, Unix seconds in `...Ts` fields used by Valkey Search; bucket keys in UTC.

## Alternatives considered

| Option | Why not |
|--------|---------|
| Whole rupees (the first choice, now superseded) | Correct only for one currency; wrong for yen (no decimals), dinar (3 decimals) and every currency with cents (ADR 0016). |
| `numeric(12,2)` | Floats-in-disguise in JSON clients; integer arithmetic is simpler and exact. |
| Storing `product:<uuid>` strings in PostgreSQL | Wastes space, breaks `uuid` typing and `uuidv7()` defaults. |

## Consequences

- Teams following HACKATHON.md literally may add tax on top or use whole rupees; the order contract in this repo has a `tax` object with `inclusive`, `amount`, `rateBps`, and every amount is `{amount, currency}` in minor units (documented in [10-checkout](../features/10-checkout.md) and ADR 0016).

```mermaid
flowchart LR
  PGID["PostgreSQL id uuid<br/>0192d4e6-2c4e-7a6b-..."] -->|to_api_id| APIID["API / Valkey<br/>product:0192d4e6-..."]
  APIID -->|parse_id: domain + version 7| PGID
  AMT["price_amount bigint = 89900 + currency INR"] --> JSON["price = {amount: 89900, currency: INR}"] --> UI["₹899.00"]
```
