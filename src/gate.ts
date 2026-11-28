import type { Config } from "./config.js";
import type { GitHub } from "./github.js";
import type { Bundle } from "./analysis.js";
import type { Store } from "./store.js";
import { scope } from "./flagsmith.js";

export interface GateRevision {
  pr: number;
  head: string;
}
function revisionRecord(store: Store, kind: string, revision?: GateRevision) {
  if (!revision) return store.latest(kind);
  const row = store.db
    .prepare(
      "SELECT body FROM records WHERE kind=? AND json_extract(body,'$.pr')=? AND json_extract(body,'$.headSha')=? ORDER BY rowid DESC LIMIT 1",
    )
    .get(kind, revision.pr, revision.head) as { body: string } | undefined;
  return row ? JSON.parse(row.body) : null;
}
/** Only call with the real complete GitHub bundle already checked against the queued revision. */
export function recordBundleProof(store: Store, bundle: Bundle) {
  store.record("profile", bundle.profile);
  store.report("repository-profile", bundle.profile);
  store.record("github_proof", {
    at: new Date().toISOString(),
    pr: bundle.pr,
    headSha: bundle.headSha,
    fileCount: bundle.files.length,
  });
}
export async function foundationGate(
  store: Store,
  cfg: Config,
  github: GitHub,
  revision?: GateRevision,
) {
  const gh = revisionRecord(store, "github_proof", revision),
    ai = revisionRecord(store, "analysis", revision),
    flags = store.latest("flagsmith_proof"),
    snapshot = store.latest("probe_snapshot"),
    restored = store.latest("probe_restored");
  const now = Date.now();
  const fresh = (date: unknown) =>
    typeof date === "string" &&
    Number.isFinite(Date.parse(date)) &&
    now - Date.parse(date) >= 0 &&
    now - Date.parse(date) < 24 * 3600_000;
  let currentHead: string | null = null;
  if (gh)
    try {
      currentHead = (await github.get(`/repos/${github.repo}/pulls/${gh.pr}`))
        .head.sha;
    } catch {
      /* An unavailable current-state check must not pass. */
    }
  const checks = {
    realPR: !!gh && fresh(gh.at) && currentHead === gh.headSha,
    freshCodexAnalysis:
      !!ai &&
      ai.repository === github.repo &&
      fresh(ai.analyzedAt) &&
      ai.headSha === gh?.headSha &&
      currentHead === ai.headSha &&
      ai.pr === gh?.pr,
    flagsmithMutationReadbackCohortsAndRestore:
      !!flags &&
      fresh(flags.at) &&
      flags.scope === scope(cfg) &&
      flags.restored === true,
    noOutstandingRestoration: !snapshot || restored?.snapshotId === snapshot.id,
  };
  const passed = Object.values(checks).every(Boolean);
  return {
    sprint: 1,
    passed,
    checks,
    checkedAt: new Date().toISOString(),
    revision: gh ? { pr: gh.pr, head: gh.headSha } : null,
    next: passed
      ? "Foundation prerequisites satisfied; release-specific approval, deployment and metric gates still apply."
      : "Observer mode: watching and analysis are available. Release permissions and exposure require all real foundation proofs; mocks cannot satisfy this gate.",
  };
}
export async function withFoundation<T>(
  store: Store,
  cfg: Config,
  github: GitHub,
  revision: GateRevision,
  action: () => Promise<T> | T,
): Promise<T> {
  const gate = await foundationGate(store, cfg, github, revision);
  if (!gate.passed)
    throw Error(
      "Live foundation gate blocks release permissions/progression: " +
        Object.entries(gate.checks)
          .filter(([, ok]) => !ok)
          .map(([key]) => key)
          .join(", "),
    );
  return action();
}
