# Demo launch contract

The concrete adapter is `src/local-deploy.ts`. It exports approved source only
into ignored `.runtime/deployments/<mergeSHA>`, checks configuration identity,
uses trusted TypeScript/Vite entrypoints and the existing pinned local dependencies
without running repository npm hooks or Vite configuration. It replaces only a
verified project-owned Bite listener. Only SDK credentials and the internal control
secret enter the app process; management/GitHub credentials stay in the service.
The console offers one action plus a scenario selector. The service automatically
collects actual-SDK baseline sessions, then starts finite stage-aware simulation.
No launch has been invoked merely by installing this workflow.

`LaunchOrchestrator` supports only `Harsh16Bhardwaj/releasepilot-bite-demo` and the worker-owned environment. One explicit `approveAndLaunch(releaseId, scope)` records durable permissions for exact plan/version/head: merge, local deployment, progression and automatic restoration. It performs no external work in the HTTP request. The service must check the full live foundation gate before accepting this action.

Call `tick(job.id)` asynchronously. Persisted stages are preflight, merging, building, deploying, baseline, monitoring, completed and failed. Controller exposure permissions remain absent until verified clean merged deployment and fresh complete selected-metric baseline. The service skips ordinary controller ticks until the launch reaches monitoring. Restore authorization is then independently retained by the controller.

The injected `LaunchOperations` adapter owns real GitHub, build, deployment and baseline evidence. Merge must use GitHub's SHA-bound `PUT /pulls/{pr}/merge` with `merge_method: merge`; no endpoint/body can come from repository instructions. A timeout triggers remote read-back, and an already merged exact revision is reused. Subsequent build/deploy stages recheck PR head and merge SHA. Failures remain visible; no automatic permissions are inferred from test results.

Concrete local operations must validate the dedicated remote, build only approved bounded Bite files in an isolated ignored directory using trusted build/compiler configuration, avoid repository hooks/package scripts and copied credentials, and replace only a verifiably owned demo process. Deployment evidence must identify exact clean production merge SHA. Baseline evidence must come from real actual-SDK assigned HTTP sessions and bounded real metrics; adapters never substitute synthetic success.

After process restart acquire environment ownership and call `recover()`. Interrupted launches require explicit review rather than silently replaying merge/deploy. An unchanged, never-exposed proposal may resume only through explicit human `retry(jobId, scope)` after reviewing the failure and restoring the proposal to Awaiting approval. Preflight then reconciles actual merge status. No test in `tests/launch.test.ts` merges a PR or writes Flagsmith; injected doubles exercise durable authorization, stale revision refusal, timeout reconciliation, bad deployment/baseline rejection and restart behavior.
