import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ControllerStore, approvalScope } from "../src/controller.js";
import { proposeFromAnalysis } from "../src/proposal.js";
const analysis = {
  repository: "owner/repo",
  pr: 1,
  headSha: "a".repeat(40),
  classification: "progressive_rollout",
  flag: { key: "menu_redesign", readiness: "detected", fallback: "original" },
  stages: [
    { percentage: 5 },
    { percentage: 25 },
    { percentage: 50 },
    { percentage: 100 },
  ],
};
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "pilot-proposal-"));
  const store = new ControllerStore(join(dir, "controller.sqlite"));
  return {
    store,
    close() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
test("validated progressive analysis creates one awaiting proposal with no release permissions or mutation intents", () => {
  const f = fixture();
  try {
    const result = proposeFromAnalysis(f.store, "owner/repo", "demo", analysis);
    assert.equal(result.status, "created");
    const r = f.store.get(result.releaseId!);
    assert.equal(r.state, "Awaiting approval");
    assert.deepEqual(r.plan.percentages, [5, 25, 50, 100]);
    assert.equal(f.store.authorized(r, "progress"), false);
    assert.equal(f.store.authorized(r, "rollback"), false);
    assert.equal(
      f.store.db.prepare("SELECT count(*) n FROM intents").get()?.n,
      0,
    );
    assert.equal(
      proposeFromAnalysis(f.store, "owner/repo", "demo", analysis).status,
      "existing",
    );
    assert.equal(f.store.all().length, 1);
  } finally {
    f.close();
  }
});
test("blocked/needs-flag/unsupported-flag classifications never create a release", () => {
  const f = fixture();
  try {
    for (const classification of ["blocked", "needs_flag", "no_release_needed"])
      assert.equal(
        proposeFromAnalysis(f.store, "owner/repo", "demo", {
          ...analysis,
          classification,
        }).status,
        "skipped",
      );
    assert.equal(
      proposeFromAnalysis(f.store, "owner/repo", "demo", {
        ...analysis,
        flag: { ...analysis.flag, key: "other" },
      }).status,
      "skipped",
    );
    assert.equal(f.store.all().length, 0);
  } finally {
    f.close();
  }
});
test("new head supersedes only an unexposed awaiting proposal and invalidates its previous scope", () => {
  const f = fixture();
  try {
    const created = proposeFromAnalysis(
      f.store,
      "owner/repo",
      "demo",
      analysis,
    );
    const before = f.store.get(created.releaseId!);
    const oldScope = approvalScope(before);
    assert.equal(
      proposeFromAnalysis(f.store, "owner/repo", "demo", {
        ...analysis,
        headSha: "b".repeat(40),
      }).status,
      "revised",
    );
    const after = f.store.get(before.id);
    assert.equal(after.version, 2);
    assert.equal(after.plan.head, "b".repeat(40));
    assert.equal(after.state, "Awaiting approval");
    assert.throws(
      () => f.store.approve(after.id, oldScope, true, true),
      /Stale/,
    );
    assert.equal(f.store.authorized(after, "progress"), false);
  } finally {
    f.close();
  }
});
test("approved/active releases are left intact; proposal validation failure has its own audit", () => {
  const f = fixture();
  try {
    const created = proposeFromAnalysis(
      f.store,
      "owner/repo",
      "demo",
      analysis,
    );
    const before = f.store.get(created.releaseId!);
    f.store.approve(before.id, approvalScope(before), true, true);
    assert.equal(
      proposeFromAnalysis(f.store, "owner/repo", "demo", {
        ...analysis,
        headSha: "b".repeat(40),
      }).status,
      "deferred",
    );
    assert.equal(f.store.get(before.id).plan.head, before.plan.head);
    assert.equal(f.store.authorized(f.store.get(before.id), "progress"), true);
    assert.equal(f.store.all().length, 1);
  } finally {
    f.close();
  }
  const g = fixture();
  try {
    const result = proposeFromAnalysis(g.store, "owner/repo", "demo", {
      ...analysis,
      stages: [{ percentage: 5 }],
    });
    assert.equal(result.status, "failed");
    assert.equal(g.store.all().length, 0);
    assert.ok(
      g.store.db
        .prepare("SELECT 1 FROM audit WHERE kind='proposal_failed'")
        .get(),
    );
    assert.equal(
      g.store.db
        .prepare("SELECT count(*) n FROM audit WHERE kind='analysis_failed'")
        .get()?.n,
      0,
    );
  } finally {
    g.close();
  }
});
