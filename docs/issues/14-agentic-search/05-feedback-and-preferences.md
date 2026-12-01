---
title: "[Agent] POST /api/agent/feedback into agent_feedback and long-term user_preferences"
labels: [backend, feature:agentic-search, tdd, database]
milestone: "M5 Insights and AI"
depends_on: ["14-agentic-search/03-conversation-and-endpoints"]
---
## Context

Feature doc `14-agentic-search.md` sections 3 and 4. Feedback rows are keyed by `(conversation_id, turn_index)`; the turn must be an agent turn still in the conversation (`JSON.GET ... "$.turns[?(@.index==N)].role"` → `["agent"]`). Preferences live in PostgreSQL `user_preferences`, merged with `prefs || EXCLUDED.prefs`.

## Tests to write first (red)

- [ ] Contract `POST /api/agent/feedback` → `204`; second vote on the same turn replaces the first (one row).
- [ ] Contract: unknown turn or user turn → `404 turn_not_found`; someone else's conversation → `404 conversation_not_found`; rating 0 → `400`.
- [ ] Integration (PG): guest feedback stores `user_id NULL`.
- [ ] Integration `test_positive_feedback_updates_preferences`: categories of the turn's results are added to `favoriteCategories` (max 10, newest first, no duplicates).
- [ ] Integration: preferences appear in the system prompt as data for the same user only; PostgreSQL down → prompt without preferences.

## Implementation (green)

- [ ] `features/agent/feedback.py`, `features/agent/preferences.py` with the SQL from the doc.

## Acceptance criteria

- [ ] Feedback is durable in PostgreSQL and tied to the right turn after trimming.

## Out of scope

Explicit preference editing UI.
