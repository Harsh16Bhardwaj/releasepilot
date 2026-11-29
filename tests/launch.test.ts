import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  LaunchOrchestrator,
  DEMO_REPOSITORY,
  type LaunchOperations,
} from "../src/launch.js";
import { ControllerStore, approvalScope } from "../src/controller.js";
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "launch-")),
    store = new ControllerStore(join(dir, "db.sqlite"));
  store.lock("demo");
  const release = store.create(
    {
      repo: DEMO_REPOSITORY,
      pr: 3,
      head: "a".repeat(40),
      environment: "demo",
      flag: "menu_redesign",
      percentages: [5, 100],
    },
    "progressive_rollout",
  );
  let merged = false,
    merges = 0,
    builds = 0,
    deploys = 0;
  const health = {
    commit: "b".repeat(40),
    dirty: false,
    mode: "production",
    rolloutReady: true,
  };
  const ops: LaunchOperations = {
    preflight: async () => {},
    getPR: async () => ({
      head: release.plan.head,
      merged,
      mergeSha: merged ? health.commit : null,
    }),
    merge: async (_p, head) => {
      assert.equal(head, release.plan.head);
      merges++;
      merged = true;
    },
    build: async (_p, sha) => {
      builds++;
      return {
        commit: sha,
        dirty: false,
        mode: "production",
        path: join(dir, "artifact"),
      };
    },
    deploy: async () => {
      deploys++;
      return health;
    },
    health: async () => health,
    baseline: async () => ({
      build: health.commit,
      frozen: true,
      fresh: true,
      simulatedOnly: true,
      controlCompleted: 60,
      availableMetrics: ["cartRate"],
    }),
  };
  const launch = new LaunchOrchestrator(store, ops);
  return {
    store,
    release,
    ops,
    launch,
    get merges() {
      return merges;
    },
    get builds() {
      return builds;
    },
    get deploys() {
      return deploys;
    },
    close() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
test("one exact human approval persists launch authority before merge and grants progression/restoration only after baseline", async () => {
  const f = fixture();
  try {
    const job = f.launch.approveAndLaunch(
      f.release.id,
      approvalScope(f.release),
    );
    assert.equal(
      f.store.db.prepare("SELECT count(*) n FROM launch_authorizations").get()
        ?.n,
      1,
    );
    assert.equal(
      f.store.authorized(f.store.get(f.release.id), "progress"),
      false,
    );
    assert.equal(f.merges, 0);
    for (let i = 0; i < 5; i++) await f.launch.tick(job.id);
    assert.equal(f.launch.get(job.id).state, "monitoring");
    assert.equal(f.merges, 1);
    assert.equal(f.builds, 1);
    assert.equal(f.deploys, 1);
    assert.equal(
      f.store.authorized(f.store.get(f.release.id), "progress"),
      true,
    );
    assert.equal(
      f.store.authorized(f.store.get(f.release.id), "rollback"),
      true,
    );
  } finally {
    f.close();
  }
});
test("timeout after successful merge reconciles remote exact revision without duplicate merge", async () => {
  const f = fixture();
  try {
    const merge = f.ops.merge;
    f.ops.merge = async (p, head) => {
      await merge(p, head);
      throw Error("timeout");
    };
    const job = f.launch.approveAndLaunch(
      f.release.id,
      approvalScope(f.release),
    );
    await f.launch.tick(job.id);
    await f.launch.tick(job.id);
    assert.equal(f.launch.get(job.id).state, "building");
    assert.equal(f.merges, 1);
    await f.launch.tick(job.id);
    assert.equal(f.merges, 1);
  } finally {
    f.close();
  }
});
test("changed PR, stale plan or failed preflight prevents merge and keeps release permissions absent", async () => {
  for (const kind of ["pr", "plan", "preflight"]) {
    const f = fixture();
    try {
      const job = f.launch.approveAndLaunch(
        f.release.id,
        approvalScope(f.release),
      );
      if (kind === "pr")
        f.ops.getPR = async () => ({
          head: "c".repeat(40),
          merged: false,
          mergeSha: null,
        });
      if (kind === "plan")
        f.store.revise(f.release.id, {
          ...f.release.plan,
          percentages: [10, 100],
        });
      if (kind === "preflight")
        f.ops.preflight = async () => {
          throw Error("Live foundation gate missing");
        };
      await f.launch.tick(job.id);
      assert.equal(f.launch.get(job.id).state, "failed");
      assert.equal(f.merges, 0);
      assert.equal(
        f.store.authorized(f.store.get(f.release.id), "progress"),
        false,
      );
    } finally {
      f.close();
    }
  }
});
test("wrong/dirty deployment and missing baseline do not grant exposure permissions", async () => {
  for (const kind of ["dirty", "wrong", "baseline"]) {
    const f = fixture();
    try {
      if (kind !== "baseline")
        f.ops.deploy = async () => ({
          commit: kind === "wrong" ? "c".repeat(40) : "b".repeat(40),
          dirty: kind === "dirty",
          mode: "production",
          rolloutReady: true,
        });
      else
        f.ops.baseline = async () => ({
          build: "b".repeat(40),
          frozen: true,
          fresh: false,
          simulatedOnly: true,
          controlCompleted: 60,
          availableMetrics: ["cartRate"],
        });
      const job = f.launch.approveAndLaunch(
        f.release.id,
        approvalScope(f.release),
      );
      for (let i = 0; i < 5; i++) await f.launch.tick(job.id);
      assert.equal(f.launch.get(job.id).state, "failed");
      assert.equal(
        f.store.authorized(f.store.get(f.release.id), "progress"),
        false,
      );
    } finally {
      f.close();
    }
  }
});
test("restart never silently resumes launch intents and already merged exact PR skips merge", async () => {
  const f = fixture();
  try {
    f.ops.getPR = async () => ({
      head: f.release.plan.head,
      merged: true,
      mergeSha: "b".repeat(40),
    });
    const job = f.launch.approveAndLaunch(
      f.release.id,
      approvalScope(f.release),
    );
    await f.launch.tick(job.id);
    assert.equal(f.launch.get(job.id).state, "building");
    assert.equal(f.merges, 0);
    f.launch.recover();
    await f.launch.tick(job.id);
    assert.equal(f.launch.get(job.id).state, "failed");
    assert.equal(f.builds, 0);
    assert.equal(
      f.store.authorized(f.store.get(f.release.id), "rollback"),
      false,
    );
  } finally {
    f.close();
  }
});
test("launch rejects other repositories and stale scope before durable authority exists", () => {
  const f = fixture();
  try {
    assert.throws(() => f.launch.approveAndLaunch(f.release.id, "stale"));
    const r = f.store.get(f.release.id);
    r.plan.repo = "owner/other";
    f.store.save(r);
    assert.throws(
      () => f.launch.approveAndLaunch(r.id, approvalScope(r)),
      /dedicated demo/,
    );
    assert.equal(
      f.store.db.prepare("SELECT count(*) n FROM launch_authorizations").get()
        ?.n,
      0,
    );
  } finally {
    f.close();
  }
});
test("explicit retry rechecks unchanged scope and reconciles existing merge without another merge", async () => {
  const f = fixture();
  try {
    const job = f.launch.approveAndLaunch(
      f.release.id,
      approvalScope(f.release),
    );
    await f.launch.tick(job.id);
    await f.launch.tick(job.id);
    f.launch.recover();
    assert.throws(() => f.launch.retry(job.id, "stale"));
    f.launch.retry(job.id, job.scope);
    await f.launch.tick(job.id);
    assert.equal(f.launch.get(job.id).state, "building");
    assert.equal(f.merges, 1);
    assert.equal(
      f.store.authorized(f.store.get(f.release.id), "progress"),
      false,
    );
  } finally {
    f.close();
  }
});
