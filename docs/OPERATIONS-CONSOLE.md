# ReleasePilot operations console

## Start and review locally

From `D:\ps5`:

```powershell
npm.cmd run demo:up
```

This starts/reuses Bite on 3100, the independent Traffic Lab on 3200 and the
operations console on 3300. It verifies the service identity and watched repo,
does not kill unrelated listeners, and stops only its own children on Ctrl+C.
It creates no PR, merge or release permission. Local setup remains
`npm.cmd run demo:configure`; credentials are never entered in the dashboard.

- Console: http://127.0.0.1:3300/
- Original UI for filming: http://127.0.0.1:3100/?preview=original
- Traffic Lab: http://127.0.0.1:3100/lab

To start only the agent, from its trusted project workspace:

```powershell
npm.cmd run pilot -- --repo Harsh16Bhardwaj/releasepilot-bite-demo
```

Agent management defaults to a 10-second interval and one hour of new-PR intake.
Pause or expiry stops intake, not approved monitoring or authorized recovery.
Restart the intake session in Agent management when needed. GitHub rate limits
and integration failures remain visible and apply backoff.

## Operator workflow

1. **Review queue:** actual GitHub revisions become durable job cards. Open the
   selected job's Summary and Evidence; source text is inert, not executable HTML.
2. **Scan:** Codex reads a fresh bounded context, classifies impact and assesses
   flag/fallback and selected telemetry paths. Runtime health is checked separately.
   A failed scan keeps its failure history; Retry scan explicitly starts another
   bounded batch without approving anything.
3. **Repair:** missing flag or selected instrumentation schedules a restricted
   code worker. It generates exact-head replacements, performs static checks and
   opens a stacked repair PR targeting the original PR branch. Generated repair
   heads are excluded from intake to prevent recursive repair loops.
4. **Refine:** submit a specific instruction on a supported job. It is persisted
   and processed asynchronously. Safe menu refinements may produce another
   reviewable repair revision; they do not replace source commits or grant release
   permission. Notes, proposed edits and checks remain in the audit trail.
5. **Review code:** follow the source and repair PR links. Human merge of a
   stacked repair into its source branch causes the source PR to be rescanned.
   Then review/merge the final source PR into demo main using a merge commit.
6. **Policy:** edit exposure stages, observation duration, sample floor, maximum
   wait, consecutive adverse windows and thresholds. Choose cart conversion,
   checkout starts, bounce and/or P95 latency. Technical 5xx protection remains
   mandatory. Units and bounds are displayed; changed plans invalidate approval.
7. **Deploy and authorize:** build/start the exact clean human-merged demo revision,
   generate a fresh 0% baseline, and explicitly authorize progression and recovery
   separately. Watching, code generation and PR publication are not approvals.
8. **Observe:** stage ladder, actual SDK exposure, cohort bars, measurement history,
   sample progress and reasons explain advance, hold or restoration. Stop/review
   controls and unresolved incidents remain available.

## What the repair worker can change

The first adapter supports the known Bite structure, same-repository PRs and a
configured Flagsmith environment. It preserves server-issued identity assignment
and the original UI path. Selected business metrics use the existing SQLite
collector. Missing server instrumentation can use pinned open-source `prom-client`
with a trusted bounded npm-lock overlay; no target install hooks/scripts run.

Unknown stacks, forks, missing supported SDK setup, incompatible package versions
or unexplained dependency changes require setup/review. The worker does not
pretend arbitrary repositories work automatically. Source/hash/path/secret and
TypeScript syntax checks are reported separately from full application builds,
tests and live coverage, which require trusted review and deployment. See
[REPAIR-WORKER.md](REPAIR-WORKER.md) for exact boundaries.

## Connected experiment

Use the console's separate Simulation section or Traffic Lab. Select actual
Flagsmith assignment, not comparison, for rollout evidence. Scenario configuration
stays in Traffic Lab; the evaluator consumes only persisted attributed metrics.
Healthy and degraded scenarios send real local HTTP session/event requests.
Degraded treatment reduces engagement, cart additions and checkout starts, while
control behavior stays identical for the same seed. P95 and errors are measured;
client delays do not manufacture server latency or failures.

At the initial 5%, use sufficient volume (for example 50 visits/sec) to obtain
the configured treatment sample count. Start a finite completed original baseline
before recording permissions, then sustained traffic after Observing appears.
Preview sessions never qualify. Missing, stale, incomplete or misattributed data
holds. The policy is a demonstration, not statistical proof of human preferences.

## Reviewable rehearsal, kept separate

`npm.cmd run demo:repair-rehearsal -- --publish` prepares a separate draft PR in
the demo repository. Its rendering deliberately ignores the server version. The
watcher should detect that gap and open a safeguard PR; no merge or release is
performed. The original recording worktree still has its three staged UI files.

The rehearsal draft is https://github.com/Harsh16Bhardwaj/releasepilot-bite-demo/pull/1.
Do not merge the deliberately unsafe source directly. Its first revision was
still gated due to a fixture newline mismatch; the agent correctly classified
that revision as progressive. The corrected rehearsal revision `ed788dd` actually
removes the gate. Both results remain in history; no analysis is fabricated.
The live worker subsequently opened stacked repair PR #2, restoring the exact
server-version selector. Review that PR first; no PR has been merged. See
[observed evidence](OPERATIONS-EVIDENCE.md) for the full commands and boundaries.

Browser automation is disabled in this Work environment. HTTP and DOM interaction
tests verify wiring/behavior but do not establish screenshot or real-browser QA.
