# Controller implementation evidence — 26 November 2026

Branch: `efficiency/release-controller`, based on `57ab9ba`. Changes are intentionally uncommitted for parent review. This is local implementation evidence, not Sprint 4/5 live acceptance or production readiness.

## Commands and observed results

| Command | Observed result |
| --- | --- |
| `git status --short` before implementation | Only the parent-created untracked `docs/IMPLEMENTATION-AGENT.md`; preserved. |
| `git switch -c efficiency/release-controller` | New branch created from the Cloud integration checkout. |
| `npm.cmd run check` | Exit 0; TypeScript passes. |
| `npx.cmd tsx --test tests/controller.test.ts` | Initial 9 focused tests passed; expanded coverage subsequently included in the full suite. |
| `npx.cmd tsx --test tests/pilot-http.test.ts` | Passed real local HTTP controls. The initial forged-Host assertion failed because fetch did not transmit the custom Host; native `node:http` exercised the real Host check and passed. |
| `npm.cmd test` | Final full regression: 36 tests, 36 passed, zero failures, approximately 12.8 seconds. Existing Bite DOM tests use a real local HTTP backend but remain DOM tests, not browser QA. |
| `npm.cmd run build` | Exit 0; Vite built 2152 modules in approximately 1.3 seconds. Metadata truthfully marks this uncommitted checkout dirty. This build is not rollout-ready. |
| `npm.cmd run gate -- --repo Harsh16Bhardwaj/releasepilot` | Exit 0, all four existing foundation checks true: current real PR revision, fresh validated analysis, scoped historical Flagsmith mutation/cohort/restoration proof, no outstanding restoration. Rechecked current remote head and existing fresh proof; no new Flagsmith mutation performed. |
| `git diff --check` | Exit 0; no whitespace errors. |

## Implemented behavior

- SQLite migration, immutable plan revisions, commit/environment/flag/plan-bound explicit progression and restoration permissions, global environment ownership across repositories, active-release exclusion, audit, incidents and durable action journals.
- Unsupported analyses cannot become releases. Unmerged, wrong merge SHA, dirty/development and unready deployments cannot expose treatment through the controller. Changed heads hold. The demo adapter accepts exact clean merge-commit builds.
- Stage writes persist intent first, read before retrying ambiguous outcomes, stop on drift/auth failure, retry at most three times, and require read-back plus actual Bite SDK percentage/propagation. Dedicated management segment, disabled menu feature and SDK environment must match. Initial exposure requires 0% configuration and a fresh, complete pre-release control baseline.
- Evaluation requires correct immutable build/release/stage, actual Flagsmith source, non-preview complete frozen windows, freshness, nonoverlap and numeric validity. Missing/stale/insufficient data cannot become healthy. Technical failures use >=50 treatment requests; product failures require two qualifying windows. 100% uses the frozen pre-release control.
- Restoration requires separately recorded human permission, restores captured rules, verifies SDK and a new original application session, and only closes resolved incidents. Failed restoration stays visible. Restart holds active work, invalidates permissions and requires operator reconciliation. Interrupted intents are classified as applied/not applied without automatically repeating writes or skipping stages.
- Fifteen-second GitHub conditional polling, bounded pagination, persisted ETags, exact revision deduplication, rate-limit retry times, bounded network/server retries, failed-job retention and separate asynchronous sanitized Codex analysis. Manual sync uses the same ingestion function.
- Loopback operator service with Host/Origin/Fetch Metadata checks, HttpOnly SameSite session, CSRF protection, bounded JSON commands, proposals, plan edits, separate permissions, holds, review, restoration, incidents/audit, basic cohort/sample bars and a reconnecting persisted-state stream. Stable updates preserve pending form choices.
- Authenticated internal Bite context assignment; browsers cannot choose stage/release/build. New non-preview sessions retain the server-issued stage; existing sessions/completed metrics are not relabelled. Configured Pilot instances serve original until context is assigned.

## Verification boundaries and remaining acceptance

Controller tests use adapter doubles for deterministic failure/recovery logic. Operator tests start a real isolated local HTTP service with fake GitHub and temporary SQLite; polling tests simulate GitHub responses. They make no external mutations and do not prove Flagsmith rollout.

**No real approved healthy or failing release was demonstrated.** No release was self-approved, PR merged, production deployment mutated, paid service used, credentials printed or commit/push performed. PR #1 is blocked/manual infrastructure work and cannot satisfy demo acceptance.

Still required: parent review, local secret configuration, a supported flag-covered demo PR, human merge, clean exact merged build, human permissions, real SDK-attributed healthy/failing traffic, observed autonomous progression/restoration, live restart verification, fresh-install acceptance and browser QA. The operator page offers basic evidence/sample bars rather than polished charting. Broader Flagsmith dependencies/overrides and general repository/deployment providers remain unsupported; keep the adapter in its dedicated simple demo scope.
