---
title: "[Agent] Agent loop: OpenAI-compatible tool calling, allow-listed tools, Pydantic arguments, 4 steps, 3 s budget"
labels: [backend, feature:agentic-search, tdd, ai, security]
milestone: "M5 Insights and AI"
depends_on: ["00-platform/01-backend-skeleton"]
---
## Context

Feature doc `docs/design/features/14-agentic-search.md` section 5 ("Agent loop code"). `httpx` client for `POST <LLM_BASE_URL>/chat/completions`; settings `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` (`.env`, placeholders in `.env.example`). Tests use a scripted `FakeLLM`; no network in unit tests.

## Tests to write first (red)

- [ ] Unit: argument models accept HACKATHON-shaped arguments and reject negative prices, unknown fields, UUIDv4 product IDs, bad postal codes, too many tags.
- [ ] Unit `test_tool_specs_match_models`: exactly six tools.
- [ ] Unit (FakeLLM): `test_agent_turns_message_into_search_arguments`, `test_agent_runs_two_tools_in_sequence`, `test_answer_drops_products_no_tool_returned`, `test_invalid_arguments_go_back_to_the_model`, `test_unknown_tool_is_refused`, `test_clarification_returns_question_and_options`.
- [ ] Unit: `test_step_cap_raises_budget` (5 LLM calls max, the 5th without tools) and `test_time_budget_raises_budget` (fake clock, 1.6 s per call → 2 calls).
- [ ] Unit: `test_user_text_is_sent_as_data` (`{"user_message": ...}`).
- [ ] Unit: `OpenAICompatLLM` sends `model`, `messages`, `tools`, `tool_choice=auto`, `temperature=0`, bearer key, and the per-call timeout (`httpx.MockTransport`).

## Implementation (green)

- [ ] `features/agent/loop.py` and `clients/llm.py` as in the doc.
- [ ] `features/agent/prompts/system.md` (rules listed in the doc).
- [ ] Fallback path on `Budget`: 06's keyword search service on the raw message (no LLM, no embedding), `degraded: true`.
- [ ] Test that `LLM_API_KEY` is redacted by feature 09's rule (name ends in `apikey` after normalising); httpx request logging off.

## Acceptance criteria

- [ ] No tool outside the allow-list can run; no product ID outside tool results reaches a response.

## Out of scope

Tool implementations (issue 02), streaming.
