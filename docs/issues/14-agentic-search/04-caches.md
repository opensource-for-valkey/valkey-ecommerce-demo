---
title: "[Agent] Semantic cache (idx:semcache), tool cache (agent_cache) and query embedding cache on valkey-cache"
labels: [backend, feature:agentic-search, tdd, valkey, performance]
milestone: "M5 Insights and AI"
depends_on: ["14-agentic-search/03-conversation-and-endpoints", "07-vector-search/01-embedding-pipeline"]
---
## Context

Feature doc `14-agentic-search.md` section 3 ("Semantic cache", "Tool cache and embeddings"). Measured distances: rewording 0.004 to 0.019, "niece" 0.150, "football" 0.357; radius `SEMCACHE_MAX_DISTANCE=0.08`. Cache only first turns without preferences (`scope generic`); re-read product facts on a hit. Losing `valkey-cache` changes latency only.

## Tests to write first (red)

- [ ] Integration: `FT.CREATE idx:semcache ...` by the `ops` user at start-up (idempotent).
- [ ] Integration `test_semantic_cache_hit_for_reworded_question` (fastembed), miss for the "niece" question.
- [ ] Integration `test_semantic_cache_skipped_with_preferences` and on follow-up turns.
- [ ] Integration `test_semcache_hit_rehydrates_and_drops_archived_products`; fewer than 2 left → miss.
- [ ] Integration `test_tool_cache_hit_skips_search` (canonical JSON key), `check_availability` never cached.
- [ ] Integration: query vectors come from `clients/embed.py: query_vector(q)`; the key is `emb_key()`'s `emb:sentence-transformers/all-MiniLM-L6-v2:<sha256>`, 768 bytes, TTL 86400, and a vector cached by 07's `/api/search/semantic` is reused by the agent.
- [ ] Integration `test_cache_down_is_a_miss` (cache container stopped; answer returned; each call ≤ 100 ms).
- [ ] Unit: model name is TAG-escaped with `escape_tag` from `features/search/query.py` (`gpt\-4\.1\-mini`).

## Implementation (green)

- [ ] `features/agent/cache.py`; store with `Batch(is_atomic=True)` `HSET` + `EXPIRE 3600`.
- [ ] Metrics `agent_cache_hits_total{cache}`.

## Acceptance criteria

- [ ] A cached answer never contains another user's personalised result; product facts are always current.

## Out of scope

Automatic radius tuning.
