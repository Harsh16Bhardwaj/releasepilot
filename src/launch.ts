import { randomUUID } from "node:crypto";
import {
  approvalScope,
  ControllerStore,
  type Plan,
  type Release,
} from "./controller.js";
import { normalizePolicy } from "./policy.js";
import { redact } from "./config.js";

export const DEMO_REPOSITORY = "Harsh16Bhardwaj/releasepilot-bite-demo";
export type LaunchState =
  | "preflight"
  | "merging"
  | "building"
  | "deploying"
  | "baseline"
  | "monitoring"
  | "completed"
  | "failed";
export interface MergeRevision {
  head: string;
  merged: boolean;
  mergeSha: string | null;
}
export interface LaunchArtifact {
  commit: string;
  dirty: boolean;
  mode: string;
  path: string;
}
export interface LaunchHealth {
  commit: string;
  dirty: boolean;
  mode: string;
  rolloutReady: boolean;
}
export interface LaunchBaseline {
  build: string;
  frozen: boolean;
  fresh: boolean;
  simulatedOnly: boolean;
  controlCompleted: number;
  availableMetrics: string[];
}
/** Trusted adapters only. No repository-provided commands, configs or scripts belong here. */
export interface LaunchOperations {
  preflight(plan: Plan): Promise<void>;
  getPR(plan: Plan): Promise<MergeRevision>;
  merge(plan: Plan, expectedHead: string): Promise<void>;
  build(plan: Plan, mergeSha: string): Promise<LaunchArtifact>;
  deploy(artifact: LaunchArtifact): Promise<LaunchHealth>;
  health(): Promise<LaunchHealth>;
  baseline(release: Release, health: LaunchHealth): Promise<LaunchBaseline>;
}
export interface LaunchJob {
  id: string;
  releaseId: string;
  scope: string;
  repository: string;
  pr: number;
  head: string;
  planVersion: number;
  state: LaunchState;
  approvedAt: number;
  updatedAt: number;
  mergeSha: string | null;
  artifact: LaunchArtifact | null;
  health: LaunchHealth | null;
  baseline: LaunchBaseline | null;
  error: string | null;
  reviewRequired: boolean;
}
const sha = (value: unknown) =>
  typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
function verifiedHealth(health: LaunchHealth, commit: string) {
  if (
    health.commit !== commit ||
    health.dirty !== false ||
    health.mode !== "production" ||
    health.rolloutReady !== true
  )
    throw Error("Clean exact merged demo deployment is not ready");
}
export class LaunchOrchestrator {
  busy = false;
  constructor(
    readonly store: ControllerStore,
    readonly ops: LaunchOperations,
  ) {
    store.db.exec(
      `CREATE TABLE IF NOT EXISTS launch_jobs(id TEXT PRIMARY KEY,release_id TEXT NOT NULL UNIQUE,body TEXT NOT NULL);CREATE TABLE IF NOT EXISTS launch_authorizations(id TEXT PRIMARY KEY,release_id TEXT NOT NULL,scope TEXT NOT NULL,at INTEGER NOT NULL,permissions TEXT NOT NULL);`,
    );
  }
  list(): LaunchJob[] {
    return (
      this.store.db
        .prepare("SELECT body FROM launch_jobs ORDER BY rowid DESC")
        .all() as { body: string }[]
    ).map((r) => JSON.parse(r.body));
  }
  get(id: string): LaunchJob {
    const row = this.store.db
      .prepare("SELECT body FROM launch_jobs WHERE id=?")
      .get(id) as { body: string } | undefined;
    if (!row) throw Error("Unknown launch");
    return JSON.parse(row.body);
  }
  private save(job: LaunchJob) {
    job.updatedAt = Date.now();
    this.store.db
      .prepare("INSERT OR REPLACE INTO launch_jobs VALUES(?,?,?)")
      .run(job.id, job.releaseId, JSON.stringify(job));
    this.store.audit(job.releaseId, "launch_" + job.state, {
      launchId: job.id,
      mergeSha: job.mergeSha,
      error: job.error,
      reviewRequired: job.reviewRequired,
    });
  }
  /** Sole explicit human action binds merge, local deployment, progression and restoration. */
  approveAndLaunch(releaseId: string, scope: string) {
    return this.store.transaction(() => {
      const release = this.store.get(releaseId);
      if (
        release.plan.repo !== DEMO_REPOSITORY ||
        !this.store.owns(release.plan.environment)
      )
        throw Error("Launch only supports the owned dedicated demo repository");
      if (
        release.state !== "Awaiting approval" ||
        release.stage !== -1 ||
        scope !== approvalScope(release)
      )
        throw Error("Stale launch approval or already exposed release");
      if (
        this.list().some((j) => j.state !== "completed" && j.state !== "failed")
      )
        throw Error("Another launch is active");
      if (this.list().some((j) => j.releaseId === releaseId))
        throw Error(
          "Launch already recorded; explicit review required before another attempt",
        );
      const at = Date.now(),
        id = randomUUID();
      this.store.db
        .prepare("INSERT INTO launch_authorizations VALUES(?,?,?,?,?)")
        .run(
          id,
          releaseId,
          scope,
          at,
          JSON.stringify({
            merge: true,
            localDeploy: true,
            progress: true,
            rollback: true,
          }),
        );
      const job: LaunchJob = {
        id,
        releaseId,
        scope,
        repository: release.plan.repo,
        pr: release.plan.pr,
        head: release.plan.head,
        planVersion: release.version,
        state: "preflight",
        approvedAt: at,
        updatedAt: at,
        mergeSha: null,
        artifact: null,
        health: null,
        baseline: null,
        error: null,
        reviewRequired: false,
      };
      this.save(job);
      return job;
    });
  }
  /** Call after ownership acquisition. Never silently resume a merge/deploy intent. */
  recover() {
    for (const job of this.list()) {
      if (["completed", "failed"].includes(job.state)) continue;
      job.state = "failed";
      job.reviewRequired = true;
      job.error =
        "Restart requires explicit review of remote merge/deployment and launch authorization";
      this.save(job);
    }
  }
  /** Explicit human retry after reviewing a failed/interrupted exact-scope launch. */
  retry(id: string, scope: string) {
    return this.store.transaction(() => {
      const job = this.get(id),
        release = this.store.get(job.releaseId);
      if (
        job.state !== "failed" ||
        release.state !== "Awaiting approval" ||
        release.stage !== -1 ||
        scope !== job.scope ||
        scope !== approvalScope(release) ||
        !this.store.owns(release.plan.environment)
      )
        throw Error(
          "Failed launch requires unchanged scope and an unexposed reviewed proposal",
        );
      job.state = "preflight";
      job.reviewRequired = false;
      job.error = null;
      this.store.audit(release.id, "launch_retry_authorized", {
        launchId: id,
        scope,
      });
      this.save(job);
      return job;
    });
  }
  async tick(id: string) {
    if (this.busy) return;
    this.busy = true;
    let job: LaunchJob | undefined;
    try {
      job = this.get(id);
      if (["completed", "failed"].includes(job.state) || job.reviewRequired)
        return;
      const release = this.store.get(job.releaseId);
      const auth = this.store.db
        .prepare(
          "SELECT scope FROM launch_authorizations WHERE id=? AND release_id=?",
        )
        .get(job.id, job.releaseId) as { scope: string } | undefined;
      if (
        release.plan.repo !== DEMO_REPOSITORY ||
        !this.store.owns(release.plan.environment) ||
        auth?.scope !== job.scope ||
        approvalScope(release) !== job.scope ||
        release.plan.head !== job.head ||
        release.version !== job.planVersion
      )
        throw Error(
          "Launch authorization is stale or environment ownership changed",
        );
      if (job.state === "monitoring") {
        if (release.state === "Completed" || release.state === "Rolled back") {
          job.state = "completed";
          this.save(job);
        } else if (
          ["Held", "Rollback failed", "Archived"].includes(release.state)
        )
          throw Error("Release requires operator recovery: " + release.reason);
        return;
      }
      if (release.state !== "Awaiting approval" || release.stage !== -1)
        throw Error("Launch release changed before exposure authorization");
      if (job.state === "preflight") {
        await this.ops.preflight(release.plan);
        const remote = await this.ops.getPR(release.plan);
        this.checkHead(job, remote);
        if (remote.merged) {
          job.mergeSha = this.mergeSha(remote);
          job.state = "building";
        } else job.state = "merging";
        this.save(job);
        return;
      }
      if (job.state === "merging") {
        // State was persisted before the merge. Re-read first after timeouts or retries.
        let remote = await this.ops.getPR(release.plan);
        this.checkHead(job, remote);
        if (!remote.merged) {
          await this.ops.preflight(release.plan);
          try {
            await this.ops.merge(release.plan, job.head);
          } catch (error) {
            remote = await this.ops.getPR(release.plan);
            this.checkHead(job, remote);
            if (!remote.merged) throw error;
          }
          remote = await this.ops.getPR(release.plan);
          this.checkHead(job, remote);
        }
        job.mergeSha = this.mergeSha(remote);
        job.state = "building";
        this.save(job);
        return;
      }
      if (!sha(job.mergeSha)) throw Error("Verified merge revision missing");
      const currentMerge = await this.ops.getPR(release.plan);
      this.checkHead(job, currentMerge);
      if (this.mergeSha(currentMerge) !== job.mergeSha)
        throw Error("Merged revision changed during launch");
      if (job.state === "building") {
        const artifact = await this.ops.build(release.plan, job.mergeSha!);
        if (
          artifact.commit !== job.mergeSha ||
          artifact.dirty !== false ||
          artifact.mode !== "production" ||
          !artifact.path
        )
          throw Error("Build must identify exact clean merge revision");
        job.artifact = artifact;
        job.state = "deploying";
        this.save(job);
        return;
      }
      if (job.state === "deploying") {
        if (!job.artifact) throw Error("Build artifact missing");
        const health = await this.ops.deploy(job.artifact);
        verifiedHealth(health, job.mergeSha!);
        job.health = health;
        job.state = "baseline";
        this.save(job);
        return;
      }
      if (job.state === "baseline") {
        const health = await this.ops.health();
        verifiedHealth(health, job.mergeSha!);
        const baseline = await this.ops.baseline(release, health),
          policy = normalizePolicy(release.plan.policy);
        if (
          baseline.build !== job.mergeSha ||
          !baseline.frozen ||
          !baseline.fresh ||
          !Number.isSafeInteger(baseline.controlCompleted) ||
          baseline.controlCompleted < policy.minSessions ||
          (policy.simulationOnly && !baseline.simulatedOnly) ||
          Object.entries(policy.metrics).some(
            ([metric, enabled]) =>
              enabled && !baseline.availableMetrics.includes(metric),
          )
        )
          throw Error(
            "Fresh complete baseline with selected metrics is not verified",
          );
        await this.ops.preflight(release.plan);
        verifiedHealth(await this.ops.health(), job.mergeSha!);
        const current = this.store.get(release.id);
        if (approvalScope(current) !== job.scope)
          throw Error("Plan changed during baseline");
        this.store.approve(current.id, job.scope, true, true);
        job.health = health;
        job.baseline = baseline;
        job.state = "monitoring";
        this.save(job);
        return;
      }
    } catch (error) {
      if (job) {
        job.state = "failed";
        job.reviewRequired = true;
        job.error = redact(String(error));
        this.save(job);
      } else throw error;
    } finally {
      this.busy = false;
    }
  }
  private checkHead(job: LaunchJob, remote: MergeRevision) {
    if (remote.head !== job.head)
      throw Error(
        "PR revision changed; fresh explicit launch approval required",
      );
  }
  private mergeSha(remote: MergeRevision) {
    if (!remote.merged || !sha(remote.mergeSha))
      throw Error("GitHub did not verify exact PR merge");
    return remote.mergeSha!;
  }
}
