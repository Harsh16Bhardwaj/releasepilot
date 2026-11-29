import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { normalizePolicy } from "../src/policy.js";
import {
  evaluate,
  approvalScope,
  ControllerStore,
  type Release,
  type Window,
} from "../src/controller.js";
import {
  updateWatcher,
  watcherActive,
  initializeFeedback,
  recordFeedback,
  feedbackRows,
  retryAnalysis,
} from "../src/operator-state.js";
import {
  selectedMetrics,
  repairNeeded,
  refinementAllowed,
} from "../src/repair-selection.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const r: Release = {
  id: "release",
  plan: {
    repo: "owner/repo",
    pr: 1,
    head: "a".repeat(40),
    environment: "demo",
    flag: "menu_redesign",
    percentages: [5, 100],
  },
  version: 1,
  state: "Observing",
  stage: 0,
  reason: "",
  original: 0,
  expected: 5,
  started: 1000,
  windowEnd: 1000,
  breaches: 0,
  baseline: null,
  build: "b".repeat(40),
};
const window: Window = {
  from: 1000,
  to: 32000,
  build: r.build!,
  releaseId: r.id,
  stageId: "release:0",
  frozen: true,
  fresh: true,
  eligible: true,
  control: {
    completed: 60,
    cartRate: 60,
    checkoutRate: 50,
    bounceRate: 20,
    p95Latency: 100,
  },
  treatment: {
    completed: 60,
    cartRate: 60,
    checkoutRate: 50,
    bounceRate: 20,
    p95Latency: 100,
    requests: 100,
    errors: 0,
  },
};
test("policy defaults are normalized, bounded and unknown fields rejected", () => {
  assert.throws(() => normalizePolicy(JSON.parse('{"__proto__":{}}')));
  assert.throws(() =>
    normalizePolicy(JSON.parse('{"metrics":{"constructor":true}}')),
  );
  assert.equal(normalizePolicy().observeSeconds, 30);
  assert.equal(normalizePolicy().metrics.cartRate, true);
  for (const bad of [
    { observeSeconds: 1 },
    { maxWaitSeconds: 20 },
    { maxWaitSeconds: 40, observeSeconds: 60 },
    { minSessions: 0 },
    { consecutiveWindows: 0 },
    { metrics: { cartRate: "yes" } },
    { unexpected: true },
    { metrics: { cartRate: false } },
    { metrics: { invented: true } },
  ])
    assert.throws(() => normalizePolicy(bad));
});
test("every policy field and selected metric participates in immutable approval scope", () => {
  const original = approvalScope(r);
  for (const change of [
    { observeSeconds: 40 },
    { maxWaitSeconds: 180 },
    { minSessions: 60 },
    { minTreatmentRequests: 60 },
    { productDropPoints: 10 },
    { consecutiveWindows: 3 },
    { maxErrorPercent: 2 },
    { latencyIncreaseMs: 200 },
    { metrics: { checkoutRate: true } },
  ])
    assert.notEqual(
      approvalScope({ ...r, plan: { ...r.plan, policy: change } }),
      original,
    );
  assert.equal(
    approvalScope({ ...r, plan: { ...r.plan, policy: normalizePolicy() } }),
    original,
  );
});

test("explicit feedback may refine a supported menu rollout without automatically repairing healthy or blocked infrastructure jobs", () => {
  const selected = selectedMetrics(),
    supported = {
      classification: "progressive_rollout",
      flag: { readiness: "detected", key: "menu_redesign" },
      monitoring: { missingMetrics: [] },
    };
  assert.equal(refinementAllowed(supported, selected), false);
  assert.equal(
    refinementAllowed(supported, selected, "Simplify the menu card layout"),
    true,
  );
  assert.equal(
    refinementAllowed(
      { ...supported, classification: "blocked" },
      selected,
      "Change infrastructure",
    ),
    false,
  );
  assert.equal(
    refinementAllowed(
      { ...supported, classification: "no_release_needed" },
      selected,
      "Change docs",
    ),
    false,
  );
});
test("selected rate guardrails compare adverse percentage points; latency uses milliseconds", () => {
  for (const [metric, value] of [
    ["cartRate", 40],
    ["checkoutRate", 30],
    ["bounceRate", 40],
    ["p95Latency", 250],
  ] as const) {
    const policy = normalizePolicy({
      metrics: { cartRate: false, [metric]: true },
    });
    const selected = { ...r, plan: { ...r.plan, policy } };
    assert.equal(
      evaluate(
        selected,
        { ...window, treatment: { ...window.treatment, [metric]: value } },
        33000,
      ),
      "product",
    );
    assert.equal(evaluate(selected, window, 33000), "healthy");
    assert.equal(
      evaluate(
        selected,
        { ...window, treatment: { ...window.treatment, [metric]: null } },
        33000,
      ),
      "hold",
    );
  }
});
test("configured duration, sample/request minima and strict error threshold control qualification", () => {
  assert.equal(
    evaluate(
      { ...r, plan: { ...r.plan, policy: { minTreatmentRequests: 200 } } },
      window,
      33000,
    ),
    "wait",
  );
  const selected = {
    ...r,
    plan: {
      ...r.plan,
      policy: normalizePolicy({
        observeSeconds: 60,
        maxWaitSeconds: 180,
        minSessions: 75,
        minTreatmentRequests: 100,
        maxErrorPercent: 10,
      }),
    },
  };
  assert.equal(evaluate(selected, window, 33000), "wait");
  const mature = { ...window, to: 62000 };
  assert.equal(evaluate(selected, mature, 63000), "wait");
  assert.equal(
    evaluate(
      selected,
      { ...mature, treatment: { ...mature.treatment, errors: 11 } },
      63000,
    ),
    "technical",
  );
  assert.equal(
    evaluate(
      selected,
      { ...mature, treatment: { ...mature.treatment, errors: 10 } },
      63000,
    ),
    "wait",
  );
  assert.equal(evaluate(selected, mature, 182000), "hold");
});
test("100% comparison applies each selected metric to the immutable pre-release baseline", () => {
  const selected = {
    ...r,
    stage: 1,
    plan: {
      ...r.plan,
      policy: normalizePolicy({
        metrics: { cartRate: false, bounceRate: true },
      }),
    },
    baseline: window,
  };
  assert.equal(
    evaluate(
      selected,
      {
        ...window,
        stageId: "release:1",
        control: { completed: 0, cartRate: null },
        treatment: { ...window.treatment, bounceRate: 40 },
      },
      33000,
    ),
    "product",
  );
});
test("legacy approvals retain default-policy restoration, but edits invalidate legacy permissions", () => {
  const dir = mkdtempSync(join(tmpdir(), "policy-legacy-"));
  const s = new ControllerStore(join(dir, "db.sqlite"));
  try {
    const legacy = {
      ...r,
      plan: { ...r.plan },
      state: "Awaiting approval" as const,
      stage: -1,
    };
    delete legacy.plan.policy;
    s.save(legacy);
    const oldScope = createHash("sha256")
      .update(JSON.stringify([legacy.plan, legacy.version]))
      .digest("hex");
    s.db
      .prepare("INSERT INTO approvals VALUES(?,?,?,?,?)")
      .run(legacy.id, oldScope, 1, 1, Date.now());
    assert.equal(s.authorized(s.get(legacy.id), "rollback"), true);
    const changed = s.revise(legacy.id, {
      ...legacy.plan,
      policy: { maxErrorPercent: 1 },
    });
    assert.equal(s.authorized(changed, "rollback"), false);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("watcher expiration and pause stop intake only; explicit restart opens a new bounded session", () => {
  const w = updateWatcher(undefined, {}, 1000);
  assert.equal(w.intervalSeconds, 10);
  assert.equal(w.durationSeconds, 3600);
  assert.equal(watcherActive(w, 2000), true);
  assert.equal(watcherActive(w, w.expiresAt), false);
  assert.equal(
    watcherActive(updateWatcher(w, { action: "pause" }, 2000), 2000),
    false,
  );
  assert.equal(
    watcherActive(
      updateWatcher(w, { action: "resume" }, w.expiresAt),
      w.expiresAt,
    ),
    false,
  );
  assert.equal(
    watcherActive(
      updateWatcher(w, { action: "restart" }, w.expiresAt),
      w.expiresAt,
    ),
    true,
  );
  for (const bad of [
    { intervalSeconds: 1 },
    { durationSeconds: 0 },
    { paused: "false" },
    { unknown: true },
  ])
    assert.throws(() => updateWatcher(w, bad));
});
test("operator notes and refinement requests persist against exact existing jobs without granting permissions", () => {
  const dir = mkdtempSync(join(tmpdir(), "policy-feedback-"));
  const s = new ControllerStore(join(dir, "db.sqlite"));
  try {
    initializeFeedback(s);
    const key = "owner/repo:1:" + r.plan.head;
    s.db
      .prepare("INSERT INTO ingestion VALUES(?,?,?,0)")
      .run(key, JSON.stringify({ pr: 1, head: r.plan.head }), "completed");
    recordFeedback(s, "owner/repo", "note", {
      pr: 1,
      head: r.plan.head,
      text: "Explain the fallback",
    });
    recordFeedback(s, "owner/repo", "refine", {
      jobKey: key,
      instruction: "Instrument checkout events",
    });
    assert.equal(feedbackRows(s, "owner/repo").length, 2);
    assert.equal(
      feedbackRows(s, "owner/repo").find((n) => n.kind === "refine")?.state,
      "pending",
    );
    assert.equal(s.db.prepare("SELECT count(*) n FROM approvals").get()?.n, 0);
    assert.throws(() =>
      recordFeedback(s, "other/repo", "refine", {
        jobKey: key,
        instruction: "bad scope",
      }),
    );
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("explicit retry only resets failed scoped jobs and retains original failure audit without granting permissions", () => {
  const dir = mkdtempSync(join(tmpdir(), "analysis-retry-"));
  const s = new ControllerStore(join(dir, "db.sqlite"));
  try {
    const key = "owner/repo:1:" + r.plan.head;
    s.db
      .prepare("INSERT INTO ingestion VALUES(?,?,?,?)")
      .run(
        key,
        JSON.stringify({
          pr: 1,
          head: r.plan.head,
          error: "schema unavailable",
        }),
        "failed",
        3,
      );
    s.audit("", "analysis_failed", { key, error: "schema unavailable" });
    assert.throws(() => retryAnalysis(s, "other/repo", { jobKey: key }));
    const retried = retryAnalysis(s, "owner/repo", { jobKey: key });
    assert.equal(retried.state, "pending");
    assert.equal(
      s.db.prepare("SELECT attempts FROM ingestion WHERE key=?").get(key)
        ?.attempts,
      0,
    );
    assert.throws(() => retryAnalysis(s, "owner/repo", { jobKey: key }));
    assert.equal(
      s.db
        .prepare("SELECT count(*) n FROM audit WHERE kind='analysis_failed'")
        .get()?.n,
      1,
    );
    assert.equal(
      s.db
        .prepare(
          "SELECT count(*) n FROM audit WHERE kind='analysis_retry_requested'",
        )
        .get()?.n,
      1,
    );
    assert.equal(s.db.prepare("SELECT count(*) n FROM approvals").get()?.n, 0);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("automatic repair selection is explicit missing flag/selected source metrics, never missing runtime data or arbitrary blocked infrastructure", () => {
  const selected = selectedMetrics({
    metrics: { cartRate: false, checkoutRate: true },
  });
  assert.deepEqual(selected, ["checkoutRate", "errorRate"]);
  assert.equal(repairNeeded({ classification: "needs_flag" }, selected), true);
  assert.equal(
    repairNeeded(
      {
        classification: "blocked",
        flag: { readiness: "unknown" },
        monitoring: { missingMetrics: ["checkoutRate"] },
      },
      selected,
    ),
    false,
  );
  assert.equal(
    repairNeeded(
      {
        classification: "blocked",
        flag: { readiness: "detected" },
        monitoring: { missingMetrics: [] },
      },
      selected,
    ),
    false,
  );
  assert.equal(
    repairNeeded(
      {
        classification: "progressive_rollout",
        flag: { readiness: "detected" },
        monitoring: { missingMetrics: ["cartRate"] },
      },
      selected,
    ),
    false,
  );
  assert.equal(
    repairNeeded(
      {
        classification: "progressive_rollout",
        flag: { readiness: "detected" },
        monitoring: { missingMetrics: ["checkoutRate"] },
      },
      selected,
    ),
    true,
  );
  assert.equal(
    repairNeeded(
      {
        classification: "progressive_rollout",
        flag: { readiness: "detected" },
        monitoring: undefined,
      },
      selected,
    ),
    false,
  );
});
