import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID, createHash } from "node:crypto";
import { Flagsmith } from "@flagsmith/nodejs";
import { config } from "../config.js";
import { behaviour, visitorId, type TrafficOptions, type TrafficProgress } from "./simulator.js";

const random = (seed: string, n: number, label: string) => createHash("sha256").update(`${seed}:${n}:${label}`).digest().readUInt32BE(0) / 2 ** 32;
/** One shared FIFO for ALL local HTTP requests, including flags polling. */
export class RequestBudget {
  private chain: Promise<unknown> = Promise.resolve();
  private next = 0;
  count = 0;
  constructor(readonly rate: number, readonly seed: string, readonly jitter: number, readonly signal: AbortSignal,
    readonly now = () => performance.now(), readonly wait = (ms: number) => sleep(ms, undefined, { signal })) {}
  take() {
    const task = this.chain.then(async () => {
      this.signal.throwIfAborted();
      const due = Math.max(this.next, this.now());
      if (due > this.now()) await this.wait(due - this.now());
      this.signal.throwIfAborted();
      // Positive-only jitter keeps the declared rate an upper bound, not a burst allowance.
      this.next = Math.max(due, this.now()) + 1000 / this.rate * (1 + this.jitter * random(this.seed, this.count, "http-jitter"));
      this.count++;
    });
    this.chain = task.catch(() => {});
    return task;
  }
}
export function stagedBehaviour(seed: string, index: number, scenario: TrafficOptions["scenario"], version: string, exposure: number) {
  const degraded = scenario === "degraded" || (scenario === "stage_drop" && exposure >= 20);
  const pattern = behaviour(seed, index, scenario === "stage_drop" ? degraded ? "degraded" : "healthy" : scenario, version);
  return { ...pattern, activeSeconds: version === "redesign" && degraded ? 0.25 + random(seed, index, "dwell") * 0.25 : 4 + random(seed, index, "dwell") * 0.3 };
}

class IdentitySampler {
  readonly sdk: Flagsmith;
  private failure: Error | null = null;
  constructor(readonly p: TrafficProgress) {
    const cfg = config();
    if (!cfg.flagsmith.sdkKey || !cfg.flagsmith.rolloutSegmentId) throw Error("Cohort enrichment needs the dedicated local SDK and rollout segment configuration");
    this.sdk = new Flagsmith({ environmentKey: cfg.flagsmith.sdkKey, apiUrl: cfg.flagsmith.sdkUrl,
      enableLocalEvaluation: true, enableAnalytics: false, enableEvents: false, retries: 0,
      requestTimeoutSeconds: 5, environmentRefreshIntervalSeconds: 3600,
      onEnvironmentChange: error => { this.failure = error; } });
  }
  async sync(actual: any, signal: AbortSignal) {
    const cfg = config();
    for (let i = 0; i < 3; i++) {
      signal.throwIfAborted();
      await this.sdk.updateEnvironment();
      if (this.failure) throw Error("Sampling SDK refresh failed; refusing stale cohort enrichment");
      const env = await this.sdk.getEnvironment();
      const rule = env.project.segments.find(s => s.id === Number(cfg.flagsmith.rolloutSegmentId))?.rules[0]?.conditions[0];
      if (env.id === actual.environmentId && env.project.id === actual.projectId && rule?.operator === "PERCENTAGE_SPLIT" && Number(rule.value) === actual.percentage) return;
      await sleep(500, undefined, { signal });
    }
    throw Error("Sampling SDK scope/percentage does not match the actual app; traffic held");
  }
  async choose(seed: string, index: number, treatment: boolean, signal: AbortSignal) {
    for (let attempt = 0; attempt < 4000; attempt++) {
      signal.throwIfAborted();
      const id = visitorId(seed, index * 4000 + attempt);
      const flags = await this.sdk.getIdentityFlags(id);
      this.p.sampling!.identityEvaluations++;
      if (!flags.flags.menu_redesign) throw Error("Sampling SDK menu_redesign flag is missing");
      if (flags.isFeatureEnabled("menu_redesign") === treatment) return id;
    }
    throw Error("Could not find a real SDK identity for the requested cohort; no preview substitution made");
  }
  close() { return this.sdk.close(); }
}

export async function runBudgetedTraffic(options: TrafficOptions, runId: string, signal: AbortSignal, onProgress: (p: TrafficProgress) => void) {
  const started = performance.now(), deadline = started + (options.durationSeconds || 300) * 1000;
  const budget = new RequestBudget(options.rate, options.seed, options.jitter || 0, signal);
  const p: TrafficProgress = { attempted: 0, completed: 0, failed: 0, original: 0, redesign: 0, requests: 0, requestRate: 0,
    targetRequestsPerSecond: options.rate, requestBudget: options.rate * (options.durationSeconds || 300), elapsedSeconds: 0,
    durationSeconds: options.durationSeconds || 300, phase: "Waiting for actual stage", exposure: null, stageId: null, batches: 0,
    sampling: { skewed: !!options.oversampleTreatment, label: options.oversampleTreatment
      ? "SIMULATED / COHORT-ENRICHED: approximately 50% treatment among real SDK-eligible identities; not population exposure or human UX evidence"
      : "SIMULATED visitors with natural actual app assignment", identityEvaluations: 0, assignmentMismatches: 0, targetTreatmentShare: null } };
  const emit = () => { p.requests = budget.count; p.elapsedSeconds = (performance.now() - started) / 1000;
    p.requestRate = p.elapsedSeconds ? p.requests / p.elapsedSeconds : 0; onProgress({ ...p, sampling: { ...p.sampling! } }); };
  const request = async (path: string, jar: Record<string, string>, body?: unknown, preview?: string) => {
    await budget.take(); emit();
    const response = await fetch(options.baseUrl + path, { method: body === undefined ? "GET" : "POST", redirect: "error",
      headers: { "Content-Type": "application/json", "X-Bite-Simulation": "true", "X-Bite-Run": runId,
        ...(preview ? { "X-Bite-Preview": preview } : {}), Cookie: Object.entries(jar).map(([k,v]) => `${k}=${v}`).join("; ") },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
    for (const cookie of response.headers.getSetCookie()) { const [k,v] = cookie.split(";")[0].split("="); jar[k] = v; }
    if (!response.ok) throw Error(`Simulated visitor ${path}: HTTP ${response.status}`);
    return response.json();
  };
  let sampler: IdentitySampler | null = null;
  const outstanding = new Set<Promise<void>>();
  try {
    if (options.oversampleTreatment) sampler = new IdentitySampler(p);
    let lastBatchKey: string | null = null, index = 0;
    while (!signal.aborted && performance.now() < deadline && p.attempted < options.sessions) {
      let actual: any;
      try { actual = options.mode === "flagsmith" ? await request("/api/flags", {}) : { percentage: 50, stageId: "comparison" }; }
      catch (error) { if (signal.aborted) break; p.phase = "Waiting for reachable flag telemetry"; emit(); await sleep(1000, undefined, { signal }); continue; }
      const exposure = actual.percentage;
      if (!Number.isFinite(exposure) || actual.sdkRefreshFailed || (options.mode === "flagsmith" && actual.source !== "flagsmith")) {
        p.phase = "Held: actual SDK exposure is unavailable"; emit(); await sleep(1000, undefined, { signal }); continue;
      }
      p.exposure = exposure; p.stageId = actual.stageId || null;
      if (options.stageAware && exposure > 0 && (!actual.stageId || actual.releasePercentage !== exposure)) {
        p.phase = "Waiting for server-confirmed release context"; emit(); await sleep(500, undefined, { signal }); continue;
      }
      const key = options.stageAware ? exposure === 0 ? "baseline:0" : actual.stageId : `batch:${p.batches}`;
      if ((options.stageAware && key === lastBatchKey) || deadline - performance.now() < 35_000) {
        p.phase = "Batch drained: waiting for an actual stage change or the next manual run"; emit(); await sleep(1000, undefined, { signal }); continue;
      }
      if (sampler) await sampler.sync(actual, signal);
      p.sampling!.targetTreatmentShare = sampler ? exposure === 0 ? 0 : exposure === 100 ? 1 : 0.5 : null;
      lastBatchKey = key;
      p.batches!++; p.phase = "Finite stage batch: collecting real requests"; emit();
      const active = outstanding;
      const batchCount = Math.min(options.batchSessions || 24, options.sessions - p.attempted);
      const batchStarted = performance.now();
      for (let n = 0; n < batchCount && !signal.aborted; n++) {
        // Pace arrivals so each session's heartbeat can be sent near its actual
        // dwell boundary; a shared request budget still caps every HTTP request.
        const due = batchStarted + n * 7000 / options.rate;
        if (due > performance.now()) await sleep(due - performance.now(), undefined, { signal });
        const current = index++, desiredTreatment = exposure === 100 || (exposure > 0 && n % 2 === 1);
        const identity = sampler ? await sampler.choose(options.seed, current, desiredTreatment, signal) : visitorId(options.seed, current);
        p.attempted++;
        const visit = (async () => {
          const jar = { bite_visitor: identity };
          const mode = options.mode === "comparison" ? n % 2 ? "redesign" : "original" : undefined;
          const event = (name: string, itemId?: string) => request("/api/events", jar, { id: randomUUID(), name, itemId }, mode);
          try {
            const session = await request("/api/session", jar, undefined, mode);
            if (!["original", "redesign"].includes(session.version) || (options.mode === "flagsmith" && (session.source !== "flagsmith" || session.preview))) throw Error("Actual assignment unavailable; simulation held");
            p[session.version as "original"|"redesign"]++;
            if (sampler && (session.version === "redesign") !== desiredTreatment) p.sampling!.assignmentMismatches++;
            await request("/api/menu", jar, undefined, mode);
            await event("page_view");
            const b = stagedBehaviour(options.seed, current, options.scenario, session.version, exposure);
            await sleep(b.activeSeconds * 1000, undefined, { signal });
            await event("active_time");
            if (b.engage) await event("item_click", "smash");
            if (b.cart) await event("add_to_cart", "smash");
            if (b.checkout) await event("checkout_start");
            await request("/api/session/end", jar, {}, mode); p.completed++;
          } catch { p.failed++; }
          finally { emit(); }
        })();
        active.add(visit); void visit.finally(() => active.delete(visit));
      }
      p.phase = "Draining stage batch; new arrivals paused"; emit();
      await Promise.all(active);
      p.phase = "Batch drained: waiting for actual stage change"; emit();
      if (!options.stageAware) lastBatchKey = null;
    }
    p.phase = signal.aborted ? "Stopped" : "Complete: duration/session budget reached";
    emit(); return p;
  } catch (error) {
    if (!signal.aborted) throw error;
    await Promise.all(outstanding); p.phase = "Stopped"; emit(); return p;
  } finally { await Promise.all(outstanding); if (sampler) await sampler.close(); }
}
