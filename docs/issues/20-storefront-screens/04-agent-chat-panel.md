---
title: "[Screens] Agent chat panel: POST /api/agent/search, conversation resume, clarification options, feedback"
labels: [frontend, feature:storefront-screens, tdd, security]
milestone: "M6 Complete shop"
depends_on: ["19-storefront-api/01-api-client-and-auth", "19-storefront-api/03-cart-and-coupons", "14-agentic-search/03-conversation-and-endpoints", "14-agentic-search/05-feedback-and-preferences", "17-global-commerce/09-frontend-global"]
estimate: 3
start: 2027-09-01
due: 2027-09-03
---
## Context

[Feature 20](../../design/features/20-storefront-screens.md) sections 5.3 and 7, [feature 14](../../design/features/14-agentic-search.md) section 4. An "Ask ValkeyMarket" button opens a side panel. Answers are rendered as text only; product cards come from the structured `results` (`name`, `priceText` formatted by the server, `reason`); a `clarification` shows its options as buttons. The conversation ID is kept in `sessionStorage` to resume after a reload. In mock mode (no LLM) the button is hidden.

## Tests to write first (red)

- [ ] `adapters/agent.contract.test.js` (API adapter; the mock adapter reports `available: false`): `ask(conversationId, message)`, `conversation(id)`, `feedback(conversationId, turnIndex, rating, comment)`.
- [ ] `AgentPanel.test.jsx`:
  - [ ] Sends a message, shows `response`, cards with `priceText` and `reason`, and `followUp`.
  - [ ] `test_clarification_options_send_as_next_message`.
  - [ ] `test_send_disabled_while_request_open` and the 500-character counter.
  - [ ] `test_feedback_once_per_turn`: thumbs up sends `rating: 1` with the right `turnIndex`; a second press does nothing.
  - [ ] `test_resume_from_session_storage` with `GET /api/agent/conversation/:id`; `test_expired_conversation_restarts_and_resends_once` on `404 conversation_not_found`.
  - [ ] `test_429_shows_retry_after` and `test_503_keeps_message_with_try_again`.
  - [ ] `test_cached_and_degraded_chips`.
  - [ ] `test_agent_text_is_not_html`: a `response` with `<img src=x onerror=alert(1)>` renders no `img` element.
  - [ ] `test_card_links_built_from_product_id_and_slug`.
  - [ ] `test_hidden_in_mock_mode`.
- [ ] ESLint: `react/no-danger` is an error in `src/components/agent/` (CI lint step fails on a violation).

## Implementation (green)

- [ ] `src/api/adapters/{mock,api}/agent.js`; `src/components/agent/{AgentButton,AgentPanel,AgentTurn,AgentProductCard}.jsx`; "Add to cart" through the cart adapter (19/03).
- [ ] Strings in `en.json` and `es.json`; the panel sends no locale or currency of its own (the client's viewer headers do).

## Acceptance criteria

- [ ] Against the dev stack with the mock LLM of 14, asking "a desk lamp under 30 dollars" shows lamp cards priced in the viewer's currency, and one can be added to the cart from the panel.

## Out of scope

Streaming answers; voice input; showing tool calls.
