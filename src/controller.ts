import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { repository } from "./config.js";
import { redact } from "./config.js";
import { incidentReport } from "./incident-report.js";
import {
  normalizePolicy,
  type PolicyInput,
  type RolloutPolicy,
} from "./policy.js";

export type State =
  | "Watching"
  | "Analyzing"
  | "Awaiting approval"
  | "Waiting for deployment"
  | "Applying"
  | "Observing"
  | "Completed"
  | "Held"
  | "Rolling back"
  | "Rolled back"
  | "Rollback failed"
  | "Archived";
// Archived is an explicit local cancellation for never-exposed proposals.
export interface Plan {
  repo: string;
  pr: number;
  head: string;
  environment: string;
  flag: string;
  percentages: number[];
  policy?: PolicyInput;
}
export interface Release {
  id: string;
  plan: Plan;
  version: number;
  state: State;
  stage: number;
  reason: string;
  original: unknown;
  expected: unknown;
  started: number;
  windowEnd: number;
  breaches: number;
  baseline: Window | null;
  build: string | null;
}
export interface Window {
  from: number;
  to: number;
  build: string;
  releaseId: string;
  stageId: string;
  frozen: boolean;
  fresh: boolean;
  eligible: boolean;
  simulatedOnly?: boolean;
  control: {
    completed: number;
    cartRate: number | null;
    checkoutRate?: number | null;
    bounceRate?: number | null;
    p95Latency?: number | null;
    engagementRate?: number | null;
    avgActiveSeconds?: number | null;
  };
  treatment: {
    completed: number;
    cartRate: number | null;
    requests: number;
    errors: number;
    checkoutRate?: number | null;
    bounceRate?: number | null;
    p95Latency?: number | null;
    engagementRate?: number | null;
    avgActiveSeconds?: number | null;
  };
}
export interface Deployment {
  merged: boolean;
  head: string;
  mergeSha: string | null;
  commit: string;
  dirty: boolean;
  mode: string;
  ready: boolean;
}
export interface Adapter {
  read(): Promise<unknown>;
  desired(original: unknown, percentage: number): unknown;
  write(value: unknown): Promise<void>;
  propagated(percentage: number | null): Promise<boolean>;
  context(
    value: {
      releaseId: string;
      stageId: string;
      build: string;
      percentage?: number;
    } | null,
  ): Promise<void>;
  deployment(plan: Plan): Promise<Deployment>;
  baseline(build: string, now: number, policy?: RolloutPolicy): Promise<Window>;
  window(release: Release, from: number, to: number): Promise<Window>;
}
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
function validMetrics(cohort: Window["control"], policy: RolloutPolicy) {
  return Object.entries(policy.metrics).every(
    ([metric, enabled]) =>
      !enabled ||
      (typeof (cohort as any)[metric] === "number" &&
        Number.isFinite((cohort as any)[metric]) &&
        (cohort as any)[metric] >= 0 &&
        (metric === "p95Latency" ||
          metric === "avgActiveSeconds" ||
          (cohort as any)[metric] <= 100)),
  );
}
export function validatePlan(p: Plan) {
  repository(p.repo);
  normalizePolicy(p.policy);
  if (
    !Number.isSafeInteger(p.pr) ||
    p.pr < 1 ||
    !/^[a-f0-9]{40}$/.test(p.head) ||
    !p.environment ||
    p.environment.length > 128 ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(p.flag) ||
    !Array.isArray(p.percentages) ||
    p.percentages.length < 1 ||
    p.percentages.length > 8 ||
    p.percentages.at(-1) !== 100 ||
    p.percentages.some(
      (n, i) =>
        !Number.isInteger(n) ||
        n <= 0 ||
        n > 100 ||
        (i > 0 && n <= p.percentages[i - 1]),
    )
  )
    throw Error("Invalid release plan");
}
export function approvalScope(r: Release) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        {
          repo: r.plan.repo,
          pr: r.plan.pr,
          head: r.plan.head,
          environment: r.plan.environment,
          flag: r.plan.flag,
          percentages: r.plan.percentages,
          policy: normalizePolicy(r.plan.policy),
        },
        r.version,
      ]),
    )
    .digest("hex");
}
function previousPolicyScope(r: Release) {
  if (
    !r.plan.policy ||
    Object.hasOwn(r.plan.policy, "metricThresholds") ||
    Object.hasOwn(r.plan.policy, "simulationOnly")
  )
    return null;
  const p = normalizePolicy(r.plan.policy),
    oldPolicy = {
      observeSeconds: p.observeSeconds,
      maxWaitSeconds: p.maxWaitSeconds,
      minSessions: p.minSessions,
      minTreatmentRequests: p.minTreatmentRequests,
      productDropPoints: p.productDropPoints,
      consecutiveWindows: p.consecutiveWindows,
      maxErrorPercent: p.maxErrorPercent,
      latencyIncreaseMs: p.latencyIncreaseMs,
      metrics: {
        cartRate: p.metrics.cartRate,
        checkoutRate: p.metrics.checkoutRate,
        bounceRate: p.metrics.bounceRate,
        p95Latency: p.metrics.p95Latency,
      },
    };
  return createHash("sha256")
    .update(
      JSON.stringify([
        {
          repo: r.plan.repo,
          pr: r.plan.pr,
          head: r.plan.head,
          environment: r.plan.environment,
          flag: r.plan.flag,
          percentages: r.plan.percentages,
          policy: oldPolicy,
        },
        r.version,
      ]),
    )
    .digest("hex");
}
export class ControllerStore {
  readonly db: DatabaseSync;
  readonly owner = randomUUID();
  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS controller_migrations(version INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS releases(id TEXT PRIMARY KEY,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS plans(release_id TEXT,version INTEGER,body TEXT,PRIMARY KEY(release_id,version));
      CREATE TABLE IF NOT EXISTS approvals(release_id TEXT PRIMARY KEY,scope TEXT,progress INTEGER,rollback INTEGER,at INTEGER);
      CREATE TABLE IF NOT EXISTS intents(id TEXT PRIMARY KEY,release_id TEXT,kind TEXT,before_body TEXT,after_body TEXT,state TEXT,attempts INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS audit(sequence INTEGER PRIMARY KEY AUTOINCREMENT,release_id TEXT,at INTEGER,kind TEXT,body TEXT);
      CREATE TABLE IF NOT EXISTS incidents(id TEXT PRIMARY KEY,release_id TEXT,reason TEXT,resolved INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS incident_reports(id TEXT PRIMARY KEY,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS environment_locks(environment TEXT PRIMARY KEY,owner TEXT,pid INTEGER);
      CREATE TABLE IF NOT EXISTS ingestion(key TEXT PRIMARY KEY,body TEXT,state TEXT,attempts INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS cursors(key TEXT PRIMARY KEY,body TEXT);
      INSERT OR IGNORE INTO controller_migrations VALUES(1);
      INSERT OR IGNORE INTO controller_migrations VALUES(2);`);
  }
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  lock(environment: string) {
    this.transaction(() => {
      const lock = this.db
        .prepare("SELECT * FROM environment_locks WHERE environment=?")
        .get(environment) as any;
      if (lock) {
        try {
          process.kill(lock.pid, 0);
          throw Error("Environment already owned by a worker");
        } catch (e: any) {
          if (e.code !== "ESRCH") throw e;
        }
        this.db
          .prepare("DELETE FROM environment_locks WHERE environment=?")
          .run(environment);
      }
      this.db
        .prepare("INSERT INTO environment_locks VALUES(?,?,?)")
        .run(environment, this.owner, process.pid);
    });
  }
  unlock() {
    this.db
      .prepare("DELETE FROM environment_locks WHERE owner=?")
      .run(this.owner);
  }
  owns(environment: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM environment_locks WHERE environment=? AND owner=?",
      )
      .get(environment, this.owner);
  }
  audit(id: string, kind: string, body: unknown) {
    this.db
      .prepare("INSERT INTO audit(release_id,at,kind,body) VALUES(?,?,?,?)")
      .run(id, Date.now(), kind, JSON.stringify(body));
  }
  save(r: Release, kind = "state") {
    this.db
      .prepare("INSERT OR REPLACE INTO releases VALUES(?,?)")
      .run(r.id, JSON.stringify(r));
    this.audit(r.id, kind, {
      state: r.state,
      reason: r.reason,
      stage: r.stage,
    });
  }
  incidentRecovery(id: string, state: string, detail: string) {
    const row = this.db
      .prepare("SELECT body FROM incident_reports WHERE id=?")
      .get(id) as { body: string } | undefined;
    if (!row) return;
    const report = JSON.parse(row.body);
    report.recovery = { state, detail: redact(detail), at: Date.now() };
    this.db
      .prepare("UPDATE incident_reports SET body=? WHERE id=?")
      .run(JSON.stringify(report), id);
  }
  get(id: string): Release {
    const row = this.db
      .prepare("SELECT body FROM releases WHERE id=?")
      .get(id) as any;
    if (!row) throw Error("Unknown release");
    return JSON.parse(row.body);
  }
  all(): Release[] {
    return (
      this.db
        .prepare("SELECT body FROM releases ORDER BY rowid DESC")
        .all() as any[]
    ).map((r) => JSON.parse(r.body));
  }
  authorized(r: Release, kind: "progress" | "rollback") {
    const a = this.db
      .prepare("SELECT * FROM approvals WHERE release_id=?")
      .get(r.id) as any;
    const legacyScope =
      r.plan.policy === undefined
        ? createHash("sha256")
            .update(JSON.stringify([r.plan, r.version]))
            .digest("hex")
        : null;
    return (
      (a?.scope === approvalScope(r) ||
        a?.scope === legacyScope ||
        a?.scope === previousPolicyScope(r)) &&
      a?.[kind] === 1
    );
  }
  create(plan: Plan, classification: string) {
    validatePlan(plan);
    plan = { ...plan, policy: normalizePolicy(plan.policy) };
    if (classification !== "progressive_rollout")
      throw Error("Unsupported analysis cannot release");
    return this.transaction(() => {
      if (
        this.all().some(
          (r) =>
            r.plan.environment === plan.environment &&
            !["Completed", "Rolled back", "Archived"].includes(r.state),
        )
      )
        throw Error("Environment already has an active release");
      const r: Release = {
        id: randomUUID(),
        plan,
        version: 1,
        state: "Awaiting approval",
        stage: -1,
        reason: "Human approval required",
        original: null,
        expected: null,
        started: 0,
        windowEnd: 0,
        breaches: 0,
        baseline: null,
        build: null,
      };
      this.db
        .prepare("INSERT INTO plans VALUES(?,?,?)")
        .run(r.id, 1, JSON.stringify(plan));
      this.save(r, "created");
      return r;
    });
  }
  revise(id: string, plan: Plan) {
    validatePlan(plan);
    plan = { ...plan, policy: normalizePolicy(plan.policy) };
    return this.transaction(() => {
      const r = this.get(id);
      if (r.stage >= 0)
        throw Error("Exposed release requires recovery before revision");
      r.plan = plan;
      r.version++;
      r.state = "Awaiting approval";
      r.reason = "Plan changed; authorization invalidated";
      this.db
        .prepare("INSERT INTO plans VALUES(?,?,?)")
        .run(id, r.version, JSON.stringify(plan));
      this.save(r, "plan_revision");
      return r;
    });
  }
  approve(id: string, scope: string, progress: boolean, rollback: boolean) {
    if (typeof progress !== "boolean" || typeof rollback !== "boolean")
      throw Error("Explicit boolean permissions required");
    return this.transaction(() => {
      const r = this.get(id);
      if (scope !== approvalScope(r) || r.state !== "Awaiting approval")
        throw Error("Stale approval or release state");
      this.db
        .prepare("INSERT OR REPLACE INTO approvals VALUES(?,?,?,?,?)")
        .run(id, scope, Number(progress), Number(rollback), Date.now());
      r.state = progress
        ? r.stage >= 0
          ? "Observing"
          : "Waiting for deployment"
        : "Awaiting approval";
      if (r.stage >= 0) {
        r.started = Date.now();
        r.windowEnd = r.started;
        r.breaches = 0;
      }
      r.reason = "Human permissions recorded";
      this.save(r, "human_approval");
    });
  }
  recover(environment?: string) {
    for (const r of this.all()) {
      if (environment && r.plan.environment !== environment) continue;
      if (
        ["Completed", "Rolled back", "Awaiting approval", "Archived"].includes(
          r.state,
        )
      )
        continue;
      r.state = "Held";
      r.reason =
        "Restart: reconcile remote state and deployment; explicit operator review required";
      this.db.prepare("DELETE FROM approvals WHERE release_id=?").run(r.id);
      this.save(r, "restart_hold");
    }
  }
  close() {
    this.unlock();
    this.db.close();
  }
}
export function evaluate(
  r: Release,
  w: Window,
  now: number,
): "wait" | "healthy" | "product" | "technical" | "hold" {
  const policy = normalizePolicy(r.plan.policy);
  const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (
    !count(w.control.completed) ||
    !count(w.treatment.completed) ||
    !count(w.treatment.requests) ||
    !count(w.treatment.errors) ||
    w.treatment.errors > w.treatment.requests
  )
    return "hold";
  if (
    w.releaseId !== r.id ||
    w.stageId !== r.id + ":" + r.stage ||
    w.build !== r.build ||
    !w.eligible ||
    !w.fresh ||
    (policy.simulationOnly && w.simulatedOnly !== true) ||
    w.from < r.windowEnd ||
    w.to <= w.from ||
    w.to > now
  )
    return "hold";
  const waiting = () =>
    now - r.started >= policy.maxWaitSeconds * 1000
      ? ("hold" as const)
      : ("wait" as const);
  if (!w.frozen || w.to - w.from < policy.observeSeconds * 1000)
    return waiting();
  if (
    w.treatment.requests >= policy.minTreatmentRequests &&
    (100 * w.treatment.errors) / w.treatment.requests > policy.maxErrorPercent
  )
    return "technical";
  const control =
    r.plan.percentages[r.stage] === 100 ? r.baseline?.control : w.control;
  if (!control) return "hold";
  if (!validMetrics(control, policy) || !validMetrics(w.treatment, policy))
    return "hold";
  if (
    w.treatment.requests < policy.minTreatmentRequests ||
    w.treatment.completed < policy.minSessions ||
    control.completed < policy.minSessions
  )
    return waiting();
  for (const [metric, enabled] of Object.entries(policy.metrics)) {
    if (!enabled) continue;
    const c = (control as any)[metric],
      t = (w.treatment as any)[metric];
    const loss =
      metric === "bounceRate" || metric === "p95Latency" ? t - c : c - t;
    if (
      loss >=
      policy.metricThresholds[metric as keyof RolloutPolicy["metricThresholds"]]
    )
      return "product";
  }
  return "healthy";
}
export class Controller {
  busy = false;
  constructor(
    readonly store: ControllerStore,
    readonly adapter: Adapter,
    readonly sleep = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms)),
  ) {}
  hold(r: Release, reason: string) {
    r.state = "Held";
    r.reason = reason;
    this.store.save(r);
  }
  async reconcile(id: string) {
    const r = this.store.get(id);
    if (
      !this.store.owns(r.plan.environment) ||
      !["Held", "Rollback failed"].includes(r.state)
    )
      throw Error("Owned held release required for review");
    const remote = await this.adapter.read();
    const intent = this.store.db
      .prepare(
        "SELECT * FROM intents WHERE release_id=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(id) as any;
    let notApplied = false;
    if (intent) {
      const before = JSON.parse(intent.before_body),
        after = JSON.parse(intent.after_body);
      if (same(remote, after)) {
        this.store.db
          .prepare("UPDATE intents SET state='verified' WHERE id=?")
          .run(intent.id);
        if (intent.kind === "rollback") {
          if (!(await this.adapter.propagated(null)))
            throw Error("Restoration SDK propagation unresolved");
          await this.adapter.context(null);
          r.expected = remote;
          r.state = "Rolled back";
          r.reason = "Operator verified interrupted restoration";
          this.store.db
            .prepare("UPDATE incidents SET resolved=1 WHERE release_id=?")
            .run(id);
          for(const incident of this.store.db.prepare('SELECT id FROM incidents WHERE release_id=?').all(id) as {id:string}[])this.store.incidentRecovery(incident.id,'verified','Operator verified interrupted restoration');
          this.store.save(r, "reconciliation_review");
          return;
        }
      } else if (intent.state === "pending" && same(remote, before)) {
        notApplied = true;
      } else if (intent.state === "not_applied" && same(remote, before)) {
        // This action was already explicitly reconciled without a remote write.
      } else
        throw Error("Remote reconciliation unresolved; no overwrite permitted");
    } else if (r.stage >= 0 && !same(remote, r.expected))
      throw Error("Remote reconciliation unresolved; no overwrite permitted");
    const d = await this.adapter.deployment(r.plan);
    if (
      d.head !== r.plan.head ||
      !d.merged ||
      d.dirty ||
      !d.ready ||
      d.commit !== d.mergeSha ||
      d.mode !== "production"
    )
      throw Error("Deployment reconciliation unresolved");
    if (notApplied) {
      this.store.db
        .prepare("UPDATE intents SET state='not_applied' WHERE id=?")
        .run(intent.id);
      if (intent.kind === "stage") r.stage--;
    }
    r.expected = remote;
    r.state = "Awaiting approval";
    r.reason =
      "Operator reviewed reconciliation; fresh explicit permissions required";
    this.store.db.prepare("DELETE FROM approvals WHERE release_id=?").run(id);
    this.store.save(r, "reconciliation_review");
  }
  async mutate(r: Release, desired: unknown, kind: string) {
    const before = await this.adapter.read();
    if (!same(before, r.expected))
      throw Error("Remote drift; refusing to overwrite another actor");
    const id = randomUUID();
    this.store.db
      .prepare("INSERT INTO intents VALUES(?,?,?,?,?,?,0)")
      .run(
        id,
        r.id,
        kind,
        JSON.stringify(before),
        JSON.stringify(desired),
        "pending",
      );
    for (let attempt = 1; attempt <= 3; attempt++) {
      this.store.db
        .prepare("UPDATE intents SET attempts=? WHERE id=?")
        .run(attempt, id);
      const current = await this.adapter.read();
      if (same(current, desired)) {
        this.store.db
          .prepare("UPDATE intents SET state='verified' WHERE id=?")
          .run(id);
        r.expected = desired;
        return;
      }
      if (!same(current, before))
        throw Error("Ambiguous write drift; manual reconciliation required");
      try {
        await this.adapter.write(desired);
      } catch (e) {
        if (/401|403|auth/i.test(String(e)))
          throw Error("Authentication repair required");
        if (attempt === 3) {
          const observed = await this.adapter.read();
          if (!same(observed, desired)) throw e;
        } else await this.sleep(attempt * 500);
      }
      if (same(await this.adapter.read(), desired)) {
        this.store.db
          .prepare("UPDATE intents SET state='verified' WHERE id=?")
          .run(id);
        r.expected = desired;
        return;
      }
    }
    throw Error("Mutation failed after three attempts");
  }
  async rollback(r: Release, reason: string, window?: Window) {
    if (
      !this.store.owns(r.plan.environment) ||
      r.stage < 0 ||
      r.original === null
    )
      throw Error("Owned exposed release with captured configuration required");
    const incident = randomUUID();
    this.store.db
      .prepare("INSERT INTO incidents VALUES(?,?,?,0)")
      .run(incident, r.id, reason);
    this.store.db
      .prepare("INSERT INTO incident_reports VALUES(?,?)")
      .run(incident, redact(JSON.stringify(incidentReport(r, reason, window))));
    if (!this.store.authorized(r, "rollback")) {
      this.store.incidentRecovery(
        incident,
        "held",
        "Human rollback permission is missing",
      );
      this.hold(r, "Breach detected; rollback permission missing");
      return;
    }
    r.state = "Rolling back";
    r.reason = reason;
    this.store.save(r);
    try {
      await this.mutate(r, r.original, "rollback");
      if (!(await this.adapter.propagated(null)))
        throw Error("Rollback SDK propagation unverified");
      await this.adapter.context(null);
      r.state = "Rolled back";
      r.reason = "Captured configuration and application context restored";
      this.store.save(r);
      this.store.db
        .prepare("UPDATE incidents SET resolved=1 WHERE release_id=?")
        .run(r.id);
      for(const prior of this.store.db.prepare('SELECT id FROM incidents WHERE release_id=?').all(r.id) as {id:string}[])this.store.incidentRecovery(prior.id,'verified',r.reason);
    } catch (e) {
      r.state = "Rollback failed";
      r.reason = String(e);
      this.store.save(r);
      this.store.incidentRecovery(incident, "failed", r.reason);
    }
  }
  async tick(id: string, at?: number) {
    const now = at ?? Date.now();
    if (this.busy) return;
    this.busy = true;
    try {
      const r = this.store.get(id);
      if (!this.store.owns(r.plan.environment))
        throw Error("Worker does not own environment");
      if (!["Waiting for deployment", "Observing"].includes(r.state)) return;
      if (!this.store.authorized(r, "progress")) {
        this.hold(r, "Approval stale or missing");
        return;
      }
      if(r.state==='Observing'&&now-r.windowEnd<normalizePolicy(r.plan.policy).observeSeconds*1000+1000)return;
      const d = await this.adapter.deployment(r.plan);
      if (d.head !== r.plan.head) {
        this.hold(r, "PR head changed; fresh analysis and approval required");
        return;
      }
      if (
        !d.merged ||
        !d.mergeSha ||
        d.commit !== d.mergeSha ||
        d.dirty ||
        d.mode !== "production" ||
        !d.ready
      ) {
        if (r.stage >= 0) this.hold(r, "Deployment no longer verified");
        return;
      }
      if (r.state === "Observing") {
        if (!same(await this.adapter.read(), r.expected)) {
          this.hold(r, "External flag drift detected");
          return;
        }
        const w = await this.adapter.window(r, r.windowEnd, now - 1000);
        const result = evaluate(r, w, now);
        this.store.audit(r.id, "evaluation", { window: w, result });
        if (result === "hold") {
          this.hold(r, "Missing, stale, low-volume or invalid metric evidence");
          return;
        }
        if (result === "wait") return;
        r.windowEnd = w.to;
        r.breaches = result === "product" ? r.breaches + 1 : 0;
        if (
          result === "technical" ||
          r.breaches >= normalizePolicy(r.plan.policy).consecutiveWindows
        ) {
          await this.rollback(r, result + " breach", w);
          return;
        }
        if (result === "product") {
          this.store.save(r);
          return;
        }
        if (r.stage === r.plan.percentages.length - 1) {
          r.state = "Completed";
          r.reason = "All stages qualified";
          this.store.save(r);
          return;
        }
      }
      if (r.stage === -1) {
        r.original = await this.adapter.read();
        if (!same(r.original, this.adapter.desired(r.original, 0))) {
          this.hold(
            r,
            "New release requires a verified zero-percent original configuration",
          );
          return;
        }
        if (!(await this.adapter.propagated(0))) {
          this.hold(r, "Pre-release zero-percent SDK propagation unverified");
          return;
        }
        r.build = d.commit;
        r.baseline = await this.adapter.baseline(
          d.commit,
          now,
          normalizePolicy(r.plan.policy),
        );
        if (
          !r.baseline.frozen ||
          !r.baseline.fresh ||
          !r.baseline.eligible ||
          (normalizePolicy(r.plan.policy).simulationOnly &&
            r.baseline.simulatedOnly !== true) ||
          r.baseline.control.completed <
            normalizePolicy(r.plan.policy).minSessions ||
          !validMetrics(r.baseline.control, normalizePolicy(r.plan.policy)) ||
          !Number.isSafeInteger(r.baseline.control.completed) ||
          r.baseline.to - r.baseline.from <
            normalizePolicy(r.plan.policy).observeSeconds * 1000 ||
          r.baseline.build !== d.commit
        ) {
          this.hold(
            r,
            `Fresh frozen baseline requires >=${normalizePolicy(r.plan.policy).minSessions} completed control sessions and all selected metrics`,
          );
          return;
        }
        r.expected = r.original;
      }
      r.stage++;
      r.state = "Applying";
      r.reason = "Persisted stage intent";
      this.store.save(r);
      await this.mutate(
        r,
        this.adapter.desired(r.original, r.plan.percentages[r.stage]),
        "stage",
      );
      if (!(await this.adapter.propagated(r.plan.percentages[r.stage])))
        throw Error("SDK propagation unverified");
      await this.adapter.context({
        releaseId: r.id,
        stageId: `${r.id}:${r.stage}`,
        build: d.commit,
        percentage: r.plan.percentages[r.stage],
      });
      const observationStart = at === undefined ? Date.now() : now;
      r.started = observationStart;
      r.windowEnd = observationStart;
      r.breaches = 0;
      r.state = "Observing";
      r.reason = "SDK propagation verified; collecting complete sessions";
      this.store.save(r);
    } catch (e) {
      const r = this.store.get(id);
      this.hold(r, String(e));
    } finally {
      this.busy = false;
    }
  }
}
