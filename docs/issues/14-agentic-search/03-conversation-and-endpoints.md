---
title: "[Agent] Conversation memory (conv_append.lua) and POST /api/agent/search, GET /api/agent/conversation/:id"
labels: [backend, feature:agentic-search, tdd, valkey, security]
milestone: "M5 Insights and AI"
depends_on: ["14-agentic-search/02-agent-tools", "01-auth/02-sessions-and-csrf", "12-rate-limiting/04-sliding-and-token-bucket"]
---
## Context

Feature doc `14-agentic-search.md` sections 3 and 4. `conversation:<conversationId>` JSON, 30 min TTL refreshed per turn, server-generated `conv_<token_urlsafe(16)>`, bound to the owner (`user:<uuid>` or `guest:<id>`). `conv_append.lua` gives stable turn indexes, keeps 20 turns, appends raw JSON (cjson would turn `[]` into `{}`; negative `JSON.ARRTRIM` indexes emptied the array: both verified).

## Tests to write first (red)

- [ ] Integration `conv_append.lua`: 12 appends of 2 turns → returns 23, 20 kept, first `index` 4, `results: []` preserved, `TTL` 1800, other owner `-2`, missing `-1`.
- [ ] Contract `POST /api/agent/search` without `conversationId` creates one (`JSON.SET ... NX` + `EXPIRE` in one atomic batch); response fields as in the doc; `name`/`price` from read models.
- [ ] Contract: someone else's or an expired `conversationId` → `404 conversation_not_found`.
- [ ] Integration `test_second_turn_sees_first_turn` and `test_cheaper_reuses_previous_arguments_with_lower_max_price` (FakeLLM + real Valkey).
- [ ] Contract `GET /api/agent/conversation/:id` returns turns only (no `owner`, `lastSearch`, tool arguments).
- [ ] Integration `test_time_budget_falls_back_within_3s` end to end (`degraded: true`).
- [ ] Contract: message over 500 chars → `400`; `/api/agent` rate-limited (token bucket rule).

## Implementation (green)

- [ ] `platform/scripts/conv_append.lua`, `features/agent/memory.py`, `features/agent/api.py`.
- [ ] Hydration of results from `product:<uuid>` (drop missing or inactive).

## Acceptance criteria

- [ ] Context is kept across turns; "show me cheaper options" uses the previous search.

## Out of scope

Frontend chat UI.
