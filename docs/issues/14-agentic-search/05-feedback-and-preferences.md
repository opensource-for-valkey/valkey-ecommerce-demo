---
title: "[Agent] POST /api/agent/feedback into agent_feedback and long-term user_preferences"
labels: [backend, feature:agentic-search, tdd, database]
milestone: "M5 Insights and AI"
depends_on: ["14-agentic-search/03-conversation-and-endpoints", "17-global-commerce/07-consent"]
estimate: 3
start: 2027-06-18
due: 2027-06-22
---
## Context

Feature doc `14-agentic-search.md` sections 3 and 4. Feedback rows are keyed by `(conversation_id, turn_index)`; the turn must be an agent turn still in the conversation (`JSON.GET ... "$.turns[?(@.index==N)].role"` → `["agent"]`). Preferences live in PostgreSQL `user_preferences`, merged with `prefs || EXCLUDED.prefs`. They are personalization data: reading them into the prompt, learning from positive feedback and storing `agent_feedback.user_id` all require the `personalization` purpose (cookie `__Host-consent` read through 17-global-commerce/07; for a signed-in user also the latest `consent_events` row). Without it the agent works from the current conversation only.

## Tests to write first (red)

- [ ] Contract `POST /api/agent/feedback` → `204`; second vote on the same turn replaces the first (one row).
- [ ] Contract: unknown turn or user turn → `404 turn_not_found`; someone else's conversation → `404 conversation_not_found`; rating 0 → `400`.
- [ ] Integration (PG): guest feedback stores `user_id NULL`; so does feedback from a signed-in user without `personalization` consent (the vote still counts).
- [ ] Integration `test_preferences_are_ignored_without_personalization_consent`: with the purpose off, `user_preferences` is not read (no query), the prompt has no `prefs`, positive feedback writes no row and the answer is cacheable (`scope generic`); `test_withdrawn_consent_stops_using_stored_prefs`: after withdrawal the stored row is unchanged and unused, after opting in again it is used.
- [ ] Integration (PG) `test_account_deletion_clears_agent_data`: deleting the user (17-global-commerce/08) removes `user_preferences`, sets `agent_feedback.user_id` and `comment` to `NULL`; the export contains both.
- [ ] Integration `test_positive_feedback_updates_preferences` (with `personalization` consent): categories of the turn's results are added to `favoriteCategories` (max 10, newest first, no duplicates).
- [ ] Integration: preferences appear in the system prompt as data for the same user only; PostgreSQL down → prompt without preferences.

## Implementation (green)

- [ ] `features/agent/feedback.py`, `features/agent/preferences.py` with the SQL from the doc.

## Acceptance criteria

- [ ] Feedback is durable in PostgreSQL and tied to the right turn after trimming.

## Out of scope

Explicit preference editing UI.
