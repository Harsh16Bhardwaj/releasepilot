import { ControllerStore, type Plan } from "./controller.js";
import { redact } from "./config.js";

interface ValidatedProposalAnalysis {
  repository: string;
  pr: number;
  headSha: string;
  classification: string;
  flag: { key: string | null; readiness: string; fallback: string | null };
  stages: { percentage: number }[];
}
/** Consumes an already schema/evidence-validated analysis; never grants permissions. */
export function proposeFromAnalysis(
  store: ControllerStore,
  repo: string,
  environment: string,
  analysis: ValidatedProposalAnalysis,
) {
  const revision = {
    repository: repo,
    pr: analysis.pr,
    head: analysis.headSha,
  };
  if (
    analysis.classification !== "progressive_rollout" ||
    analysis.flag.key !== "menu_redesign" ||
    analysis.flag.readiness !== "detected" ||
    !analysis.flag.fallback
  ) {
    store.audit("", "proposal_skipped", {
      ...revision,
      reason: "Analysis does not support the configured menu_redesign rollout",
      classification: analysis.classification,
    });
    return { status: "skipped" as const };
  }
  try {
    if (analysis.repository !== repo)
      throw Error("Analysis repository does not match observer");
    const releases = store
      .all()
      .filter((r) => r.plan.environment === environment);
    const existing = releases.find(
      (r) =>
        r.plan.repo === repo &&
        r.plan.pr === analysis.pr &&
        r.plan.head === analysis.headSha,
    );
    if (existing) {
      store.audit(existing.id, "proposal_existing", revision);
      return { status: "existing" as const, releaseId: existing.id };
    }
    const plan: Plan = {
      repo,
      pr: analysis.pr,
      head: analysis.headSha,
      environment,
      flag: "menu_redesign",
      percentages: analysis.stages.map((s) => s.percentage),
    };
    const active = releases.find(
      (r) => !["Completed", "Rolled back"].includes(r.state),
    );
    if (active) {
      if (
        active.plan.repo === repo &&
        active.plan.pr === analysis.pr &&
        active.state === "Awaiting approval" &&
        active.stage < 0
      ) {
        const revised = store.revise(active.id, plan);
        store.audit(revised.id, "proposal_superseded", {
          ...revision,
          previousHead: active.plan.head,
          version: revised.version,
        });
        return { status: "revised" as const, releaseId: revised.id };
      }
      store.audit(active.id, "proposal_deferred", {
        ...revision,
        reason:
          "Existing active/approved release requires operator review before a new proposal",
      });
      return { status: "deferred" as const, releaseId: active.id };
    }
    const release = store.create(plan, analysis.classification);
    store.audit(release.id, "proposal_created", revision);
    return { status: "created" as const, releaseId: release.id };
  } catch (e) {
    const reason = redact(String(e));
    store.audit("", "proposal_failed", { ...revision, reason });
    return { status: "failed" as const, reason };
  }
}
