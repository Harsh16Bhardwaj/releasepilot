import { createServer } from "node:http";
import { dashboard } from "./operator-dashboard.js";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  Controller,
  ControllerStore,
  approvalScope,
  type Adapter,
  type Plan,
  type Release,
  type Window,
} from "./controller.js";
import { root, redact, type Config } from "./config.js";
import { GitHub } from "./github.js";
import { Store } from "./store.js";
import { analyze } from "./analysis.js";
import { LaunchOrchestrator } from './launch.js';
import { LocalDemoDeploy } from './local-deploy.js';
import { runTraffic, validateOptions } from './traffic/simulator.js';
import { randomUUID } from 'node:crypto';
import { proposeFromAnalysis,materializePendingProposal as materializeReadyProposal } from "./proposal.js";
import { RepairWorker, REPAIR_PREFIX } from "./repair-worker.js";
import {
  selectedMetrics,
  repairNeeded,
  refinementAllowed,
} from "./repair-selection.js";
import {
  normalizePolicy,
  policyDefaults,
  policySchema,
  demoPreset,
} from "./policy.js";
import {
  initializeFeedback,
  feedbackRows,
  recordFeedback,
  updateWatcher,
  watcherActive,
  retryAnalysis,
  editJob,
  saveJobPolicy,jobPolicyDraft,
} from "./operator-state.js";
import { foundationGate, recordBundleProof, withFoundation } from "./gate.js";
import {
  FlagsmithManagement,
  cleanRules,
  withPercentage,
} from "./flagsmith.js";

function localUrl(value: string, fallback: string) {
  const u = new URL(value || fallback);
  if (
    u.protocol !== "http:" ||
    u.hostname !== "127.0.0.1" ||
    u.username ||
    u.password ||
    u.search ||
    u.hash
  )
    throw Error("Pilot application URL must be plain loopback HTTP");
  return u;
}
export async function startPilot(
  repo: string,
  cfg: Config,
  github: GitHub,
  analysisStore: Store,
  runtime = join(root, ".runtime"),
) {
  const port = Number(process.env.PILOT_PORT || 3300);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error("Invalid PILOT_PORT");
  const origin = `http://127.0.0.1:${port}`;
  const secret = process.env.PILOT_CONTROL_SECRET || "";
  if (secret.length < 32)
    throw Error(
      "Set a local PILOT_CONTROL_SECRET of at least 32 characters in .env for both Bite and Pilot; never paste it into chat",
    );
  const bite = localUrl(cfg.deploymentUrl, "http://127.0.0.1:3100");
  const store = new ControllerStore(join(runtime, "controller.sqlite"));
  const environment =
    String(cfg.flagsmith.projectId) + ":" + cfg.flagsmith.environmentKey;
  // The lock key is hashed by the adapter scope; never persist a raw environment key.
  const { createHash } = await import("node:crypto");
  const environmentId = createHash("sha256")
    .update(cfg.flagsmith.url + "|" + environment)
    .digest("hex");
  try {
    store.lock(environmentId);
  } catch (e) {
    store.close();
    throw e;
  }
  store.recover(environmentId);
  initializeFeedback(store);
  const watcherKey = "watcher:" + repo;
  const savedWatcher = store.db
    .prepare("SELECT body FROM cursors WHERE key=?")
    .get(watcherKey) as { body: string } | undefined;
  let watcher = updateWatcher(
    savedWatcher ? JSON.parse(savedWatcher.body) : undefined,
  );
  const saveWatcher = () =>
    store.db
      .prepare("INSERT OR REPLACE INTO cursors VALUES(?,?)")
      .run(watcherKey, JSON.stringify(watcher));
  saveWatcher();
  const presetKey = "proposal-preset:" + repo;
  let proposalPreset =
    (
      store.db
        .prepare("SELECT body FROM cursors WHERE key=?")
        .get(presetKey) as { body: string } | undefined
    )?.body === "demo"
      ? "demo"
      : "general";
  let repairing = false,
    drainingFeedback = false;
  function repairPolicy(pr: number, head: string) {
    return normalizePolicy(
      jobPolicyDraft(store,`${repo}:${pr}:${head}`)?.policy||
      store
        .all()
        .find(
          (r) =>
            r.plan.repo === repo && r.plan.pr === pr && r.plan.head === head,
        )?.plan.policy,
    );
  }
  function enqueueRepair(
    bundle: Awaited<ReturnType<GitHub["bundle"]>>,
    analysis: any,
    key: string,
    feedback?: string,
  ) {
    const policy = repairPolicy(bundle.pr, bundle.headSha),
      metrics = selectedMetrics(policy);
    if (!refinementAllowed(analysis, metrics, feedback))
      throw Error(
        "Repair requires a missing safeguard or explicit refinement of a supported menu rollout; other blocked changes require manual review",
      );
    const release = store
      .all()
      .find(
        (r) =>
          r.plan.repo === repo &&
          r.plan.pr === bundle.pr &&
          r.plan.head === bundle.headSha,
      );
    const history = release
      ? (
          store.db
            .prepare(
              "SELECT body FROM audit WHERE release_id=? AND kind='evaluation' ORDER BY sequence DESC LIMIT 30",
            )
            .all(release.id) as any[]
        ).map((r) => JSON.parse(r.body))
      : [];
    const repair = repairWorker.enqueue({
      bundle,
      analysis,
      metrics,
      metricContext: { policy, latest: history[0] || null, history },
      feedback,
      parentJobKey: key,
    });
    store.audit("", "repair_enqueued", {
      jobKey: key,
      repairId: repair.id,
      selectedMetrics: metrics,
    });
    return repair;
  }
  let stopped = false,
    syncing = false,
    lastSync: number | null = null,
    error: string | null = null,
    nextSync = 0,
    commanding = false;
  const token = randomBytes(32).toString("hex");
  const menuCfg = {
    ...cfg,
    flagsmith: {
      ...cfg.flagsmith,
      segmentId: cfg.flagsmith.rolloutSegmentId,
      flag: "menu_redesign",
    },
  };
  if (!/^\d+$/.test(menuCfg.flagsmith.segmentId)) {
    store.close();
    throw Error("FLAGSMITH_ROLLOUT_SEGMENT_ID required");
  }
  const api = new FlagsmithManagement(menuCfg);
  const repairWorker = new RepairWorker(
    repo,
    cfg,
    github,
    join(runtime, "controller.sqlite"),
  );
  let health: {
    checkedAt: number | null;
    bite: any;
    flags: any;
    traffic: any;
    error: string | null;
  } = { checkedAt: null, bite: null, flags: null, traffic: null, error: null };
  let readiness = await foundationGate(analysisStore, cfg, github);
  let checkingGate = false;
  const releaseGates = new Map<
    string,
    Awaited<ReturnType<typeof foundationGate>>
  >();
  async function refreshReadiness() {
    if (checkingGate || stopped) return;
    checkingGate = true;
    try {
      const readings = await Promise.allSettled([
        app("/api/health"),
        app("/api/flags"),
        traffic("/status"),
      ]);
      health = {
        checkedAt: Date.now(),
        bite: readings[0].status === "fulfilled" ? readings[0].value : null,
        flags: readings[1].status === "fulfilled" ? readings[1].value : null,
        traffic:
          readings[2].status === "fulfilled"
            ? {
                ...readings[2].value,
                label: "Simulation — not rollout evidence",
              }
            : null,
        error:
          readings
            .filter((r) => r.status === "rejected")
            .map((r) => redact(String((r as PromiseRejectedResult).reason)))
            .join("; ") || null,
      };
      readiness = await foundationGate(analysisStore, cfg, github);
      for (const r of store
        .all()
        .filter(
          (r) => r.plan.repo === repo && r.plan.environment === environmentId,
        ))
        releaseGates.set(
          r.id,
          await foundationGate(analysisStore, cfg, github, {
            pr: r.plan.pr,
            head: r.plan.head,
          }),
        );
    } finally {
      checkingGate = false;
    }
  }
  let managementEnvironmentId: string | null = null;
  async function app(path: string, method = "GET", value?: unknown) {
    const response = await fetch(new URL(path, bite), {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        "Content-Type": "application/json",
        "X-Pilot-Control": secret,
      },
      ...(value !== undefined ? { body: JSON.stringify(value) } : {}),
    });
    if (!response.ok)
      throw Error(`Bite ${path.split("?")[0]} HTTP ${response.status}`);
    return response.json() as Promise<any>;
  }
  async function traffic(path: string, method = "GET", value?: unknown) {
    if (!["/status", "/start", "/stop"].includes(path))
      throw Error("Unknown simulation operation");
    const r = await fetch("http://127.0.0.1:3200" + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json" },
      ...(value !== undefined ? { body: JSON.stringify(value) } : {}),
    });
    const data = await r.json();
    if (!r.ok)
      throw Error(
        `Traffic Lab HTTP ${r.status}: ${redact(String(data.error || "request failed"))}`,
      );
    return data;
  }
  function window(value: any): Window {
    return {
      from: value.query.from,
      to: value.query.to,
      build: value.query.build,
      releaseId: value.query.releaseId,
      stageId: value.query.stageId,
      frozen: value.frozen,
      fresh: !value.freshness.stale,
      eligible: value.quality.rolloutEligible,
      simulatedOnly:
        value.quality.simulatedSessions > 0 &&
        value.quality.simulatedSessions ===
          value.cohorts.original.sessions + value.cohorts.redesign.sessions,
      control: {
        completed: value.cohorts.original.completed,
        cartRate: value.cohorts.original.cartRatePercent,
        checkoutRate: value.cohorts.original.checkoutRatePercent,
        bounceRate: value.cohorts.original.bounceRatePercent,
        p95Latency: value.cohorts.original.p95Ms,
        engagementRate: value.cohorts.original.engagementRatePercent,
        avgActiveSeconds: value.cohorts.original.avgActiveSeconds,
      },
      treatment: {
        completed: value.cohorts.redesign.completed,
        cartRate: value.cohorts.redesign.cartRatePercent,
        requests: value.cohorts.redesign.requests,
        errors: value.cohorts.redesign.errors,
        checkoutRate: value.cohorts.redesign.checkoutRatePercent,
        bounceRate: value.cohorts.redesign.bounceRatePercent,
        p95Latency: value.cohorts.redesign.p95Ms,
        engagementRate: value.cohorts.redesign.engagementRatePercent,
        avgActiveSeconds: value.cohorts.redesign.avgActiveSeconds,
      },
    };
  }
  const adapter: Adapter = {
    read: async () => {
      const current = await api.read();
      const flags = await app("/api/flags");
      if (managementEnvironmentId === null)
        managementEnvironmentId = String(
          (
            await api.request(
              `environments/${encodeURIComponent(cfg.flagsmith.environmentKey)}/`,
            )
          ).id,
        );
      if (
        !flags.featureId ||
        flags.defaultEnabled !== false ||
        String(current.feature) !== String(flags.featureId) ||
        String(flags.projectId) !== cfg.flagsmith.projectId ||
        String(flags.environmentId) !== managementEnvironmentId
      )
        throw Error(
          "Management segment, disabled menu flag and SDK environment must match before mutation",
        );
      return cleanRules(current.rules);
    },
    desired: (original, p) => withPercentage(original as any, p),
    write: async (value) => {
      const release = store
        .all()
        .find(
          (r) =>
            r.plan.repo === repo &&
            r.plan.environment === environmentId &&
            ["Applying", "Rolling back"].includes(r.state),
        );
      if (!release) throw Error("Owned active release action required");
      if (release.state === "Rolling back") {
        // Existing authorized restoration remains available even when proof ages out.
        await api.apply(value as any);
      } else
        await withFoundation(
          analysisStore,
          cfg,
          github,
          { pr: release.plan.pr, head: release.plan.head },
          () => api.apply(value as any),
        );
    },
    propagated: async (p) => {
      const expected =
        p === null
          ? Number(
              (
                store.all().find((r) => r.plan.repo===repo&&r.plan.environment===environmentId&&['Rolling back','Rollback failed','Held'].includes(r.state)&&r.original!==null)
                  ?.original as any
              )?.[0]?.conditions?.[0]?.value,
            )
          : p;
      for (let i = 0; i < 3; i++) {
        const f = await app("/api/flags");
        if (
          f.source === "flagsmith" &&
          !f.sdkRefreshFailed &&
          f.lastSdkUpdate &&
          Date.now() - f.lastSdkUpdate <= 45_000 &&
          f.percentage === expected
        )
          return true;
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
      return false;
    },
    context: async (value) => {
      await app("/api/internal/release-context", "POST", value);
      if (value === null) {
        const session = await app("/api/session");
        if (
          session.version !== "original" ||
          session.source !== "flagsmith" ||
          session.preview
        )
          throw Error("Application original-session recovery unverified");
      }
    },
    deployment: async (plan) => {
      const pr = await github.get(`/repos/${repo}/pulls/${plan.pr}`);
      const health = await app("/api/health");
      return {
        merged: pr.merged === true,
        head: pr.head.sha,
        mergeSha: pr.merge_commit_sha,
        commit: health.commit,
        dirty: health.dirty,
        mode: health.mode,
        ready: health.rolloutReady === true,
      };
    },
    baseline: async (build, now, policy = policyDefaults) => {
      const m = await app(
        `/api/metrics?from=${now - policy.maxWaitSeconds * 1000}&to=${now - 1000}&build=${build}`,
      );
      const w = window(m);
      w.eligible = m.quality.flagsmithOnly && !m.quality.previewIncluded;
      return w;
    },
    window: async (r, from, to) =>
      window(
        await app(
          "/api/metrics?" +
            new URLSearchParams({
              from: String(from),
              to: String(to),
              build: r.build!,
              releaseId: r.id,
              stageId: `${r.id}:${r.stage}`,
            }),
        ),
      ),
  };
  const controller = new Controller(store, adapter);
  const deployer=new LocalDemoDeploy(repo,cfg);
  const launches=new LaunchOrchestrator(store,{
    preflight:async plan=>{
      await withFoundation(analysisStore,cfg,github,{pr:plan.pr,head:plan.head},()=>{});
      let flags=await app('/api/flags');
      if(flags.percentage!==0){const previous=store.all().find(release=>release.plan.repo===repo&&release.plan.environment===environmentId&&release.state==='Completed'&&store.authorized(release,'rollback'));if(previous){await controller.rollback(previous,'Restore completed release before next approved launch');flags=await app('/api/flags');}}
      if(flags.source!=='flagsmith'||flags.sdkRefreshFailed||flags.percentage!==0)throw Error('Launch needs verified original 0% exposure');
    },
    getPR:async plan=>{const pr=await github.get(`/repos/${repo}/pulls/${plan.pr}`);if(pr.head?.repo?.full_name!==repo||pr.base?.repo?.full_name!==repo||pr.base.ref!=='main')throw Error('Launch supports same-repository PRs into main only');return {head:pr.head.sha,merged:pr.merged===true,mergeSha:pr.merge_commit_sha};},
    merge:async(plan,head)=>{const result=await deployer.api.request(`/repos/${repo}/pulls/${plan.pr}/merge`,'PUT',{sha:head,merge_method:'merge'});if(!result.merged)throw Error('GitHub refused the approved merge');},
    build:async(plan,sha)=>{const result=await deployer.build(plan,sha);return{commit:result.commit,dirty:false,mode:'production',path:result.directory};},
    deploy:async artifact=>await deployer.deploy({directory:artifact.path,commit:artifact.commit}) as any,
    health:async()=>app('/api/health'),
    baseline:async(release,health)=>{
      if(!normalizePolicy(release.plan.policy).simulationOnly)throw Error('Automatic baseline generation is restricted to simulation-only demo policies');
      const running=await traffic('/status');if(running.active){await traffic('/stop','POST',{});for(let i=0;i<20;i++){if(!(await traffic('/status')).active)break;await new Promise(resolve=>setTimeout(resolve,250));}if((await traffic('/status')).active)throw Error('Previous traffic run did not stop cleanly');}
      await app('/api/internal/release-context','POST',null);
      const batch=await runTraffic(validateOptions({baseUrl:bite.origin,mode:'flagsmith',scenario:'healthy',rate:10,rateUnit:'requests',stageAware:true,oversampleTreatment:true,batchSessions:24,sessions:24,durationSeconds:60,jitter:0,seed:'launch-'+release.id}),randomUUID(),new AbortController().signal,()=>{});
      if(batch.failed||batch.completed<24)throw Error('Automatic original baseline requests did not all complete');
      await new Promise(resolve=>setTimeout(resolve,1300));
      const w=await adapter.baseline(health.commit,Date.now(),normalizePolicy(release.plan.policy));
      return{build:w.build,frozen:w.frozen,fresh:w.fresh,simulatedOnly:w.simulatedOnly===true,controlCompleted:w.control.completed,availableMetrics:Object.keys(normalizePolicy(release.plan.policy).metrics).filter(metric=>typeof (w.control as any)[metric]==='number')};
    },
  });
  launches.recover();
  async function sync() {
    if (syncing || stopped || !watcherActive(watcher)) return;
    syncing = true;
    try {
      const cursor = store.db
        .prepare("SELECT body FROM cursors WHERE key=?")
        .get(repo) as any;
      const etags = cursor ? JSON.parse(cursor.body) : {};
      for (const page of await github.pollPRs(etags)) {
        if (page.etag) etags[String(page.page)] = page.etag;
        for (const pr of page.items || []) {
          if (!watcherActive(watcher)) break;
          if (
            typeof pr.head?.ref === "string" &&
            pr.head.ref.startsWith(REPAIR_PREFIX)
          )
            continue;
          if (!pr.head?.sha || !Number.isSafeInteger(pr.number)) continue;
          const key = `${repo}:${pr.number}:${pr.head.sha}`;
          store.db
            .prepare(
              "INSERT OR IGNORE INTO ingestion(key,body,state) VALUES(?,?,'pending')",
            )
            .run(
              key,
              JSON.stringify({
                pr: pr.number,
                head: pr.head.sha,
                title: redact(String(pr.title || "Pull request #" + pr.number)),
                url: `https://github.com/${repo}/pull/${pr.number}`,
                headRef: pr.head.ref || null,
                observedAt: Date.now(),
              }),
            );
        }
      }
      if (watcherActive(watcher))
        store.db
          .prepare("INSERT OR REPLACE INTO cursors VALUES(?,?)")
          .run(repo, JSON.stringify(etags));
      lastSync = Date.now();
      error = null;
    } catch (e: any) {
      error = redact(String(e));
      nextSync = Math.max(
        Date.now() + watcher.intervalSeconds * 1000,
        e.retryAt || 0,
      );
    } finally {
      syncing = false;
    }
  }
  let analyzing = false;
  async function analyzeNext() {
    if (analyzing || stopped) return;
    const job = store.db
      .prepare(
        "SELECT * FROM ingestion WHERE instr(key,?)=1 AND state IN ('pending','failed') AND attempts<3 AND COALESCE(json_extract(body,'$.retryAt'),0)<=? AND key NOT IN (SELECT job_key FROM operator_jobs WHERE archived=1) ORDER BY json_extract(body,'$.pr'), rowid DESC LIMIT 1",
      )
      .get(repo + ":", Date.now()) as any;
    if (!job) return;
    analyzing = true;
    try {
      store.db
        .prepare(
          "UPDATE ingestion SET state='analyzing',attempts=attempts+1 WHERE key=?",
        )
        .run(job.key);
      const detail = JSON.parse(job.body);
      const bundle = await github.bundle(detail.pr);
      if (bundle.headSha !== detail.head)
        throw Error("PR revision changed before analysis");
      const draft=jobPolicyDraft(store,job.key);
      const scanPolicy =
        draft?.policy?normalizePolicy(draft.policy):proposalPreset === "demo"
          ? demoPreset.policy
          : repairPolicy(detail.pr, detail.head);
      Object.assign(bundle.policy, {
        ...(draft?{stages:draft.percentages}:(proposalPreset === "demo"
          ? { stages: demoPreset.percentages }
          : {})),
        observeSeconds: scanPolicy.observeSeconds,
        maxWaitSeconds: scanPolicy.maxWaitSeconds,
        minSessions: scanPolicy.minSessions,
        minTreatmentRequests: scanPolicy.minTreatmentRequests,
        simulationOnly: scanPolicy.simulationOnly,
        selectedMetrics: selectedMetrics(scanPolicy),
        metricThresholds: scanPolicy.metricThresholds,
      });
      recordBundleProof(analysisStore, bundle);
      const result = await analyze(bundle, cfg, analysisStore);
      store.db
        .prepare("UPDATE ingestion SET state='completed',body=? WHERE key=?")
        .run(JSON.stringify({ ...detail, error: null, result }), job.key);
      store.audit("", "analysis_completed", {
        pr: detail.pr,
        head: detail.head,
        classification: result.classification,
      });
      // Local proposal creation has no permission/write authority. Its failures
      // are audited separately and must not turn validated analysis into failure.
      const archived=store.db.prepare('SELECT 1 FROM operator_jobs WHERE job_key=? AND archived=1').get(job.key);
      if(!archived)proposeFromAnalysis(
        store,
        repo,
        environmentId,
        result,
        proposalPreset === "demo" ? demoPreset : undefined,
      );
      if (!archived&&
        repairNeeded(
          result,
          selectedMetrics(repairPolicy(detail.pr, detail.head)),
        )
      ) {
        try {
          enqueueRepair(bundle, result, job.key);
        } catch (e) {
          store.audit("", "repair_enqueue_failed", {
            jobKey: job.key,
            error: redact(String(e)),
          });
        }
      }
    } catch (e) {
      const failedDetail = JSON.parse(job.body);
      store.db
        .prepare("UPDATE ingestion SET state='failed',body=? WHERE key=?")
        .run(
          JSON.stringify({
            ...failedDetail,
            error: redact(String(e)),
            failedAt: Date.now(),
            retryAt: Date.now() + (job.attempts + 1) * 15_000,
          }),
          job.key,
        );
      store.audit("", "analysis_failed", {
        key: job.key,
        error: redact(String(e)),
      });
    } finally {
      analyzing = false;
    }
  }
  store.db
    .prepare("UPDATE ingestion SET state='failed' WHERE state='analyzing'")
    .run();
  const clients = new Set<import("node:http").ServerResponse>();
  function materializePendingProposal(){return materializeReadyProposal(store,repo,environmentId,proposalPreset==='demo'?demoPreset:undefined);}
  async function drainFeedback() {
    if (drainingFeedback || stopped) return;
    const request = feedbackRows(store, repo)
      .reverse()
      .find((r) => r.kind === "refine" && r.state === "pending");
    if (!request) return;
    drainingFeedback = true;
    try {
      const job = store.db
        .prepare("SELECT body FROM ingestion WHERE key=? AND state='completed'")
        .get(request.jobKey) as { body: string } | undefined;
      if (!job) throw Error("Validated source job missing");
      const detail = JSON.parse(job.body),
        bundle = await github.bundle(request.pr);
      if (bundle.headSha !== request.head)
        throw Error(
          "Source revision changed; refinement requires fresh analysis",
        );
      const repair = enqueueRepair(
        bundle,
        detail.result,
        request.jobKey,
        request.text,
      );
      store.db
        .prepare(
          "UPDATE operator_feedback SET state='queued',repair_id=? WHERE id=?",
        )
        .run(repair.id, request.id);
    } catch (e) {
      store.db
        .prepare("UPDATE operator_feedback SET state='failed' WHERE id=?")
        .run(request.id);
      store.audit("", "refine_failed", {
        id: request.id,
        reason: redact(String(e)),
      });
    } finally {
      drainingFeedback = false;
    }
  }
  function snapshot() {
    const releases = store.all().filter((r) => r.plan.repo === repo);
    const feedback = feedbackRows(store, repo);
    const rawJobs = store.db
      .prepare(
        "SELECT key,state,attempts,body FROM ingestion WHERE instr(key,?)=1 ORDER BY rowid DESC LIMIT 50",
      )
      .all(repo + ":") as any[];
    const repairs = repairWorker.list();
    const metadata = store.db
      .prepare("SELECT * FROM operator_jobs")
      .all() as any[];
    const jobCards = rawJobs
      .filter((job) => !metadata.find((m) => m.job_key === job.key)?.archived)
      .map((job) => {
        const detail = JSON.parse(job.body),
          release = releases.find(
            (r) => r.plan.pr === detail.pr && r.plan.head === detail.head,
          );
        return {
          key: job.key,
          pr: detail.pr,
          head: detail.head,
          commit: detail.head,
          title:
            metadata.find((m) => m.job_key === job.key)?.label ||
            detail.title ||
            `Pull request #${detail.pr}`,
          label: metadata.find((m) => m.job_key === job.key)?.label || null,
          url: detail.url || `https://github.com/${repo}/pull/${detail.pr}`,
          state: job.state,
          analysisState: job.state,
          error: job.state === "failed" ? detail.error || null : null,
          attempts: job.attempts,
          result: detail.result || null,
          summary:
            detail.result?.summary ||
            (job.state === "failed" ? detail.error : null) ||
            null,
          releaseId: release?.id || null,
          launch: release ? launches.list().find(job=>job.releaseId===release.id)||null : null,
          policyDraft: jobPolicyDraft(store,job.key),
          release: release || null,
          notes: feedback.filter(
            (n) => n.jobKey === job.key && n.kind === "note",
          ),
          repair:
            repairs.find(
              (r) =>
                r.parentJobKey === job.key ||
                (r.sourcePr === detail.pr && r.sourceHead === detail.head),
            ) || null,
        };
      });
    return {
      repo,
      launches:launches.list(),
      demoPreset,
      proposalPreset,
      policyDefaults,
      policySchema,
      health,
      jobCards,
      repairs,
      notes: feedback.filter(
        (n) =>
          n.kind === "note" &&
          !metadata.find((m) => m.job_key === n.jobKey)?.archived,
      ),
      refineRequests: feedback.filter(
        (n) =>
          n.kind === "refine" &&
          !metadata.find((m) => m.job_key === n.jobKey)?.archived,
      ),
      foundation: readiness,
      mode: readiness.passed
        ? "Release gates available"
        : "Observer only — release permissions/exposure blocked",
      watcher: {
        ...watcher,
        pollIntervalSeconds: watcher.intervalSeconds,
        sessionDurationSeconds: watcher.durationSeconds,
        expired: Date.now() >= watcher.expiresAt,
        intakeActive: watcherActive(watcher),
        lastSync,
        error,
        syncing,
        analyzing,
        nextSync,
      },
      environment: environmentId,
      releases: store
        .all()
        .filter((r) => r.plan.repo === repo && r.state !== "Archived")
        .map((r) => {
          const latest = store.db
            .prepare(
              "SELECT body FROM audit WHERE release_id=? AND kind='evaluation' ORDER BY sequence DESC LIMIT 1",
            )
            .get(r.id) as { body: string } | undefined;
          return {
            ...r,
            plan: { ...r.plan, policy: normalizePolicy(r.plan.policy) },
            approvalScope: approvalScope(r),
            foundation: releaseGates.get(r.id) || null,
            latestWindow: latest ? JSON.parse(latest.body) : null,
            metricHistory: (
              store.db
                .prepare(
                  "SELECT at,body FROM audit WHERE release_id=? AND kind='evaluation' ORDER BY sequence DESC LIMIT 30",
                )
                .all(r.id) as any[]
            ).map((v) => ({ at: v.at, ...JSON.parse(v.body) })),
          };
        }),
      jobs: jobCards,
      incidents: (
        store.db
          .prepare(
            "SELECT i.*,r.body AS report FROM incidents i LEFT JOIN incident_reports r ON i.id=r.id ORDER BY i.rowid DESC LIMIT 100",
          )
          .all() as any[]
      )
        .filter((i) => releases.some((r) => r.id === i.release_id))
        .map((i) => ({
          ...i,
          report: i.report ? JSON.parse(i.report) : null,
          reportUrl: `/api/incidents/${i.id}/report`,
        })),
      audit: store.db
        .prepare("SELECT * FROM audit ORDER BY sequence DESC LIMIT 100")
        .all(),
    };
  }
  const server = createServer(async (req, res) => {
    let ownsCommand = false;
    const reply = (code: number, value: unknown) => {
      res.writeHead(code, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(JSON.stringify(value));
    };
    if (
      req.headers.host !== `127.0.0.1:${port}` ||
      (req.headers.origin && req.headers.origin !== origin) ||
      req.headers["sec-fetch-site"] === "cross-site"
    ) {
      reply(403, { error: "Same-origin loopback access required" });
      return;
    }
    try {
      const path = new URL(req.url || "/", origin).pathname;
      if (req.method === "GET" && path === "/") {
        res.writeHead(200, {
          "Content-Type": "text/html",
          "Cache-Control": "no-store",
          "Content-Security-Policy":
            "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
          "Set-Cookie": `pilot_session=${token}; HttpOnly; SameSite=Strict; Path=/`,
        });
        res.end(dashboard);
        return;
      }
      const cookie = req.headers.cookie
        ?.split(";")
        .some((s) => s.trim() === `pilot_session=${token}`);
      if (!cookie) {
        reply(401, { error: "Open operator page first" });
        return;
      }
      if (req.method === "GET" && path === "/api/state") {
        reply(200, { ...snapshot(), csrf: token });
        return;
      }
      const incidentRoute = /^\/api\/incidents\/([a-f0-9-]{36})\/report$/.exec(
        path,
      );
      if (req.method === "GET" && incidentRoute) {
        const incident = store.db
          .prepare(
            "SELECT i.release_id,r.body FROM incidents i JOIN incident_reports r ON i.id=r.id WHERE i.id=?",
          )
          .get(incidentRoute[1]) as
          { release_id: string; body: string } | undefined;
        if (!incident || store.get(incident.release_id).plan.repo !== repo)
          throw Error("Unknown incident report");
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          "Content-Disposition": `attachment; filename="releasepilot-incident-${incidentRoute[1]}.json"`,
        });
        res.end(incident.body);
        return;
      }
      if (req.method === "GET" && path === "/api/traffic/status") {
        reply(200, await traffic("/status"));
        return;
      }
      if (req.method === "GET" && path === "/api/stream") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
        });
        res.write("data: refresh\n\n");
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
      }
      if (
        req.method !== "POST" ||
        req.headers["content-type"] !== "application/json" ||
        req.headers["x-pilot-csrf"] !== token
      ) {
        reply(403, { error: "Authenticated JSON command required" });
        return;
      }
      if (commanding || controller.busy) {
        reply(409, { error: "Controller action in progress; retry command" });
        return;
      }
      commanding = true;
      ownsCommand = true;
      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
        if (Buffer.byteLength(raw) > 16_384) throw Error("Body too large");
      }
      const body = JSON.parse(raw || "{}");
      if(path==="/api/job-policy") {
        reply(200,saveJobPolicy(store,repo,environmentId,body));
        return;
      }
      if (path === "/api/job" || path === "/api/archive") {
        reply(200, editJob(store, repo, body, path === "/api/archive"));
        return;
      }
      if (path === "/api/proposal-preset") {
        if (!["demo", "general"].includes(body.preset))
          throw Error("Unknown proposal preset");
        proposalPreset = body.preset;
        store.db
          .prepare("INSERT OR REPLACE INTO cursors VALUES(?,?)")
          .run(presetKey, proposalPreset);
        store.audit("", "proposal_preset_changed", {
          repo,
          preset: proposalPreset,
        });
        reply(200, { proposalPreset });
        return;
      }
      if (path === "/api/retry-analysis") {
        reply(200, retryAnalysis(store, repo, body));
        return;
      }
      if (path === "/api/retry-repair") {
        if (typeof body.repairId !== "string")
          throw Error("Repair ID required");
        reply(200, repairWorker.retry(body.repairId));
        return;
      }
      if (path === "/api/watcher") {
        watcher = updateWatcher(watcher, body);
        saveWatcher();
        nextSync = 0;
        store.audit("", "watcher_updated", { repo, ...watcher });
        reply(200, { watcher });
        return;
      }
      if (
        path === "/api/note" ||
        path === "/api/refine" ||
        path === "/api/repair"
      ) {
        reply(
          200,
          recordFeedback(
            store,
            repo,
            path === "/api/note" ? "note" : "refine",
            body,
          ),
        );
        return;
      }
      if (path === "/api/traffic/start" || path === "/api/traffic/stop") {
        reply(
          200,
          await traffic(
            path.endsWith("/start") ? "/start" : "/stop",
            "POST",
            body,
          ),
        );
        return;
      }
      if (path === "/api/sync") {
        await sync();
        reply(200, {
          synced: watcherActive(watcher),
          intakeActive: watcherActive(watcher),
          reason: watcherActive(watcher)
            ? null
            : "Watcher is paused or intake session expired",
        });
        return;
      }
      if (path === "/api/create") {
        const job = store.db
          .prepare(
            "SELECT body FROM ingestion WHERE key=? AND state='completed'",
          )
          .get(`${repo}:${body.pr}:${body.head}`) as any;
        if (!job) throw Error("Validated analysis for this revision required");
        const analysis = JSON.parse(job.body).result;
        if (body.flag !== analysis.flag.key || body.flag !== "menu_redesign")
          throw Error("Plan flag must match validated supported analysis");
        const plan: Plan = {
          repo,
          pr: body.pr,
          head: body.head,
          environment: environmentId,
          flag: body.flag,
          percentages: body.percentages,
          policy: normalizePolicy(body.policy),
        };
        reply(200, store.create(plan, analysis.classification));
        return;
      }
      const r = store.get(body.id);
      if (r.plan.repo !== repo || r.plan.environment !== environmentId)
        throw Error("Release outside service scope");
      if (path === "/api/launch" || path === "/api/approve") {
        if(!['healthy','stage_drop'].includes(body.scenario||'healthy'))throw Error('Choose a supported simulation scenario');
        await withFoundation(
          analysisStore,
          cfg,
          github,
          { pr: r.plan.pr, head: r.plan.head },
          () => {const previous=launches.list().find(job=>job.releaseId===r.id);return previous?.state==='failed'?launches.retry(previous.id,body.scope):launches.approveAndLaunch(r.id,body.scope);},
        );
        store.db.prepare('INSERT OR REPLACE INTO cursors VALUES(?,?)').run('launch-simulation:'+r.id,JSON.stringify({scenario:body.scenario||'healthy',started:false}));
      } else if (path === "/api/plan") {
        const revised = store.revise(r.id, {
          ...r.plan,
          percentages: body.percentages ?? r.plan.percentages,
          policy: normalizePolicy(body.policy ?? r.plan.policy),
        });
        if (
          JSON.stringify(selectedMetrics(r.plan.policy)) !==
          JSON.stringify(selectedMetrics(revised.plan.policy))
        ) {
          const key = `${repo}:${r.plan.pr}:${r.plan.head}`,
            row = store.db
              .prepare(
                "SELECT body FROM ingestion WHERE key=? AND state='completed'",
              )
              .get(key) as { body: string } | undefined;
          if (
            row &&
            repairNeeded(
              JSON.parse(row.body).result,
              selectedMetrics(revised.plan.policy),
            )
          )
            recordFeedback(store, repo, "refine", {
              jobKey: key,
              text:
                "Policy change: add missing source instrumentation for selected guardrails " +
                selectedMetrics(revised.plan.policy).join(", ") +
                ". Preserve feature fallback and require human review of any repair PR.",
            });
        }
      } else if (path === "/api/hold") {
        controller.hold(r, "Operator hold");
      } else if (path === "/api/reconcile") {
        await controller.reconcile(r.id);
      } else if (path === "/api/rollback") {
        await controller.rollback(r, "Operator requested rollback");
      } else {
        reply(404, { error: "Unknown command" });
        return;
      }
      reply(200, { ok: true });
    } catch (e) {
      reply(400, { error: redact(String(e)) });
    } finally {
      if (ownsCommand) commanding = false;
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  let cycling = false,
    nextController = 0,nextReadiness=0;
  const deploymentChecks=new Map<string,number>();
  const interval = setInterval(() => {
    if (cycling || stopped || commanding) return;
    cycling = true;
    void (async () => {
      try {
        if (Date.now() >= nextSync) {
          nextSync = Date.now() + watcher.intervalSeconds * 1000;
          void sync();
        }
        if (!commanding && Date.now() >= nextController) {
          nextController = Date.now() + 1000;
          if(Date.now()>=nextReadiness){nextReadiness=Date.now()+10_000;void refreshReadiness();}
          for (const r of store.all().filter((r) => r.plan.repo === repo)) {
            const launch=launches.list().find(job=>job.releaseId===r.id);
            if(launch&&launch.state!=='monitoring'&&launch.state!=='completed')continue;
            if (r.state === "Waiting for deployment") {
              if(Date.now()-(deploymentChecks.get(r.id)||0)<10_000)continue;deploymentChecks.set(r.id,Date.now());
              try {
                await withFoundation(
                  analysisStore,
                  cfg,
                  github,
                  { pr: r.plan.pr, head: r.plan.head },
                  () => {},
                );
              } catch (e) {
                controller.hold(r, redact(String(e)));
                continue;
              }
            }
            await controller.tick(r.id);
            const current=store.get(r.id),settingRow=store.db.prepare('SELECT body FROM cursors WHERE key=?').get('launch-simulation:'+r.id) as {body:string}|undefined;
            if(settingRow){const settings=JSON.parse(settingRow.body);
              if(current.state==='Observing'&&!settings.started){await traffic('/start','POST',{baseUrl:bite.origin,mode:'flagsmith',scenario:settings.scenario,rate:10,rateUnit:'requests',stageAware:true,oversampleTreatment:true,batchSessions:24,sessions:20000,durationSeconds:600,jitter:0,seed:'42'});settings.started=true;store.db.prepare('UPDATE cursors SET body=? WHERE key=?').run(JSON.stringify(settings),'launch-simulation:'+r.id);store.audit(r.id,'launch_traffic_started',{scenario:settings.scenario,requestsPerSecond:10});}
              if(settings.started&&['Completed','Rolled back','Rollback failed','Held'].includes(current.state))await traffic('/stop','POST',{});
            }
          }
        }
        void analyzeNext();
        if(!launches.busy){const launch=launches.list().find(job=>!['completed','failed'].includes(job.state));if(launch)void launches.tick(launch.id).catch(error=>store.audit(launch.releaseId,'launch_error',{error:redact(String(error))}));}
        materializePendingProposal();
        void drainFeedback();
        if (!repairing) {
          repairing = true;
          void repairWorker
            .tick()
            .catch((e) => {
              store.audit("", "repair_worker_error", {
                error: redact(String(e)),
              });
            })
            .finally(() => {
              repairing = false;
            });
        }
        for (const client of clients) client.write("data: refresh\n\n");
      } catch (e) {
        error = redact(String(e));
      } finally {
        cycling = false;
      }
    })();
  }, 1000);
  console.log(
    `ReleasePilot operator: ${origin}/ — no release is approved automatically.`,
  );
  await new Promise<void>((resolve) => {
    const stop = () => {
      stopped = true;
      clearInterval(interval);
      for (const c of clients) c.end();
      server.close(() => resolve());
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  while (
    cycling ||
    analyzing ||
    syncing ||
    checkingGate ||
    repairing ||
    drainingFeedback
  )
    await new Promise((resolve) => setTimeout(resolve, 100));
  repairWorker.close();
  store.close();
}
