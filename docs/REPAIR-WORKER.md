# Restricted safeguard repair worker

`src/repair-worker.ts` exports `RepairWorker(repo, config, github, sqlitePath)`.
Its durable queue lives in `repair_jobs` and `repair_events` in the configured
SQLite file. `enqueue({bundle, analysis, metrics, metricContext?, feedback?,
parentJobKey?})` deduplicates the exact repository/PR/head/metric/feedback request.
`tick()` processes one queued job asynchronously, `list()` returns safe review
summaries, and `close()` stops intake and closes after current work settles.

The service integrates this worker after a validated analysis finds missing
flags or selected telemetry, or after an explicit owner refinement request.
Automatic scanning does not treat every blocked infrastructure change as safe
to repair. Unknown stacks and unsupported installed SDK versions need setup.

## Source and write boundaries

Only the known Bite React/Node layout is supported. The source PR must be open
in the configured repository rather than a fork. Every code replacement binds
the original PR head and a SHA256 content hash. The model receives no tools or
integration credentials, runs through the existing authenticated local Codex
CLI with a constrained JSON Schema, and cannot execute repository code.

Allowed modifications are the known App/main/style/baseline, server, data,
metrics and dedicated telemetry source files. Known missing data/metrics files
can be added. Secret/config files, CI, scripts, test files, arbitrary paths,
deletions, binary files and model-authored package changes are excluded. Full
source outputs have bounded sizes. Repaired/refined App code must retain the
server-issued `session.version` presentation choice and original fallback;
the server must retain identity-based `menu_redesign` SDK evaluation.

Large existing files use small exact `before`/`after` edits anchored to their
provided content hash. Each anchor must match once; absent/ambiguous anchors fail.
New files can supply full content. This avoids regenerating an entire application
for a one-line fix. Explicit Retry code repair preserves history and rechecks the
current source; it cannot approve a release or override an active worker.

Selected metric collection/aggregate symbols are checked statically. This is
not runtime proof. The existing SQLite pipeline is the supported business-metric
adapter. HTTP instrumentation may use **prom-client 15.1.3**, an Apache-2.0 open
source library. Its [official API docs](https://github.com/prometheus/client_js)
define Registry, Counter and Histogram. Timers observe seconds. A trusted service
overlay adds this exact package and bounded transitive dependency metadata from
the official npm registry into an existing v3 lockfile. It refuses version
conflicts, altered dependency graphs, install hooks and non-registry tarballs.
It does not run npm, package scripts or downloaded source. A missing supported
Flagsmith SDK dependency needs manual setup rather than an invented installation.

## Review and recovery

The worker uses GitHub Git Data REST to create an isolated branch prefixed
`efficiency/pilot-repair-`, then opens a **stacked PR targeting the source PR's
branch**. It never merges, changes flags or records release permission. The
original source PR remains unmodified until a human reviews/merges the stacked
repair into that branch. The watcher must skip this generated head prefix to
avoid repair loops. Refinement produces a distinct commit-bound repair proposal;
the worker never force-pushes or overwrites another actor's branch changes.

Tree/commit/ref/PR publication is journalled. After an ambiguous timeout, remote
state is inspected before another write. Existing PRs are reused, branch drift
is refused and retries are bounded to three attempts with backoff. Authorization
errors and unsupported setup stop automatic retries. A source PR head change
supersedes the job rather than applying stale code. Publishing remains recoverable
after restart without regenerating an already validated patch.

Checks shown on the PR and dashboard distinguish static parse/source checks from
**not-run full build/tests and runtime flag/metric coverage**. The trusted local
TypeScript compiler parses bounded temporary source with noResolve/noLib and no
repository config/scripts; it does not execute the proposed code. It does not
claim complete semantic type checking or functional correctness. Human review,
trusted build/test execution, a clean merged deployment, real telemetry and
explicit release permissions are still required.

## Verification

`npm.cmd run check` passed. `npx.cmd tsx --test tests/repair.test.ts` passed all
focused tests: source/hash/path/fallback/syntax rejection, anchored edits, missing metric
coverage, duplicate enqueue, stacked PR publication, ambiguous POST recovery,
source revision refusal, unsupported SDK setup, restart and branch drift,
and pinned package overlay. Transport/model doubles exercise those tests; no
actual repair PR or runtime release was demonstrated by this test command.

The Codex call retains the existing `exec --sandbox read-only --ephemeral
--ignore-user-config --output-schema` contract documented by the [official
developer commands reference](https://learn.chatgpt.com/docs/developer-commands).
No billing key or copied authentication file is introduced.
