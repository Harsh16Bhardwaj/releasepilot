import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store.js";
import { GitHub } from "../src/github.js";
import { config } from "../src/config.js";
import { scope } from "../src/flagsmith.js";
import {
  foundationGate,
  recordBundleProof,
  withFoundation,
} from "../src/gate.js";
import { ControllerStore, approvalScope } from "../src/controller.js";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "pilot-gate-"));
  const store = new Store("test/repo", dir);
  const cfg = config({});
  const github = new GitHub("test/repo");
  github.get = async () => ({ head: { sha: "a".repeat(40) } });
  return {
    dir,
    store,
    cfg,
    github,
    close() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
test("observer without any PR proof cannot record release permissions or invoke exposure writes", async () => {
  const f = fixture();
  const c = new ControllerStore(join(f.dir, "controller.sqlite"));
  try {
    const r = c.create(
      {
        repo: "test/repo",
        pr: 1,
        head: "a".repeat(40),
        environment: "demo",
        flag: "menu_redesign",
        percentages: [5, 100],
      },
      "progressive_rollout",
    );
    const gate = await foundationGate(f.store, f.cfg, f.github);
    assert.equal(gate.passed, false);
    assert.equal(gate.checks.realPR, false);
    await assert.rejects(
      () =>
        withFoundation(
          f.store,
          f.cfg,
          f.github,
          { pr: 1, head: r.plan.head },
          () => c.approve(r.id, approvalScope(r), true, true),
        ),
      /foundation gate blocks/,
    );
    assert.equal(c.authorized(c.get(r.id), "progress"), false);
    assert.equal(c.get(r.id).state, "Awaiting approval");
    let writes = 0;
    await assert.rejects(
      () =>
        withFoundation(
          f.store,
          f.cfg,
          f.github,
          { pr: 1, head: r.plan.head },
          () => {
            writes++;
          },
        ),
      /foundation gate blocks/,
    );
    assert.equal(writes, 0);
  } finally {
    c.close();
    f.close();
  }
});
test("real-bundle recording supplies revision proof/profile, but never invents AI or Flagsmith proof", async () => {
  const f = fixture();
  try {
    const bundle = {
      pr: 1,
      headSha: "a".repeat(40),
      files: [{}],
      profile: { repository: "test/repo", commit: "b".repeat(40) },
    } as any;
    recordBundleProof(f.store, bundle);
    const gate = await foundationGate(f.store, f.cfg, f.github);
    assert.equal(gate.checks.realPR, true);
    assert.equal(gate.checks.freshCodexAnalysis, false);
    assert.equal(gate.checks.flagsmithMutationReadbackCohortsAndRestore, false);
    assert.equal(gate.passed, false);
    assert.equal(f.store.latest("profile").commit, bundle.profile.commit);
  } finally {
    f.close();
  }
});
test("simulated proof records test exact revision, expiry and outstanding-restoration rejection only", async () => {
  const f = fixture();
  try {
    const now = new Date().toISOString();
    const head = "a".repeat(40);
    f.store.record("github_proof", { at: now, pr: 1, headSha: head });
    f.store.record("analysis", {
      repository: "test/repo",
      analyzedAt: now,
      pr: 1,
      headSha: head,
    });
    f.store.record("flagsmith_proof", {
      at: now,
      scope: scope(f.cfg),
      restored: true,
    });
    assert.equal(
      (await foundationGate(f.store, f.cfg, f.github, { pr: 1, head })).passed,
      true,
    );
    assert.equal(
      (await foundationGate(f.store, f.cfg, f.github, { pr: 2, head })).passed,
      false,
    );
    f.github.get = async () => ({ head: { sha: "c".repeat(40) } });
    assert.equal(
      (await foundationGate(f.store, f.cfg, f.github, { pr: 1, head })).passed,
      false,
    );
    f.github.get = async () => ({ head: { sha: head } });
    f.store.record("probe_snapshot", { id: "unrestored" });
    assert.equal(
      (await foundationGate(f.store, f.cfg, f.github, { pr: 1, head })).checks
        .noOutstandingRestoration,
      false,
    );
    f.store.record("probe_restored", { snapshotId: "unrestored" });
    f.store.record("flagsmith_proof", {
      at: new Date(Date.now() - 25 * 3600_000).toISOString(),
      scope: scope(f.cfg),
      restored: true,
    });
    assert.equal(
      (await foundationGate(f.store, f.cfg, f.github, { pr: 1, head })).passed,
      false,
    );
  } finally {
    f.close();
  }
});
