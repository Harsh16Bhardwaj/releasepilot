export interface RolloutPolicy {
  observeSeconds: number;
  maxWaitSeconds: number;
  minSessions: number;
  minTreatmentRequests: number;
  productDropPoints: number;
  consecutiveWindows: number;
  maxErrorPercent: number;
  latencyIncreaseMs: number;
  activeTimeDropSeconds: number;
  simulationOnly: boolean;
  metrics: {
    cartRate: boolean;
    checkoutRate: boolean;
    bounceRate: boolean;
    p95Latency: boolean;
    engagementRate: boolean;
    avgActiveSeconds: boolean;
  };
  metricThresholds: Record<
    | "cartRate"
    | "checkoutRate"
    | "bounceRate"
    | "p95Latency"
    | "engagementRate"
    | "avgActiveSeconds",
    number
  >;
}
export type PolicyInput = Partial<
  Omit<RolloutPolicy, "metrics" | "metricThresholds">
> & {
  metrics?: Partial<RolloutPolicy["metrics"]>;
  metricThresholds?: Partial<RolloutPolicy["metricThresholds"]>;
};
export const policyDefaults: RolloutPolicy = {
  observeSeconds: 30,
  maxWaitSeconds: 120,
  minSessions: 50,
  minTreatmentRequests: 50,
  productDropPoints: 15,
  consecutiveWindows: 2,
  maxErrorPercent: 5,
  latencyIncreaseMs: 100,
  activeTimeDropSeconds: 2,
  simulationOnly: false,
  metrics: {
    cartRate: true,
    checkoutRate: false,
    bounceRate: false,
    p95Latency: false,
    engagementRate: false,
    avgActiveSeconds: false,
  },
  metricThresholds: {
    cartRate: 15,
    checkoutRate: 15,
    bounceRate: 15,
    p95Latency: 100,
    engagementRate: 15,
    avgActiveSeconds: 2,
  },
};
export const policySchema = {
  observeSeconds: { min: 30, max: 3600, unit: "seconds" },
  maxWaitSeconds: { min: 30, max: 14400, unit: "seconds" },
  minSessions: {
    min: 1,
    max: 50000,
    unit: "completed sessions per available group",
  },
  minTreatmentRequests: { min: 1, max: 1000000, unit: "treatment requests" },
  productDropPoints: {
    min: 0.1,
    max: 100,
    unit: "percentage points of adverse difference",
  },
  consecutiveWindows: {
    min: 1,
    max: 10,
    unit: "nonoverlapping qualifying windows",
  },
  maxErrorPercent: {
    min: 0,
    max: 100,
    unit: "percent errors; breach is strictly greater",
  },
  latencyIncreaseMs: {
    min: 1,
    max: 60000,
    unit: "milliseconds of p95 increase over control",
  },
  activeTimeDropSeconds: {
    min: 0.1,
    max: 3600,
    unit: "seconds of average active-time loss",
  },
  simulationOnly: {
    unit: "requires every eligible session to be explicitly simulated",
  },
  metricThresholds: {
    unit: "per-metric adverse differences; rates in percentage points, latency in ms, active time in seconds",
  },
  metrics: {
    cartRate: "control minus treatment >= productDropPoints",
    checkoutRate: "control minus treatment >= productDropPoints",
    bounceRate: "treatment minus control >= productDropPoints",
    p95Latency: "treatment minus control >= latencyIncreaseMs",
    engagementRate:
      "control minus treatment >= metricThresholds.engagementRate",
    avgActiveSeconds:
      "control minus treatment >= metricThresholds.avgActiveSeconds",
  },
};
export function normalizePolicy(input: unknown = undefined): RolloutPolicy {
  if (input === undefined)
    return {
      ...policyDefaults,
      metrics: { ...policyDefaults.metrics },
      metricThresholds: { ...policyDefaults.metricThresholds },
    };
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("Policy must be an object");
  const v = input as Record<string, unknown>;
  if (Object.keys(v).some((k) => !Object.hasOwn(policyDefaults, k)))
    throw Error("Unknown policy field");
  const policy = {
    ...policyDefaults,
    ...v,
    metrics: { ...policyDefaults.metrics },
    metricThresholds: { ...policyDefaults.metricThresholds },
  } as RolloutPolicy;
  if (v.metrics !== undefined) {
    if (!v.metrics || typeof v.metrics !== "object" || Array.isArray(v.metrics))
      throw Error("Invalid policy metrics");
    for (const [key, value] of Object.entries(v.metrics)) {
      if (
        !Object.hasOwn(policyDefaults.metrics, key) ||
        typeof value !== "boolean"
      )
        throw Error("Invalid metric selection");
      (policy.metrics as any)[key] = value;
    }
  }
  for (const key of Object.keys(policyDefaults).filter(
    (k) => !["metrics", "metricThresholds", "simulationOnly"].includes(k),
  ) as Exclude<
    keyof RolloutPolicy,
    "metrics" | "metricThresholds" | "simulationOnly"
  >[]) {
    const value = policy[key],
      bounds = policySchema[key];
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < bounds.min ||
      value > bounds.max ||
      (![
        "productDropPoints",
        "maxErrorPercent",
        "activeTimeDropSeconds",
      ].includes(key) &&
        !Number.isInteger(value))
    )
      throw Error(`Invalid policy ${key}`);
  }
  if (typeof policy.simulationOnly !== "boolean")
    throw Error("simulationOnly must be boolean");
  const fallback = {
    cartRate: policy.productDropPoints,
    checkoutRate: policy.productDropPoints,
    bounceRate: policy.productDropPoints,
    p95Latency: policy.latencyIncreaseMs,
    engagementRate: policy.productDropPoints,
    avgActiveSeconds: policy.activeTimeDropSeconds,
  };
  policy.metricThresholds = { ...fallback };
  if (v.metricThresholds !== undefined) {
    if (
      !v.metricThresholds ||
      typeof v.metricThresholds !== "object" ||
      Array.isArray(v.metricThresholds)
    )
      throw Error("Invalid metric thresholds");
    for (const [metric, threshold] of Object.entries(v.metricThresholds)) {
      if (
        !Object.hasOwn(fallback, metric) ||
        typeof threshold !== "number" ||
        !Number.isFinite(threshold) ||
        threshold < (metric === "p95Latency" ? 1 : 0.1) ||
        threshold >
          (metric === "p95Latency"
            ? 60000
            : metric === "avgActiveSeconds"
              ? 3600
              : 100)
      )
        throw Error("Invalid metric threshold");
      (policy.metricThresholds as any)[metric] = threshold;
    }
  }
  if (
    !policy.simulationOnly &&
    (policy.minSessions < 50 || policy.minTreatmentRequests < 50)
  )
    throw Error(
      "Fewer than50 samples/requests requires simulation-only policy",
    );
  if (policy.maxWaitSeconds < policy.observeSeconds)
    throw Error("Maximum wait must cover observation duration");
  if (!Object.values(policy.metrics).some(Boolean))
    throw Error(
      "Select at least one product metric; technical error guard remains mandatory",
    );
  return policy;
}
export const demoPreset = {
  percentages: [3, 8, 20, 45, 75, 100],
  policy: normalizePolicy({
    observeSeconds: 30,
    maxWaitSeconds: 120,
    minSessions: 8,
    minTreatmentRequests: 8,
    productDropPoints: 20,
    consecutiveWindows: 1,
    activeTimeDropSeconds: 2,
    simulationOnly: true,
    metrics: {
      cartRate: false,
      checkoutRate: false,
      bounceRate: false,
      p95Latency: false,
      engagementRate: true,
      avgActiveSeconds: true,
    },
  }),
};
