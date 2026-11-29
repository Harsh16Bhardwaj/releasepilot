# Finite staged retention experiments

The legacy simulator remains unchanged unless `rateUnit: "requests"` is selected.
Legacy `rate` still means visits per second. The recording protocol explicitly
means **total local HTTP requests per second**, not visits or per-visitor rate.

```powershell
npm.cmd run traffic -- --mode flagsmith --scenario stage_drop --rate 10 --rate-unit requests --stage-aware --oversample-treatment --sessions 20000 --duration 300 --batch-sessions 24
```

Use `--scenario healthy` for the successful experiment, `--duration 600` for a
longer run and optional `--jitter 0.1` for deterministic positive-only pacing
jitter. The shared FIFO budgets session, menu, event, end-session and flag-poll
HTTP calls together. Requests cannot burst above the configured pacing cap.
Waiting/draining periods intentionally reduce average load below that ceiling.
SDK configuration refreshes are separate infrequent Cloud reads, not visitor
evaluation calls; visitor SDK evaluations happen locally.

## Actual assignment, enriched sampling

With `oversampleTreatment: true`, the simulator uses the configured official
Flagsmith Node SDK. It force-refreshes the environment and verifies project,
environment, dedicated segment and actual app percentage before selecting
identities. It searches local SDK identity evaluations for approximately equal
control and treatment samples where both cohorts exist. At 0% and 100%, only
the available cohort is sampled. Bite still decides the version actually served.
No `X-Bite-Preview` override is sent in Flagsmith mode. Mismatches are counted.

This is deliberately **cohort-enriched simulated sampling**. A 50/50 measurement
sample does not mean 50% population exposure, and simulated outcomes cannot prove
human design preference. Sampling labels, evaluation counts and assignment
mismatches persist in each run's options/progress/report. Scenario controls stay
in Traffic Lab; the release evaluator receives only actual collected metrics.

## Finite stage batches

The generator reads actual `/api/flags` telemetry through the same HTTP budget.
At a positive percentage it waits for a non-null server-owned `stageId` and
`releasePercentage === percentage`, then uses that stage ID as the batch key.
This avoids collecting treatment against a stale release context during SDK
propagation. A 0% control-only batch can establish the pre-release baseline.

Each stage gets one 24-session batch by default (configurable 16–40). Arrivals are
paced, then stopped; all active sessions drain before the generator waits for a
real stage change or a new manual run. This allows existing frozen-window rules
to require every selected session to have completed. No timer causes a release
or another same-stage batch. The demo policy should use at least 30 seconds,
eight completed sessions per available group, and one breach window; a policy
requiring two non-overlapping breach windows needs a second manual finite batch.

A finite baseline can become stale under the existing 15-second freshness rule:
approve promptly after baseline completion, or collect a fresh finite baseline.
Do not erase/fake timestamps or loosen a hold silently. Runs stop admitting a
new batch when fewer than 35 seconds of their configured duration remain.

## Retention behavior and metrics

Healthy/control visitors wait approximately four real seconds between their
`page_view` and `active_time` events. `stage_drop` preserves healthy treatment
behavior at 3% and 8%; treatment at 20% or above waits 0.25–0.5 real seconds and
has much lower interaction, cart and checkout probabilities. Control behavior
does not change. The server records actual event arrival timestamps; no duration
or client timestamp field is sent to manufacture attention.

Completed-session metrics now include:

- `engagementRatePercent`: completed sessions with item/cart/checkout interaction.
- `avgActiveSeconds`: server timestamp difference from first page view to last
  active-time heartbeat, averaged only when every completed session has coverage.
- `activeTimeSessions` and `activeTimeCoveragePercent`: explicit telemetry coverage.

Missing heartbeat data produces null average active time, not zero attention.
These additions require no API or SQLite schema change and preserve existing
cart/checkout/bounce/error/latency fields. Historical frozen windows are not
rewritten. New frontend and Traffic Lab panels display budget, stage, sampling,
engagement, active time and coverage.

## Verification

Typecheck passed. Ten focused legacy/new traffic tests passed before adding the
timed HTTP case. The final five tests in `tests/staged-traffic.test.ts` pass,
including a real approximately 15.6-second HTTP service-double experiment with
16 completed sessions, eight per cohort, measured real dwell and shared request
pacing. That service double is not proof of live Flagsmith rollout. No flag
mutation, PR merge, release permission or demo-worktree change was performed by
this implementation task.
