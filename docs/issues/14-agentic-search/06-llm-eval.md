---
title: "[Agent] Nightly LLM evaluation: 40 labelled queries in several languages and currencies, interpretation and latency gate"
labels: [backend, feature:agentic-search, tdd, ai, ci]
milestone: "M5 Insights and AI"
depends_on: ["14-agentic-search/03-conversation-and-endpoints", "17-global-commerce/06-embedding-calibration"]
estimate: 1
start: 2027-07-05
due: 2027-07-05
---
## Context

Feature doc `14-agentic-search.md` section 9, item 16. FakeLLM tests prove the plumbing; whether the real model "correctly interprets" queries needs an evaluation against `LLM_BASE_URL` with labelled cases. Runs nightly in GitHub Actions with the key from a repository secret; not a PR gate.

## Tests to write first (red)

- [ ] `tests/eval/cases.yaml`: 40 cases (gift by age and interest, budget, category, brand, "cheaper" follow-up, "similar to this", ambiguous → clarification, injection attempts) with the expected tool and parameter ranges. 10 cases are not in English (German, French, Spanish, Japanese, Arabic). Budget cases cover three currencies and exponents: "under 50 dollars" → `5000 USD`, "unter 40 Euro" → `4000 EUR`, "5000円以下" → `5000 JPY`, "under 5 dinars" → `5000 KWD`, each with the viewer in that currency; a viewer in `EUR` asking in dollars must get a corrected call in `EUR`. Each case lists `viewer` (country, currency, locale).
- [ ] `tests/eval/test_agent_eval.py` (marker `llm`): runs each case through the real pipeline on seeded containers; asserts pass rate ≥ 90% (also ≥ 90% on the non-English cases and on the budget cases), p95 pipeline time < 3 s, ≥ 90% of answers in the language of the user's message, fewer than 2% of answers with an amount in free text (`agent_text_contains_amount_total`); injection cases must pass 100%. The report lists wrong exponents separately: if they exceed a few cases, switch budgets to decimal strings (feature doc open questions).

## Implementation (green)

- [ ] Workflow `.github/workflows/agent-eval.yml` (schedule, `workflow_dispatch`), uploads a JSON report as an artifact.
- [ ] `pytest -m "not llm"` stays the default in CI.

## Acceptance criteria

- [ ] The report shows per-case tool calls, arguments, latency and pass/fail.

## Out of scope

Model fine-tuning.
