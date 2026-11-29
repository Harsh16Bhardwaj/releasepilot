# ReleasePilot

A local release agent for Flagsmith, with **Bite**, a working food-ordering website, and **Traffic Lab**, a separate simulated-visitor service and comparison board. The controller and operator surface now have local implementation and safety tests. Real human-approved progression/rollback acceptance is still pending. See `docs/CONTROLLER-EVIDENCE.md` and `docs/IMPLEMENTATION-AGENT-STATUS.md`.

## Operations console

Latest demo flow: one **Approve and launch** action authorizes the exact displayed
revision and policy to merge, build/restart Bite locally, collect baseline traffic,
progress and restore automatically on a metric breach. Select Healthy or Stage drop
on the card before launching; stage traffic starts automatically. No separate merge,
deploy or rollback checkbox is needed. This is restricted to the dedicated demo
repository and simulation-only policy; missing evidence/deployment failures pause.
See [launch contract](docs/LAUNCH-CONTRACT.md). Older manual-merge/separate-permission
instructions below describe the previous workflow and are superseded here.

Run `npm.cmd run demo:up` to start the connected local services, then open
http://127.0.0.1:3300/. Actual PRs become reviewable job cards with source evidence,
editable exposure/duration/metric policies, scoped permissions, health/cohort
charts, repair PRs, refinement notes, simulation controls and durable history.
Intake defaults to every 10 seconds for one hour; approved monitoring survives
intake pause/expiry. Supported missing flag/telemetry gaps can generate stacked
repair PRs for human review. See [the operator guide](docs/OPERATIONS-CONSOLE.md)
for the complete flow and the distinction between static checks and live proof.

## Separate demonstration repository

Project/controller commits stay in this checkout. Run `npm.cmd run demo:prepare`
from a clean committed checkout to create independent baseline and redesign Git
worktrees under ignored `demo-workspaces/`. Only Bite sources are exported; no
credentials, operational databases or controller history are copied. See
[demo-kit/README.md](demo-kit/README.md) for the two branches, preview ports and
separate demo-PR workflow. Demonstration changes must never target this repository.

## Run Bite now

```powershell
npm ci --ignore-scripts
npm run bite
```

On this Windows installation use `npm.cmd` in place of `npm`.

- Website: http://127.0.0.1:3100/
- Redesign comparison: http://127.0.0.1:3100/?preview=redesign
- Original comparison: http://127.0.0.1:3100/?preview=original
- Health and build evidence: http://127.0.0.1:3100/api/health

Menu search, category/vegetarian/rating filters, favourites, item details, cart quantities, delivery calculation, delivery labels and simulated checkout work. The backend calculates prices, saves idempotent orders, deduplicates events and records server-assigned session versions in SQLite. No real payments or restaurant requests occur. The activity icon opens persisted event history.

Normal traffic receives actual Flagsmith assignment when configured; otherwise it safely receives the original. When Pilot control is configured, treatment also requires the authenticated release context. Preview links bypass assignment for separately labelled comparison and never prove a rollout. Both styles are included for review; the controller wiring exists locally, while the supported demonstration PR and approved live acceptance remain pending.

Production mode: `npm run build`, then `npm run bite:production`. Builds include commit/dirty metadata. Development or dirty builds are not reported as ready for an approved rollout. Runtime data lives under `.runtime/bite/` and is ignored by Git.

## Traffic Lab

Run Bite in one terminal and the separate simulator service in another:

```powershell
npm run bite
npm run traffic:server
```

Open http://127.0.0.1:3100/lab to start/stop healthy, neutral or degraded visitor scenarios and inspect live comparison metrics and persisted run history. On this machine use `npm.cmd` instead of the PowerShell `npm` wrapper.

Comparison mode explicitly previews original/redesign at 50/50 and is excluded from rollout evidence. Flagsmith mode asks Bite to choose actual visitor versions; absent credentials it honestly produces only the original. Simulation settings live in the separate Traffic Lab database and are never sent to the metrics evaluator. Both modes generate real local HTTP requests and clearly labelled simulated sessions.

Standalone simulator (does not need the lab service):

```powershell
npm.cmd run traffic -- --scenario healthy --mode comparison --sessions 120 --rate 5 --seed 42
```

Stable seeded identities and decisions repeat across runs; observed network latency is naturally variable. Explicit simulated session endings or 30 seconds of inactivity finalize sessions. Metrics use completed sessions, count cart conversions once per session, distinguish missing/one-cohort/stale data, and freeze closed windows. Errors mean HTTP 5xx; P95 uses measured API request durations. Comparison does not establish real human preference.

`GET /api/metrics?from=<epoch-ms>&to=<epoch-ms>&runId=<id>&includePreview=true` reads a bounded cohort window. Preview inclusion must be explicit; default queries exclude it. Optional `build`, `releaseId` and `stageId` narrow the scope. The authenticated controller assigns release/stage context to new non-preview sessions; browser-supplied context cannot qualify. Empty data is not zero-percent failures. Frozen historical metrics expose their age instead of pretending to remain fresh.

Run history persists in `.runtime/traffic/lab.sqlite`. Only one run can be active. Stop cancels scheduled visits and outstanding requests. A hard-killed run is marked interrupted on the next service start, without automatically resuming it. HTTP-only simulation is implemented; browser automation remains unavailable in Work settings.

## Agent setup

```powershell
npm ci --ignore-scripts
Copy-Item .env.example .env
# Fill local .env in your editor; never paste keys into the chat or repository.
codex login
npm run doctor -- --repo owner/repository
npm run discover -- --repo owner/repository
npm run analyze -- --repo owner/repository --pr 123
npm run flagsmith:probe -- --repo owner/repository
npm run gate -- --repo owner/repository
```

On this Windows installation PowerShell resolves `npm` to a wrapper that strips forwarded option names. Use **`npm.cmd`** in the commands above (for example `npm.cmd run analyze -- --repo owner/repository --pr 123`) to preserve arguments. This is verified locally; no global shell configuration is changed.

`npm.cmd run pilot -- --repo owner/repository` runs diagnostics, then starts the local operator service and watcher even before the first PR exists. The default intake session polls every 10 seconds for one hour; configure it in Agent management. Missing foundation proofs keep it in observer mode: polling, analysis, evidence and proposals remain available, while release permissions and additional exposure require the full live gate. No release receives permission automatically.

## Controller setup and recovery

1. Configure the existing dedicated Free Flagsmith project and menu segment, local GitHub access and ChatGPT Codex login using the setup above. Keep all credentials local. Never point this demo at production.
2. In `.env`, set `FLAGSMITH_ROLLOUT_SEGMENT_ID`, `BITE_DEPLOYMENT_URL=http://127.0.0.1:3100` and a locally generated `PILOT_CONTROL_SECRET` of at least 32 characters. Both services read the same local `.env`; never use a `VITE_` variable for this secret. The menu segment must start at 0%.
3. Start the existing Bite baseline and Traffic Lab with `npm.cmd run bite:production` and `npm.cmd run traffic:server` in separate terminals. Watching does not require a PR or merged treatment build. Later exposure requires reviewed code, passing `npm.cmd run check`/`npm.cmd test`, and `npm.cmd run build` from a clean exact merged demo revision. Dirty/development/unmerged/wrong-SHA builds cannot start a rollout.
4. Run `npm.cmd run pilot -- --repo owner/repository` and open http://127.0.0.1:3300/ before creating the demo PR if desired. The watcher detects the future PR and records its real GitHub bundle/profile plus validated analysis. The dashboard reports missing readiness proofs explicitly. `npm.cmd run gate -- --repo owner/repository` checks foundation evidence; repair missing/expired proofs rather than editing artifacts. Human release permissions and every additional-exposure write recheck the full live gate for the exact release revision. Existing authorized restoration remains available if foundation evidence expires.
5. The watcher persists PR revisions, validated analyses and failed jobs. Create proposals only from validated `progressive_rollout` analyses for `menu_redesign`. Edit exposure stages before approval. Read the exact revision/scope and select progression and restoration permissions separately. No checkbox is preselected. PR #1's infrastructure analysis is blocked and cannot create a rollout.
6. Before exposure, generate >=50 completed Flagsmith original sessions on the clean merged build, within the previous 120 seconds, with no active baseline sessions. Comparison previews cannot qualify. During stages use Flagsmith traffic mode, not comparison mode. Default thresholds are demo policies: >=30 seconds, >=50 complete sessions per available group, 120-second insufficient-volume hold, two consecutive >=15-point cart-rate losses, or >5% treatment request errors after >=50 requests. The 100% comparison uses a frozen pre-release baseline.

The controller database is `.runtime/controller.sqlite`; repo analysis databases remain separate. Environment ownership is global across repository workers. The operator page uses loopback Host checks, same-origin checks, a session cookie and CSRF tokens for mutations. Its event stream reloads persisted state on reconnect. The internal Bite interface authenticates the service secret, rejects browser Origin headers, binds the clean build and assigns release/stage only on new non-preview sessions.

Stop foreground services with Ctrl+C. After a crash, restart the same command with the same local configuration. Active releases enter Held. Review journalled intents, remote state and deployment in the operator page, then use **Review restart reconciliation**. Unresolved remote drift is refused; repair it explicitly without overwriting another actor. A successful review returns to Awaiting approval; the human must record fresh permissions before observation resumes. Never delete the database to erase incidents. Rollback failures remain open. Probe restoration remains the separate `flagsmith:probe --restore` / `flagsmith:verify-app -- --restore` workflow above.

Known limits: browser visual QA, real approved healthy/failing controller releases, clean-install acceptance and broader repository/deployment support remain unverified. The repair worker reports static checks separately from full build/runtime acceptance. Only exact GitHub merge-commit builds are accepted; squash/rebase cases without matching merge SHA require manual review. Pilot implements the dedicated local Bite adapter, not arbitrary production deployment automation.

Use a real public PR with <=40 changed text files and <=320KB UTF-8 context. Local Git Credential Manager authentication is reused automatically; a read-only token is optional. The analysis command reads metadata, diff and complete changed head files plus selected root documents, removing duplicate baseline documents when their changed head file is already included. Missing/binary patches and oversized bundles are rejected. Only analyze repositories you intend to inspect.

## Flagsmith setup and live proof

```powershell
npm.cmd run flagsmith:setup
npm.cmd run flagsmith:probe -- --repo Harsh16Bhardwaj/releasepilot
# With Bite running, verify actual app assignments and active-session recovery:
npm.cmd run flagsmith:verify-app
```

Provisioning creates a separate Free organisation/project, leaving existing projects untouched. Generated SDK/environment settings stay in ignored `.runtime/flagsmith/connection.env`; nonempty local environment settings take precedence. The management endpoint is `api.flagsmith.com`, and the SDK defaults to `edge.api.flagsmith.com`. Separate endpoints matter: the management-host evaluation document lagged during testing. Cloud v2 override creation uses numeric environment IDs and typed values. Setup reruns preserve existing targets and refuse publishing a missing override for a nonzero segment.

The app integration proof temporarily changes the dedicated `menu_redesign` segment from 0% to 50% and restores it in `finally`. It sends 200 actual HTTP sessions with real Flagsmith assignments; those visitors remain clearly simulated. Recovery is journalled in `.runtime/flagsmith/app-probe-recovery.json`; use `npm.cmd run flagsmith:verify-app -- --restore` if interrupted. Unexpected drift stops restoration for inspection. This proves configuration/app recovery, not an approved autonomous release.

Bite checks treatment sessions against the locally evaluated flag on requests and ends a session if it is no longer eligible. The visible page checks every five seconds, then refreshes after a confirmed change. SDK polling defaults to 15 seconds (about 23040 reads over four days for one running app). Recovery is verified after propagation, never claimed instantaneous. Session events retain their original variant; refresh creates a new session.

Use a dedicated disposable project/environment. **Flagsmith Cloud Free is now the selected path**; self-hosting remains a fallback. Cloud uses `FLAGSMITH_MANAGEMENT_URL=https://api.flagsmith.com/api/v1/`; self-hosting uses `http://localhost:8000/api/v1/`. Do not add a card, enable overages or upgrade to unblock this project. Organisation API keys use `FLAGSMITH_AUTH_SCHEME=Api-Key`; user API tokens use `Token`. Both stay in local `.env`. A separate **server-side SDK key** is needed for local evaluation and can be provisioned through authorized account setup. Management/environment/SDK keys are distinct. Never commit them.

1. Create a disabled test feature named `releasepilot_probe` (or configure `FLAGSMITH_PROBE_FLAG`).
2. In that feature's target environment create a **feature-specific segment** with exactly one Percentage Split condition, no other conditions, and an enabled override for this feature. Start at 0%.
3. Configure API base URL, project ID, environment key, server-side SDK key, probe segment ID and test feature in `.env`.
4. Set `FLAGSMITH_PROBE_DISPOSABLE=true` only for this test scope. This is explicit authorization for the probe's 5/25/50/100% changes and restoration, not for future releases.
5. Run `flagsmith:probe`. It saves original rules and SDK identity results; changes the same segment; reads back each change; evaluates 1,000 fixed identities locally using the official SDK; checks nested cohorts; restores the original rules and verifies recovery. Local evaluation avoids 1,000 remote evaluation calls per stage.

The adapter supports only this simple feature-specific split. Conflicting overrides, dependencies or unsupported evaluation behaviour should fail the proof, not be silently corrected. The probe makes no feature creation, deletion, deployment or PR mutation requests.

If interrupted or restoration is unresolved:

```powershell
npm run flagsmith:probe -- --repo owner/repository --restore
```

Keep the original `.env` scope. Inspect `.runtime/<owner>/<repository>/probe-recovery.json` if restoration is refused. Unexpected remote rule drift requires manual review; don't overwrite it blindly. After repairing access, repeat restoration and the full probe. Do not delete the runtime database to erase unresolved work.

## Instructions, memory and separation

`agent-workspace/AGENTS.md` and its `.agents/skills/` files define the agent. Context is assembled from GitHub data for every fresh Codex call and supplied through stdin. JSON Schema plus evidence checks reject fabricated paths, line numbers and stale SHA results. SQLite holds commit-bound profiles, previous analyses, failed jobs, probe snapshots and proofs. Reports are readable exports, not approval or executable memory.

Codex runs locally with the current ChatGPT login, an ephemeral read-only session and ignored user config; the child environment excludes API billing keys and integration credentials. The trusted prompt explicitly forbids repository code/tool execution. Read-only sandboxing is not a complete defense against malicious repository text: no supplied repository is trusted as instructions, and broader untrusted-repository support requires additional sandbox/tool-denial verification. No auth files are copied or exported. Do not move local ChatGPT credentials into public CI.

The Flagsmith API adapter is separate from AI analysis. Credentials are never added to context. Known environment secrets and common token patterns are redacted before reports/prompts; this is defense in depth, not a guarantee that arbitrary secret formats in source are detectable.

## Verification and status

```powershell
npm run check
npm test
```

Tests exercise revision/evidence validation, credential exclusion, targeting transforms, SQLite deduplication, worker ownership, concurrent API retries, order pricing, late-session events and React search/cart/checkout against the real HTTP backend. DOM interaction tests use jsdom; they do not establish visual browser QA. These do **not** replace live Flagsmith proofs. Runtime reports expire after 24 hours for gate purposes. See `docs/SPRINTS.md` for subsequent requirements.

Configuration failure exits nonzero with a repair hint. Codex limits/unavailability produce a persisted failed analysis; no fabricated or cached result is presented as new. Stop foreground commands with Ctrl+C; after a write-probe interruption, run restoration before another probe.

Official references: [Codex automation](https://learn.chatgpt.com/docs/non-interactive-mode), [Flagsmith SDK](https://docs.flagsmith.com/integrating-with-flagsmith/sdks/server-side), [management authentication](https://docs.flagsmith.com/integrating-with-flagsmith/flagsmith-api-overview/management-api/authentication), [targeting segments](https://docs.flagsmith.com/flagsmith-concepts/segments).
