import { normalizePolicy, type PolicyInput } from "./policy.js";
export function selectedMetrics(policy?: PolicyInput) {
  return [
    ...Object.entries(normalizePolicy(policy).metrics)
      .filter(([, enabled]) => enabled)
      .map(([metric]) => metric),
    "errorRate",
  ];
}
export function repairNeeded(analysis: any, metrics: string[]) {
  return (
    analysis?.classification === "needs_flag" ||
    (analysis?.flag?.readiness === "detected" &&
      analysis.classification !== "no_release_needed" &&
      Array.isArray(analysis.monitoring?.missingMetrics) &&
      analysis.monitoring.missingMetrics.some(
        (metric: unknown) =>
          typeof metric === "string" && metrics.includes(metric),
      ))
  );
}
export function refinementAllowed(
  analysis: any,
  metrics: string[],
  feedback?: string,
) {
  return (
    repairNeeded(analysis, metrics) ||
    (!!feedback?.trim() &&
      analysis?.classification === "progressive_rollout" &&
      analysis?.flag?.readiness === "detected" &&
      analysis?.flag?.key === "menu_redesign")
  );
}
