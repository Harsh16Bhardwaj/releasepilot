# Two controlled rollout cases

Updated flow: use **Approve and launch** on each card. The single action merges
the approved SHA, builds/restarts the local app, collects the original baseline,
starts the chosen simulation and authorizes progression plus automatic restoration.
Choose Healthy for the first case or Drop after8% for the second. There are no
separate manual merge/deploy/permission steps. The older procedure below remains
as technical recovery detail; this update is the normal recording flow.

Preparation checkpoint: both latest real PR revisions were scanned by Codex and
classified progressive_rollout. The live console shows **Healthy rollout** (PR3,
Awaiting approval) and **Retention drop at20%** (PR4, independently editable queued
policy). Both saved drafts have3/8/20/45/75/100,30seconds,20pp engagement loss and
2seconds active-time loss. No release permissions or merge were performed.
Final project verification passed89 tests, typecheck and production build.

## Ready PRs

- [Healthy menu, PR3](https://github.com/Harsh16Bhardwaj/releasepilot-bite-demo/pull/3)
- [Retention experiment, PR4](https://github.com/Harsh16Bhardwaj/releasepilot-bite-demo/pull/4)

Both are real separate demo branches targeting main. Review/merge PR3 first;
PR4 then contains the remaining treatment-layout experiment. Do not merge either
automatically. The original staged recording worktree is preserved.

Both source worktrees passed TypeScript and clean production builds when prepared.
PR3 adds backwards-compatible engagement/active-time aggregates and read-only
server stage metadata. No new dependency, credential or database migration is added.

## What to choose on each job card

Open http://127.0.0.1:3300/, select a job and open **Policy**.

1. Apply **Simulation preset**: `3,8,20,45,75,100`, 30 seconds, eight completed
   sessions per available cohort, eight treatment requests, one breach window.
2. Use the metric dropdowns to choose **Engaged-session rate** and **Average active
   time**. Set adverse differences to **20 percentage points** and **2 seconds**.
3. Save. Approval is separate and binds this exact PR revision and policy.

These two metrics are selectable during recording, not permanently hardwired.
Each card can have a label/note and an independent saved policy, including a
queued job without an active release. Small sample policies are simulation-only.

## A — healthy progression

Review/merge PR3 using a GitHub merge commit. Stop the old Bite server, fetch
and check out the exact merged main in the baseline worktree, build and start:

```powershell
cd D:\ps5\demo-workspaces\bite
git fetch origin main
git switch --detach origin/main
npm.cmd run build
npm.cmd run bite:production
```

Run the healthy staged simulation from Agent settings: Flagsmith mode, 10 total
requests/sec, cohort enrichment enabled, batch24, duration600s, jitter0..0.1.
At0 it collects a finite original baseline. Once it drains, promptly record
separate progression/rollback permissions. The baseline must still be fresh.
The same run waits for real server stage IDs and collects one finite batch per
stage. It pauses arrivals to drain all sessions before the30-second comparison.

At3%, natural10rps cannot provide eight treatment sessions in30seconds. The demo
therefore chooses identities from real SDK cohorts to sample roughly12 original
and12 redesign visitors at each partial-exposure stage. This is explicitly
labelled cohort-enriched simulation, not population exposure or human preference.
All visitor calls and flag polling share one10rps request cap. Positive jitter
reduces the realized rate; it never permits bursts above the cap.

The controller advances only with complete, fresh, correctly attributed data.
30seconds is a minimum, not an unconditional countdown. SDK propagation and
sample collection can add time. At100%, compare with the frozen original baseline.

## Between cases

After the healthy release completes at100%, stop traffic and use its explicit
**Reset exposure** control (requires recorded restoration permission). Verify0%.
Then review/merge PR4, fetch/build/start its exact merged revision and collect a
new original baseline. No automatic reset, merge or release approval occurs.

## B — hold and incident at20%

Choose **stage-drop** simulation with the same request/sampling settings. It uses
healthy timed interactions at3% and8%. At20% and above only treatment visitors
engage less and send their final active heartbeat after roughly0.25..0.5seconds
instead of roughly4seconds. Server timestamps determine average active time;
no backdated client duration or fake dashboard value is submitted.

After a qualifying30second window, the selected guardrail breach stops further
progression and creates an incident with PR/SHA, stage, sample counts, measured
control/treatment values, thresholds and recovery status. With rollback permission
it restores the captured configuration; without it the release holds for review.
The incident card offers a JSON report download. The evaluator never reads the
simulator scenario to decide that a release failed.

## What is verified and what remains

Prepared PR source typechecks/builds pass. A real baseline smoke against the new
app on3102 completed24sessions, zero failures, zero assignment mismatches,
100% heartbeat coverage, about4.35seconds average active time and79.17% engagement.
159 HTTP calls over21.53seconds stayed within the shared10rps cap.

Deterministic tests verify healthy3/8 followed by measured20% loss, incident
contents, independent card thresholds and rejection of non-simulated low samples.
That is not a real approved release proof. Human merge/deployment/permissions and
the healthy/failing end-to-end run remain necessary before claiming demo completion.
