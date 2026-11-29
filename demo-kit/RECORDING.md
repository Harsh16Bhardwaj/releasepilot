# Ready-to-record experiment — 28 November 2026

29 November update: the full management console and connected launcher supersede
the older plain operator surface. Run `npm.cmd run demo:up`, then follow
[the operations guide](../docs/OPERATIONS-CONSOLE.md). A separate draft rehearsal
PR now exercises automatic safeguard repair. The original recording branch's
three staged files remain untouched; its commit/publish trigger below still works.

## Separation and current state

- ReleasePilot service/source: `D:\ps5`, project branch `efficiency/release-controller`.
- Demo remote: https://github.com/Harsh16Bhardwaj/releasepilot-bite-demo
- Only demo `main` has been pushed, baseline `90c3516`.
- Demo recording worktree: `D:\ps5\demo-workspaces\bite-redesign`, branch
  `efficiency/record-menu-redesign`, starts at baseline. Three UI files are staged.
  The redesign has deliberately NOT been committed, pushed or made into a PR.
- Original archived upgrade branch/tag `demo-redesign-v1` remains intact.
- SDK and shared service secret are in ignored local configuration; Bite has no
  management credentials. `npm.cmd run demo:configure` repairs this connection.

## Services

- Bite baseline: http://127.0.0.1:3100/
- Original comparison for filming without adding measurement traffic:
  http://127.0.0.1:3100/?preview=original
- Traffic Lab: http://127.0.0.1:3100/lab (separate backend on 3200).
- ReleasePilot operator: http://127.0.0.1:3300/

Pilot was started and verified in observer mode with no PR; it is safe to wait
for the recording. If it is already running, do not start a second worker.
After stopping it, the exact fresh-agent command, from `D:\ps5`, is:

```powershell
npm.cmd run pilot -- --repo Harsh16Bhardwaj/releasepilot-bite-demo
```

No chat context is supplied. Workspace instructions, local config and fresh
GitHub data drive the analysis. Polling is every 15 seconds. Observer mode is
expected before the PR exists; it never grants rollout permission by itself.

## Your recording trigger

Review the staged diff, then commit in the **demo** worktree:

```powershell
cd D:\ps5\demo-workspaces\bite-redesign
git diff --cached --stat
git commit -m "feat(bite): enable refreshed menu behind menu_redesign"
cd D:\ps5
npm.cmd run demo:publish
```

`demo:publish` refuses uncommitted work, the wrong branch, the project remote or
an empty change. It pushes the recording branch and creates/reuses its demo PR.
It does NOT merge, approve or deploy it. Git push alone does not create a PR;
the helper performs that separate GitHub action.

Watch the operator for discovered PR, analysis job and code evidence. A validated
progressive `menu_redesign` analysis automatically creates an Awaiting approval
proposal, without granting any permission. Blocked analyses create no proposal;
existing approved work is never replaced silently. Analysis
can take longer than one polling interval. A valid result is not guaranteed to
be progressive: missing evidence or an unsafe change must be blocked visibly.
The bundle includes bounded unchanged Bite SDK/fallback/metric source at the
exact PR head, clearly separate from changed files; no repository code executes.

## After analysis: explicit merge and deployment

Review the plan; the owner merges the PR using a regular **merge commit** on
GitHub. This demo adapter requires the exact merged commit (not squash/rebase).
An unmerged or dirty build cannot expose the feature. Stop the old baseline
server before replacing it, then use the baseline worktree:

```powershell
cd D:\ps5\demo-workspaces\bite
git fetch origin main
git switch --detach origin/main
npm.cmd run build
npm.cmd run bite:production
```

This fetches a human-merged revision; no local or remote PR merge is automated.
Controller process stays running in its separate project checkout. Its polling,
not a git hook, handles analysis; its deployment checks use `/api/health`.

## Baseline and controlled traffic

Before recording release permissions, collect an actual Flagsmith baseline on
the clean merged build while exposure is still 0%:

```powershell
cd D:\ps5
npm.cmd run traffic -- --scenario healthy --mode flagsmith --sessions 80 --rate 20 --seed 42
```

Let this finite batch complete. Show UI comparison pages with `preview=original`
so an unfinished browser session does not make the measurement window incomplete.
Review the automatically prepared proposal; record human progression and
restoration permissions separately. The agent checks merged deployment, baseline
and actual SDK propagation before applying its first stage.

Once Observing is visible, start continuous-volume **simulated** workload through
Traffic Lab (Flagsmith mode, healthy scenario, 50 visits/sec, up to 20000 visits).
The low initial 5% cohort needs enough volume. The default 120-session comparison
is too small. For a failing experiment choose degraded treatment independently
in Traffic Lab; never send that scenario to the evaluator.

The default 30-second/sample gates and two-window product rule require real
elapsed time. No video clock or fake metrics can replace them. Missing data
holds. Demo metrics model behavior; they cannot prove humans prefer the design.

## Verification performed in preparation

- New demo repo created, baseline only pushed; staged recording diff is 3 UI files.
- Local SDK/control configuration generated without printing values or copying
  management credentials to the app.
- Fresh real test-flag probe: 5/25/50/100% => 62/235/487/1000 of 1000 stable
  identities, read-back/SDK propagation and baseline restoration passed.
- Bite clean baseline build `90c3516`; actual original Flagsmith session, SDK
  freshness and 0% menu segment verified.
- Owner-connected Pilot starts, authenticates, polls the empty demo repo and
  exposes operator state. Missing PR/analysis is honestly displayed as observer
  mode, not a passed release gate.
- Typecheck and 44 local tests passed at preparation, including rejection of
  permission recording with missing proofs, exact-head support evidence and
  automatic proposals that grant neither permissions nor mutation intents.

No recording PR, human merge/permission or real controller rollout has happened
yet. Browser automation is disabled in Work settings; HTTP/service validation
is not browser acceptance. Fresh live proofs expire after 24 hours; rerun the
dedicated probe if recording later. Do not erase journals/databases to bypass a hold.
