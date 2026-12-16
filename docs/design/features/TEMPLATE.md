# NN. Feature name

> HACKATHON.md: Challenge N. Depends on: 00-platform, ...

## 1. Goal and scope

What the feature does for a shopper, vendor or operator. List what is out of scope.

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|

## 3. Data model

### PostgreSQL

Quote the tables from `docs/design/schema.sql` this feature reads or writes. New tables or columns go into `schema.sql` in the same PR.

### Valkey

Keys from the registry in `conventions.md` section 6, with the exact commands the backend sends and their replies.

## 4. API

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|

## 5. Flows

Mermaid sequence diagram per non-trivial flow.

## 6. Consistency, concurrency and failure modes

What happens when Valkey, PostgreSQL or a worker fails mid-flow; races and how they are closed.

## 7. Security

Authorization rules, input validation, abuse cases.

## 8. Observability

Metrics, log events, trace spans.

## 9. Test plan (TDD)

Tests in the order they should be written. Unit, integration, contract, concurrency.

## 10. Issue breakdown

Links to `docs/issues/NN-feature/*.md`.

## 11. Open questions
