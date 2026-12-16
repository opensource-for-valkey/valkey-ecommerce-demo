---
title: "[Recs] FalkorDB recommendation graph: graph consumer, idempotent MERGE writes, rebuild, people-like-you"
labels: [backend, feature:recommendations, falkordb, tdd]
milestone: "M5 Insights and AI"
depends_on: ["13-recommendations/04-personalized-feed", "00-platform/09-local-dev-stack", "10-checkout/03-payment-and-confirm", "17-global-commerce/08-export-and-delete"]
estimate: 5
start: 2027-06-07
due: 2027-06-11
---
## Context

`13-recommendations.md` section 3, ADR 0008. Separate FalkorDB service (`falkordb/falkordb:6.2.1-valkey`, unmodified, ClusterIP only, password from a Secret; SSPLv1 or AGPLv3, never loaded into the Valkey bundle). Graph `recs`: `(:User)-[:BOUGHT]->(:Product)-[:IN]->(:Category)` with `id` on every node, `orderId at qty` on `BOUGHT`, `categoryId` on `Product`, bare PostgreSQL UUIDs. Consumer group `graph` on `events:order` (created by `flask streams init` with ID `0`, runs in the `projector` process) runs `UPSERT_ORDER` (one `BOUGHT` edge per order, so a duplicate event creates nothing). The API runs `ALSO_BOUGHT` (always) and `PEOPLE_LIKE_YOU` (**only with `personalization` consent**) through `ro_query` with a 100 ms timeout and skips the source on error. `User` nodes are created only from `order.confirmed` events, so only signed-in buyers have one (the node holds just the user UUID). Account deletion (17-global-commerce/08-export-and-delete) calls `forget_user(user_id)` from this issue, which runs `MATCH (u:User {id: $uid}) DETACH DELETE u`, deletes `user_purchased:<userId>` and calls `forget_viewer` (issue 01).

## Tests to write first (red)

- [ ] `test_graph_indexes_created` (`CREATE INDEX FOR (n:<Label>) ON (n.id)` for User, Product, Category; `GRAPH.EXPLAIN` shows `Node By Index Scan`).
- [ ] `test_graph_upsert_is_idempotent`: the same event twice leaves the edge count unchanged.
- [ ] `test_graph_also_bought_across_orders`: products bought by the same customer in different orders are returned.
- [ ] `test_people_like_you_excludes_own_purchases`.
- [ ] `test_people_like_you_requires_consent`: without consent the feed makes no `PEOPLE_LIKE_YOU` query (`recs_graph_queries_total{query="people_like_you"}` unchanged).
- [ ] `test_user_nodes_only_for_buyers`: browsing, a guest session and a signed-in view create no `User` node; one confirmed order creates exactly one.
- [ ] `test_forget_user_removes_keys_and_graph_node`: with U1 (P1 and P2 in one order, P4 in another) and U2 (P1, then P3), deleting U1 reports `Nodes deleted: 1`, `Relationships deleted: 3`, `also_bought(P1)` changes from `[P2, P3, P4]` to `[P3]`, 1 user and 2 edges remain, the 4 `Product` nodes stay, `user_history`, `user_affinity`, `user_purchased`, `recs_seen` and `recs:feed` of U1 are gone, and a second call changes nothing.
- [ ] `test_graph_rebuild_matches_postgres` (keyset pagination by order ID, 500 per page), safe while the consumer runs.
- [ ] `test_falkordb_down_feed_still_answers` within 150 ms, `recs_graph_errors_total` incremented.
- [ ] `test_cypher_uses_parameters_only` (no string formatting of IDs: a product ID containing a quote is passed safely).

## Implementation (green)

- [ ] `clients/falkor.py` (`FALKORDB_URL`, one client per process, created after fork).
- [ ] `features/recs/graph.py` (`upsert_order`, `also_bought`, `people_like_you`, `delete_user`).
- [ ] `features/recs/privacy.py`: `forget_user` (calls `forget_viewer`, `UNLINK user_purchased:user:<uuid>`, `delete_user`).
- [ ] `graph` consumer thread in the `projector` process.
- [ ] `flask graph rebuild`.
- [ ] `docker-compose` and k3s manifests: FalkorDB Deployment with PVC, ClusterIP Service, no host port; `.env.example` placeholder password.

## Acceptance criteria

- [ ] FalkorDB is reachable only from the cluster network (no NodePort, hostPort or LoadBalancer in the manifests).

## Out of scope

- Graph analytics beyond 2-hop queries.
- The account-deletion endpoint and flow (17-global-commerce/08-export-and-delete); this issue only provides `forget_user`.
