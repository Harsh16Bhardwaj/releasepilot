# ReleasePilot implementation workspace

Read README.md and docs/SPRINTS.md before continuing development. The product agent's instructions live in agent-workspace/AGENTS.md.

Respect sequential sprint gates. Do not mark external integration proofs passed from unit tests or mocks. Record exact commands and observed results. Owner exception on 25 November 2026: build the repository base and functioning Bite site while Docker downloads. Independent Sprint 2 implementation is authorized; Flagsmith integration gates remain unverified until live proof passes.

Owner continuation on 26 November authorizes the independent Traffic Lab and metrics work while Docker remains unavailable. Keep comparison simulation explicitly distinct from real Flagsmith rollout evidence; do not mark blocked live gates passed.

Never read credential values into reports or prompts. Use local .env only in integration adapters. No paid services, API billing, paid overages, production mutations, automatic merge or arbitrary repository-code execution. Skills in agent-workspace are product assets; do not install them into the developer's personal skill directory.

Owner continuation on 29 November authorizes automatic reviewable repair branches
and stacked PRs for missing Flagsmith gating or supported metric instrumentation,
plus dashboard-driven refinement. This supersedes earlier proposal-only code-change
restrictions for that dedicated repair worker. It does not authorize automatic PR
merge or release approval. Restrict writes to the configured supported demo scope,
anchor to exact source revisions, keep credentials outside model context and do
not execute arbitrary PR-supplied scripts. Checks must state what actually ran.

Owner update on29 November: for the dedicated local Bite demo repository only,
one explicit 'Approve and launch' action now authorizes the displayed exact PR
revision and policy to merge, build/deploy locally, collect baseline, progress and
restore automatically on metric breach. This replaces the earlier no-auto-merge
and separate progression/rollback prompts within that bounded workflow. No action
is authorized merely by scanning a PR. Never merge a changed/unreviewed SHA,
run PR-provided install/build hooks, target production or bypass missing evidence.
