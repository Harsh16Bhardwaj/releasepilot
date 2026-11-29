# ReleasePilot implementation status — 29 November 2026

## Current handoff

Latest continuation: project commit `5c2b0a6` adds independent job-policy drafts,
metric dropdowns/thresholds, engagement+observed active-time telemetry, a shared
10rps simulator budget, enriched real SDK cohorts and finite server-stage batches.
Real healthy PR3 and retention PR4 are open and latest analyses are progressive.
Console cards have the requested3/8/20/45/75/100,30s policies saved; PR3 awaits human
approval and PR4 is queued with an editable draft. Incident JSON includes actual
window/sample/threshold/recovery evidence.89 tests/typecheck/build passed. Read
`demo-kit/TWO-CASES.md` before recording. Human merge/deployment/approval remain.

- Branch `efficiency/release-controller`; project and demo histories remain separate.
- Management console on 3300: job cards, evidence, editable stage/duration/sample/
  metric policy, charts, notes/refinement, audit, simulation controls and retries.
- Intake defaults to 10 seconds for one hour. Approved monitoring and authorized
  restoration continue after intake pause/expiry.
- Restricted repair worker and exact hash-anchored edits are implemented. A real
  Codex scan classified demo PR #1 revision `ed788dd` as needs_flag, then generated
  stacked repair PR #2 restoring the server-version selector. Both remain unmerged.
- Real console-controlled Flagsmith traffic: 80/80 completed, all original at 0%,
  persisted cart/checkout/bounce/latency metrics; not release-scoped rollout proof.
- Final verification: 75 tests, TypeScript, production build and diff checks passed.
- Full source/build/runtime coverage of generated repair, browser QA, human merge,
  clean deployment, explicit release permissions and live healthy/failing controller
  acceptance remain pending. No permission was granted or flag mutated this phase.
- Original recording branch still has its three staged uncommitted UI files.
  A separate rehearsal worktree/branch and v2 verified Git bundle preserve the
  demonstrated repair without overwriting that recording setup.

Resume from `D:\ps5` using `npm.cmd run demo:up`; if services already run, the
launcher verifies/reuses them. Review http://127.0.0.1:3300/ and
https://github.com/Harsh16Bhardwaj/releasepilot-bite-demo/pull/2.
Standalone agent command: `npm.cmd run pilot -- --repo Harsh16Bhardwaj/releasepilot-bite-demo`.
Do not start duplicate workers or erase `.runtime` journals. See
`docs/OPERATIONS-CONSOLE.md`, `docs/OPERATIONS-EVIDENCE.md`, and
`docs/REPAIR-WORKER.md` for exact behavior, observed evidence and limitations.

## Historical 26–28 November checkpoint (superseded above)

28 November continuation: the isolated demo remote and local SDK/control
configuration are prepared. Baseline main is published; the recording branch's
3-file redesign is staged but uncommitted. Bite/Traffic Lab/Pilot are running.
Pilot now supports first-PR observer startup without faking a passed gate;
release permissions/forward writes still require real exact-revision proofs.
Typecheck, 40 tests and build passed. See `demo-kit/RECORDING.md` for active steps.
Human PR commit/publish, analysis, merge, deployment and approval remain pending.

Branch `efficiency/release-controller` from `57ab9ba`. Controller implementation committed locally as `fda397a` after parent reran typecheck and all 36 tests. No push, PR merge or release approval performed. Demo history is maintained independently via `demo-kit/README.md`.

## Completed locally

- Required startup reading and checkout inspection.
- Durable contracts, immutable plan revisions/approvals, environment ownership, deployment checks, trustworthy metrics, intent/read-back/retries, restoration/incidents, restart/reconciliation and safety tests.
- Real Pilot command/service, conditional persisted GitHub watcher/manual sync, asynchronous validated Codex analysis, authenticated operator controls, event stream and basic cohort/sample bars.
- Authenticated Bite context assignment and immutable new-session release/stage attribution. Existing Bite/Traffic Lab/integration modules reused; comparison remains separate.
- Updated local setup/recovery documentation and proposal-only rollout skill instructions.
- TypeScript, 36/36 regression tests, Vite build and current read-only foundation gate passed. See `docs/CONTROLLER-EVIDENCE.md`.

## Still pending

- Further source review and eventual project push/PR; do not call the implementation production-ready.
- Local `PILOT_CONTROL_SECRET` configuration shared by Bite/Pilot. The isolated service fixture was verified; the owner-connected service was not left running.
- Supported flag-covered demo PR and human merge; PR #1 is infrastructure/manual.
- Clean exact merged build, fresh actual Flagsmith baseline, human progression/restoration permissions and real healthy/failing rollout/recovery acceptance.
- Browser QA, fresh-install acceptance and broader configuration/provider support. Basic operator bars exist; polished charting is a UX enhancement.

## Resume commands

```powershell
git status --short
npm.cmd run check
npm.cmd test
npm.cmd run build
npm.cmd run gate -- --repo Harsh16Bhardwaj/releasepilot
# After local secret setup, parent review and a clean supported merged demo build:
npm.cmd run bite:production
# Separate terminals:
npm.cmd run traffic:server
npm.cmd run pilot -- --repo Harsh16Bhardwaj/releasepilot
```

Open http://127.0.0.1:3300/ for explicit human permissions. Do not approve for the owner. Dirty development builds, expired gate evidence, unsupported analysis and unresolved drift must stay blocked/held. Preserve `.runtime/controller.sqlite` and recovery journals; never erase incidents to bypass recovery.
