import { ControllerStore, type Plan } from "./controller.js";
import { redact } from "./config.js";
import type { PolicyInput } from "./policy.js";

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
  preset?: { percentages: number[]; policy: PolicyInput },
) {
  const revision = {
    repository: repo,
    pr: analysis.pr,
    head: analysis.headSha,
  };
  if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='operator_plan_drafts'").get()){
    const row=store.db.prepare('SELECT body FROM operator_plan_drafts WHERE job_key=?').get(`${repo}:${analysis.pr}:${analysis.headSha}`) as {body:string}|undefined;
    if(row){const draft=JSON.parse(row.body);preset={percentages:draft.percentages,policy:draft.policy};}
  }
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
      percentages:
        preset?.percentages || analysis.stages.map((s) => s.percentage),
      ...(preset ? { policy: preset.policy } : {}),
    };
    const active = releases.find(
      (r) => !["Completed", "Rolled back", "Archived"].includes(r.state),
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
export function materializePendingProposal(store:ControllerStore,repo:string,environment:string,preset?:{percentages:number[];policy:PolicyInput}){
 const releases=store.all();if(releases.some(r=>r.plan.environment===environment&&!['Completed','Rolled back','Archived'].includes(r.state)))return null;
 const jobs=store.db.prepare("SELECT i.key,i.body FROM ingestion i LEFT JOIN operator_jobs j ON j.job_key=i.key WHERE instr(i.key,?)=1 AND i.state='completed' AND COALESCE(j.archived,0)=0 ORDER BY i.rowid").all(repo+':') as any[];
 for(const job of jobs){const detail=JSON.parse(job.body);if(detail.result?.classification!=='progressive_rollout'||detail.result?.flag?.key!=='menu_redesign'||releases.some(r=>r.plan.repo===repo&&r.plan.pr===detail.pr&&r.plan.head===detail.head))continue;const proposed=proposeFromAnalysis(store,repo,environment,detail.result,preset);if(proposed.status==='created')return proposed;}
 return null;
}
