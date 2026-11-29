export interface RolloutPolicy {
  observeSeconds: number;
  maxWaitSeconds: number;
  minSessions: number;
  minTreatmentRequests: number;
  productDropPoints: number;
  consecutiveWindows: number;
  maxErrorPercent: number;
  latencyIncreaseMs: number;
  metrics: {
    cartRate: boolean;
    checkoutRate: boolean;
    bounceRate: boolean;
    p95Latency: boolean;
  };
}
export type PolicyInput = Partial<Omit<RolloutPolicy, "metrics">> & {
  metrics?: Partial<RolloutPolicy["metrics"]>;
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
  metrics: {
    cartRate: true,
    checkoutRate: false,
    bounceRate: false,
    p95Latency: false,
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
  metrics: {
    cartRate: "control minus treatment >= productDropPoints",
    checkoutRate: "control minus treatment >= productDropPoints",
    bounceRate: "treatment minus control >= productDropPoints",
    p95Latency: "treatment minus control >= latencyIncreaseMs",
  },
};
export function normalizePolicy(input: unknown = undefined): RolloutPolicy {
  if (input === undefined)
    return { ...policyDefaults, metrics: { ...policyDefaults.metrics } };
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("Policy must be an object");
  const v = input as Record<string, unknown>;
  if (Object.keys(v).some((k) => !Object.hasOwn(policyDefaults, k)))
    throw Error("Unknown policy field");
  const policy = {
    ...policyDefaults,
    ...v,
    metrics: { ...policyDefaults.metrics },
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
    (k) => k !== "metrics",
  ) as Exclude<keyof RolloutPolicy, "metrics">[]) {
    const value = policy[key],
      bounds = policySchema[key];
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < bounds.min ||
      value > bounds.max ||
      (!["productDropPoints", "maxErrorPercent"].includes(key) &&
        !Number.isInteger(value))
    )
      throw Error(`Invalid policy ${key}`);
  }
  if (policy.maxWaitSeconds < policy.observeSeconds)
    throw Error("Maximum wait must cover observation duration");
  if (!Object.values(policy.metrics).some(Boolean))
    throw Error(
      "Select at least one product metric; technical error guard remains mandatory",
    );
  return policy;
}
