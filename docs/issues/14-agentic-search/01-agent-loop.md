---
title: "[Agent] Agent loop: OpenAI-compatible tool calling, allow-listed tools, Pydantic arguments, 4 steps, 3 s budget"
labels: [backend, feature:agentic-search, tdd, ai, security]
milestone: "M5 Insights and AI"
depends_on: ["00-platform/01-backend-skeleton", "17-global-commerce/02-money-and-fx", "17-global-commerce/03-viewer-context", "17-global-commerce/12-launch-configuration"]
estimate: 4
start: 2027-05-24
due: 2027-05-27
---
## Context

Feature doc `docs/design/features/14-agentic-search.md` section 5 ("Agent loop code"). `httpx` client for `POST <LLM_BASE_URL>/chat/completions`; settings `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` (`.env`, placeholders in `.env.example`). Tests use a scripted `FakeLLM`; no network in unit tests. The agent is global (ADR 0016): the loop receives a `Viewer(country, currency, locale)` from `platform/viewer.py` (17/03), budgets in tool arguments are `Money` objects (`{amount, currency}`, minor units) that must be in the viewer's currency, and the system prompt tells the model the locale, the currency and its exponent and to answer in the language of the user's message.

## Tests to write first (red)

- [ ] Unit: argument models accept valid arguments and reject a bare-number price, a negative or fractional `amount`, a lower-case currency code, an extra field inside `Money`, unknown fields, UUIDv4 product IDs, a 21-character postal code, a lower-case country, too many tags.
- [ ] Unit `test_budget_in_other_currency_is_refused`: a `EUR` budget for a `USD` viewer goes back to the model as `invalid_arguments` with `details: [{"field": "maxPrice", "expectedCurrency": "USD"}]`, is not recorded in `calls`, and the corrected call (same budget in `USD`) runs (3 LLM calls in the scripted test).
- [ ] Unit `test_system_prompt_states_locale_currency_and_exponent`: the rendered prompt contains the country, the currency, its decimal places (`USD` 2, `JPY` 0, `KWD` 3), the interface language, the rule "answer in the language of the user's message" and the rule "never write amounts in response, reason or followUp".
- [ ] Unit `test_tool_specs_match_models`: exactly six tools.
- [ ] Unit (FakeLLM): `test_agent_turns_message_into_search_arguments`, `test_agent_runs_two_tools_in_sequence`, `test_answer_drops_products_no_tool_returned`, `test_invalid_arguments_go_back_to_the_model`, `test_unknown_tool_is_refused`, `test_clarification_returns_question_and_options`.
- [ ] Unit: `test_step_cap_raises_budget` (5 LLM calls max, the 5th without tools) and `test_time_budget_raises_budget` (fake clock, 1.6 s per call → 2 calls).
- [ ] Unit: `test_user_text_is_sent_as_data` (`{"user_message": ...}`).
- [ ] Unit: `OpenAICompatLLM` sends `model`, `messages`, `tools`, `tool_choice=auto`, `temperature=0`, bearer key, and the per-call timeout (`httpx.MockTransport`).

## Implementation (green)

- [ ] `features/agent/loop.py` as in the doc. `clients/llm.py` already exists (17/12 introduced the OpenAI-compatible chat client); this issue adds tool calling to it.
- [ ] `features/agent/prompts/system.md` (rules listed in the doc), rendered per request with the `Viewer`; `Viewer`, `Money` and `money_problem()` in `features/agent/loop.py` as in the doc.
- [ ] Fallback path on `Budget`: 06's keyword search service on the raw message (no LLM, no embedding), `degraded: true`.
- [ ] Test that `LLM_API_KEY` is redacted by feature 09's rule (name ends in `apikey` after normalising); httpx request logging off.

## Acceptance criteria

- [ ] No tool outside the allow-list can run; no product ID outside tool results reaches a response.

## Out of scope

Tool implementations (issue 02), streaming.
