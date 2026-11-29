# Operations console and repair rehearsal — 29 November 2026

This records observed local/live results, not a production-readiness claim.

## Local checks

| Command | Result |
| --- | --- |
| `npm.cmd test` | Final suite: 75 passed, zero failed, approximately 12.3 seconds. |
| `npm.cmd run check` | Passed TypeScript validation. |
| `npm.cmd run build` | Passed; 2152 modules. Project build metadata correctly reflects its checkout state. |
| `git diff --check` | Passed. |
| `npm.cmd run demo:up` | Started Bite 3100, Traffic Lab 3200 and Pilot 3300; real identity/repository readiness checks passed. |

DOM tests exercise real console scripts with controlled HTTP fixtures: empty
state, navigation, inert repository markup, policy drafts surviving refresh,
numeric/metric policy saves, unchecked scoped permissions, repair checks and
feedback, watcher controls and explicit retries. Controller/repair transport
doubles verify logic and failure paths, not external integrations.

An initial DOM test teardown closed the document before command refresh completed;
the fixture now waits for the console's idle state. Final suite passed without
unhandled rejections. No screenshot/visual acceptance is claimed: the browser
tool reports local browser use disabled in Work settings.

## Real GitHub and Codex workflow

1. `npm.cmd run demo:repair-rehearsal -- --publish` created a distinct draft
   [source PR #1](https://github.com/Harsh16Bhardwaj/releasepilot-bite-demo/pull/1).
   The original recording worktree's three staged files were preserved.
2. The first rehearsal revision `77ea19b` was still gated because the preparation
   recipe used a newline-sensitive replacement. Codex correctly classified the
   actual code as progressive and found all five metric paths. The recipe was
   corrected; revision `ed788dd` really sets `const redesigned = true`.
3. The 10-second watcher detected the changed head, built fresh evidence and
   obtained a real validated Codex analysis classified **needs_flag**. Its finding:
   flag rollback could update the session while the UI continued rendering redesign.
4. The service automatically queued the restricted repair worker. Full-file
   generation initially timed out. Repair output now supports bounded unique
   before/after edits tied to the provided SHA256 hash, rather than regenerating
   the large App file. Explicit retry retained the failed history.
5. Codex generated the anchored repair; static checks passed and the worker opened
   [stacked repair PR #2](https://github.com/Harsh16Bhardwaj/releasepilot-bite-demo/pull/2)
   into `efficiency/rehearsal-unguarded-menu`, without modifying/merging source PR #1.
6. GitHub read-back verified source SHA
   `ed788ddda63d5be2944e0edb95ce221f12d39ce2`, repair head
   `ea51c9715b0fd5605ec43736b92f26be6f7eded3`, open/unmerged state, and exactly one
   changed file. The diff changes only:

```diff
- const redesigned = true;
+ const redesigned = session?.version === "redesign";
```

The worker reports revision/source, path/secret/syntax and static adapter checks
as passed. Full trusted build/tests and runtime coverage remain explicitly
**not_run** on the job and PR. No merge, release approval or flag write occurred.
Prom-client dependency overlay is implemented/tested; this particular live repair
needed no new library because all chosen metrics already had a SQLite pipeline.

The first scan also exposed an unsupported `uniqueItems` output-schema keyword.
The schema was corrected, with duplicates checked by the local validator. Retry
scan used the authenticated operator endpoint; no database proof was fabricated.
CLI errors now summarize structured failures rather than echoing source context.

## Real connected simulation

The authenticated console traffic proxy started a finite run in **Flagsmith**
mode, healthy scenario, seed `ops-console-check`, 80 sessions at 20 visits/sec.
Run ID: `fb83f790-6881-4912-9b71-93fa411cd63b`.

- 80 completed, zero failed; 80 original / zero redesign, matching real 0% SDK
  exposure. No preview assignment was used.
- A real metrics query by run/build returned Flagsmith-only, simulated sessions,
  frozen completed-session data: cart 38.75%, checkout starts 25%, bounce 17.5%,
  observed request P95 approximately 3.735ms.
- `rolloutEligible` was false because this was an unscoped connection check,
  not a human-approved release/stage. Missing treatment was not treated as success.
- Degraded treatment changes actual engagement/cart/checkout event probabilities;
  control is unchanged for a seed. Errors and latency remain measured, not fabricated.

At final observation: intake every 10 seconds, one-hour session active, actual
menu exposure 0%, repair awaiting human review, no active traffic run. Runtime
state may change after this dated observation; inspect the console on resume.

## Still required

Human review/merge of the repair into its source branch, review/merge of the source
PR, trusted full checks, exact clean merged deployment, fresh baseline and separate
progression/restoration permissions precede real controller rollout acceptance.
Healthy and failing human-approved controller releases, live crash recovery,
browser QA and fresh-machine acceptance remain unproven. General repositories or
missing supported SDK setup are not silently treated as supported.
