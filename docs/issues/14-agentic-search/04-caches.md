---
title: "[Agent] Semantic cache (idx:semcache), tool cache (agent_cache) and query embedding cache on valkey-cache"
labels: [backend, feature:agentic-search, tdd, valkey, performance]
milestone: "M5 Insights and AI"
depends_on: ["14-agentic-search/03-conversation-and-endpoints", "07-vector-search/01-embedding-pipeline", "17-global-commerce/06-embedding-calibration", "17-global-commerce/03-viewer-context"]
estimate: 4
start: 2027-06-28
due: 2027-07-01
---
## Context

Feature doc `14-agentic-search.md` section 3 ("Semantic cache", "Tool cache and embeddings"). Distances re-measured with `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` (the English-only model's numbers are invalid): lower case and no hyphens 0.002, rewording 0.050, "30-year-old" 0.012, "niece" 0.123, "football" 0.368; on a calibration set of 18 same-intent and 19 different-intent pairs (en, de, fr, es, ja, zh, ar) a radius of 0.08 hit 10 of the 19 wrong pairs and 0.01 hit none (and 9 of 18 right ones). `SEMCACHE_MAX_DISTANCE` defaults to `0.01` (conventions section 9 still says 0.08 and must change). Entries are scoped by the LLM model and by `ctx` = locale, currency and country (`de:EUR:DE`, `en-US:USD:US`). Cache only first turns without preferences (`scope generic`); re-read product facts on a hit. Losing `valkey-cache` changes latency only.

## Tests to write first (red)

- [ ] Integration: `FT.CREATE idx:semcache ...` by the `ops` user at start-up (idempotent).
- [ ] Integration `test_semantic_cache_hit_for_normalised_question` (fastembed, multilingual model): lower case and no hyphens → hit with `dist` ≈ 0.002; the reworded question (0.050), "niece" (0.123) and "30-year-old" (0.012) → miss at radius 0.01.
- [ ] Integration `test_semantic_cache_is_scoped_by_locale_currency_country`: one entry stored under `en-US:USD:US` is a miss under `en:EUR:DE` and `de:EUR:DE`; a German question stored under `de:EUR:DE` hits only there; the key hash covers model, context and normalised question.
- [ ] Integration `test_semcache_radius_calibration` (`tests/eval/semcache_pairs.json`, 18 same-intent and 19 different-intent pairs in seven languages): at the configured radius no different-intent pair hits and at least half of the same-intent pairs do; the same test at 0.08 fails (documents why the old default was wrong); 17-global-commerce/06 runs it over its larger set.
- [ ] Integration `test_semcache_cosine_ignores_vector_length`: the raw fastembed vector (norm about 4.98) stored as `float16` gives `dist` equal to numpy's `1 - cos` to four digits.
- [ ] Integration `test_semantic_cache_skipped_with_preferences` and on follow-up turns.
- [ ] Integration `test_semcache_hit_rehydrates_and_drops_archived_products`; fewer than 2 left → miss.
- [ ] Integration `test_tool_cache_hit_skips_search` (canonical JSON key with `ensure_ascii=False`), `check_availability` never cached; `test_agent_cache_key_includes_viewer_context`: the same arguments under `de`/`EUR`/`DE` and `ja`/`JPY`/`JP` give different keys.
- [ ] Integration: query vectors come from `clients/embed.py: query_vector(q)`; the key is `emb_key()`'s `emb:sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2:<sha256>` (text normalised with NFKC, trim, `casefold()`, collapsed whitespace: `Écouteurs` and `écouteurs` share a key), 768 bytes, TTL 86400, and a vector cached by 07's `/api/search/semantic` is reused by the agent.
- [ ] Integration `test_cache_down_is_a_miss` (cache container stopped; answer returned; each call ≤ 100 ms).
- [ ] Unit: model name and `ctx` are TAG-escaped with `escape_tag` from `features/search/query.py` (`gpt\-4\.1\-mini`, `en\-US\:USD\:US`).

## Implementation (green)

- [ ] `features/agent/cache.py`; store with `Batch(is_atomic=True)` `HSET` (fields `model ctx scope answer embedding`) + `EXPIRE 3600`; `ctx_tag(locale, currency, country)`; schema `model TAG ctx TAG scope TAG embedding VECTOR`.
- [ ] Setting `SEMCACHE_MAX_DISTANCE` default `0.01`; a change of `EMBED_MODEL` flushes `semcache:*` and recreates `idx:semcache`.
- [ ] Metrics `agent_cache_hits_total{cache}`.

## Acceptance criteria

- [ ] A cached answer never contains another user's personalised result, another locale's text, another currency's amounts or another country's delivery answer; product facts are always current.

## Out of scope

Automatic radius tuning.
