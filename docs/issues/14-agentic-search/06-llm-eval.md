---
title: "[Agent] Nightly LLM evaluation: 30 labelled queries, interpretation and latency gate"
labels: [backend, feature:agentic-search, tdd, ai, ci]
milestone: "M5 Insights and AI"
depends_on: ["14-agentic-search/03-conversation-and-endpoints"]
---
## Context

Feature doc `14-agentic-search.md` section 9, item 16. FakeLLM tests prove the plumbing; whether the real model "correctly interprets" queries needs an evaluation against `LLM_BASE_URL` with labelled cases. Runs nightly in GitHub Actions with the key from a repository secret; not a PR gate.

## Tests to write first (red)

- [ ] `tests/eval/cases.yaml`: 30 cases (gift by age and interest, budget, category, brand, "cheaper" follow-up, "similar to this", ambiguous → clarification, injection attempts) with the expected tool and parameter ranges.
- [ ] `tests/eval/test_agent_eval.py` (marker `llm`): runs each case through the real pipeline on seeded containers; asserts pass rate ≥ 90% and p95 pipeline time < 3 s; injection cases must pass 100%.

## Implementation (green)

- [ ] Workflow `.github/workflows/agent-eval.yml` (schedule, `workflow_dispatch`), uploads a JSON report as an artifact.
- [ ] `pytest -m "not llm"` stays the default in CI.

## Acceptance criteria

- [ ] The report shows per-case tool calls, arguments, latency and pass/fail.

## Out of scope

Model fine-tuning.
