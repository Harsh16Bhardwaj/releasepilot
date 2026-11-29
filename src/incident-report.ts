import type { Release, Window } from "./controller.js";
import { normalizePolicy } from "./policy.js";
export function incidentReport(
  release: Release,
  reason: string,
  window?: Window,
) {
  const policy = normalizePolicy(release.plan.policy),
    control =
      release.plan.percentages[release.stage] === 100
        ? release.baseline?.control
        : window?.control;
  const measured = Object.entries(policy.metrics)
    .filter(([, enabled]) => enabled)
    .map(([metric]) => {
      const c = (control as any)?.[metric] ?? null,
        t = (window?.treatment as any)?.[metric] ?? null;
      return {
        metric,
        control: c,
        treatment: t,
        adverseDifference:
          typeof c === "number" && typeof t === "number"
            ? metric === "bounceRate" || metric === "p95Latency"
              ? t - c
              : c - t
            : null,
        threshold:
          policy.metricThresholds[
            metric as keyof typeof policy.metricThresholds
          ],
        unit:
          metric === "p95Latency"
            ? "milliseconds"
            : metric === "avgActiveSeconds"
              ? "seconds"
              : "percentage points",
        comparison: ">=",
      };
    });
  const requests = window?.treatment.requests ?? null,
    errors = window?.treatment.errors ?? null;
  return {
    schemaVersion: 1,
    repository: release.plan.repo,
    pr: release.plan.pr,
    headSha: release.plan.head,
    build: release.build,
    releaseId: release.id,
    planVersion: release.version,
    stage: {
      index: release.stage,
      percentage: release.plan.percentages[release.stage] ?? null,
    },
    reason,
    createdAt: Date.now(),
    policy,
    frozenBaseline: release.plan.percentages[release.stage] === 100,
    window: window
      ? {
          from: window.from,
          to: window.to,
          frozen: window.frozen,
          fresh: window.fresh,
          simulatedOnly: window.simulatedOnly === true,
        }
      : null,
    samples: {
      control: control?.completed ?? null,
      treatment: window?.treatment.completed ?? null,
      treatmentRequests: requests,
      minimumSessions: policy.minSessions,
      minimumRequests: policy.minTreatmentRequests,
    },
    measured,
    technical: {
      requests,
      errors,
      errorPercent:
        requests && errors !== null ? (100 * errors) / requests : null,
      threshold: policy.maxErrorPercent,
      unit: "percent",
      comparison: ">",
    },
    recovery: {
      state: "pending",
      detail: "Restoration not yet verified",
      at: Date.now(),
    },
  };
}
