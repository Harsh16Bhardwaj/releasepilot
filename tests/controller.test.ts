import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ControllerStore,
  Controller,
  approvalScope,
  evaluate,
  type Plan,
  type Adapter,
  type Window,
} from "../src/controller.js";
const plan: Plan = {
  repo: "owner/repo",
  pr: 2,
  head: "a".repeat(40),
  environment: "demo",
  flag: "menu_redesign",
  percentages: [5, 25, 50, 100],
};
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "controller-"));
  const s = new ControllerStore(join(dir, "db.sqlite"));
  s.lock("demo");
  let remote: any = { percentage: 0 },
    writes = 0;
  const a: Adapter = {
    read: async () => remote,
    desired: (_, p) => ({ percentage: p }),
    write: async (v) => {
      writes++;
      remote = v;
    },
    propagated: async () => true,
    context: async () => {},
    deployment: async () => ({
      merged: true,
      head: plan.head,
      mergeSha: "b".repeat(40),
      commit: "b".repeat(40),
      dirty: false,
      mode: "production",
      ready: true,
    }),
    baseline: async (build, now) => ({
      from: now - 60_000,
      to: now - 1000,
      build,
      releaseId: "",
      stageId: "",
      frozen: true,
      fresh: true,
      eligible: true,
      control: { completed: 60, cartRate: 60 },
      treatment: { completed: 0, cartRate: null, requests: 0, errors: 0 },
    }),
    window: async (r, from, to) => ({
      from,
      to,
      build: r.build!,
      releaseId: r.id,
      stageId: `${r.id}:${r.stage}`,
      frozen: true,
      fresh: true,
      eligible: true,
      control: { completed: 60, cartRate: 60 },
      treatment: { completed: 60, cartRate: 65, requests: 100, errors: 0 },
    }),
  };
  return {
    s,
    a,
    dir,
    get writes() {
      return writes;
    },
    remote: (v: any) => (remote = v),
    close() {
      s.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
test("immutable plan revisions invalidate approvals; unsupported analysis and concurrent releases rejected", () => {
  const f = fixture();
  try {
    assert.throws(() => f.s.create(plan, "blocked"));
    const r = f.s.create(plan, "progressive_rollout");
    assert.throws(() =>
      f.s.create({ ...plan, repo: "other/repo" }, "progressive_rollout"),
    );
    const scope = approvalScope(r);
    f.s.revise(r.id, { ...plan, percentages: [10, 100] });
    assert.throws(() => f.s.approve(r.id, scope, true, true));
    assert.equal(f.s.db.prepare("SELECT count(*) n FROM plans").get()?.n, 2);
  } finally {
    f.close();
  }
});
test("global SQLite environment ownership excludes a second repository worker", () => {
  const f = fixture();
  const second = new ControllerStore(join(f.dir, "db.sqlite"));
  try {
    assert.throws(() => second.lock("demo"), /owned/);
  } finally {
    second.close();
    f.close();
  }
});
test("unmerged, wrong commit, dirty and development deployments cannot expose", async () => {
  for (const change of [
    { merged: false },
    { commit: "c".repeat(40) },
    { dirty: true },
    { mode: "development" },
  ]) {
    const f = fixture();
    try {
      const base = f.a.deployment;
      f.a.deployment = async (p) => ({ ...(await base(p)), ...change });
      const r = f.s.create(plan, "progressive_rollout");
      f.s.approve(r.id, approvalScope(r), true, true);
      await new Controller(f.s, f.a).tick(r.id);
      assert.equal(f.writes, 0);
      assert.equal(f.s.get(r.id).stage, -1);
    } finally {
      f.close();
    }
  }
});
test("changed PR invalidates authorization and restart holds instead of resuming", async () => {
  const f = fixture();
  try {
    const r = f.s.create(plan, "progressive_rollout");
    f.s.approve(r.id, approvalScope(r), true, true);
    const base = f.a.deployment;
    f.a.deployment = async (p) => ({
      ...(await base(p)),
      head: "c".repeat(40),
    });
    await new Controller(f.s, f.a).tick(r.id);
    assert.equal(f.s.get(r.id).state, "Held");
    f.s.recover();
    assert.equal(f.writes, 0);
  } finally {
    f.close();
  }
});
test("persisted intent reconciles timeout-after-write without duplicate mutation", async () => {
  const f = fixture();
  try {
    const write = f.a.write;
    f.a.write = async (v) => {
      await write(v);
      throw Error("network timeout");
    };
    const r = f.s.create(plan, "progressive_rollout");
    f.s.approve(r.id, approvalScope(r), true, true);
    await new Controller(f.s, f.a, async () => {}).tick(r.id, 100_000);
    assert.equal(f.writes, 1);
    assert.equal(f.s.get(r.id).state, "Observing");
    assert.equal(
      f.s.db.prepare("SELECT state FROM intents").get()?.state,
      "verified",
    );
    f.s.recover();
    assert.equal(f.s.get(r.id).state, "Held");
  } finally {
    f.close();
  }
});
test("bounded retries, auth repair and external drift remain held", async () => {
  for (const auth of [false, true]) {
    const f = fixture();
    try {
      let attempts = 0;
      f.a.write = async () => {
        attempts++;
        throw Error(auth ? "HTTP 401" : "timeout");
      };
      const r = f.s.create(plan, "progressive_rollout");
      f.s.approve(r.id, approvalScope(r), true, true);
      await new Controller(f.s, f.a, async () => {}).tick(r.id, 100_000);
      assert.equal(attempts, auth ? 1 : 3);
      assert.equal(f.s.get(r.id).state, "Held");
    } finally {
      f.close();
    }
  }
});
test("observation never progresses by timer and overlapping/preview/stale windows hold", async () => {
  const f = fixture();
  try {
    const r = f.s.create(plan, "progressive_rollout");
    f.s.approve(r.id, approvalScope(r), true, true);
    const c = new Controller(f.s, f.a);
    await c.tick(r.id, 100_000);
    let active = f.s.get(r.id);
    let w = await f.a.window(active, 100_000, 131_000);
    for (const bad of [
      { fresh: false },
      { eligible: false },
      { from: 99_999 },
      { releaseId: "other" },
      { build: plan.head },
    ])
      assert.equal(evaluate(active, { ...w, ...bad }, 132_000), "hold");
    assert.equal(
      evaluate(
        active,
        { ...w, treatment: { ...w.treatment, completed: 1 } },
        132_000,
      ),
      "wait",
    );
    assert.equal(
      evaluate(
        active,
        { ...w, treatment: { ...w.treatment, completed: 1 } },
        221_000,
      ),
      "hold",
    );
    f.remote({ percentage: 99 });
    await c.tick(r.id, 132_000);
    assert.equal(f.s.get(r.id).state, "Held");
    assert.equal(f.writes, 1);
  } finally {
    f.close();
  }
});
test("two nonoverlapping product breaches restore original; failed rollback keeps incident open", async () => {
  for (const fail of [false, true]) {
    const f = fixture();
    try {
      const r = f.s.create(plan, "progressive_rollout");
      f.s.approve(r.id, approvalScope(r), true, true);
      const c = new Controller(f.s, f.a, async () => {});
      await c.tick(r.id, 100_000);
      const get = f.a.window;
      f.a.window = async (r, from, to) => {
        const w = await get(r, from, to);
        w.treatment.cartRate = 40;
        return w;
      };
      await c.tick(r.id, 132_000);
      assert.equal(f.s.get(r.id).breaches, 1);
      if (fail)
        f.a.write = async () => {
          throw Error("HTTP 403");
        };
      await c.tick(r.id, 164_000);
      assert.equal(
        f.s.get(r.id).state,
        fail ? "Rollback failed" : "Rolled back",
      );
      assert.equal(
        f.s.db.prepare("SELECT resolved FROM incidents").get()?.resolved,
        fail ? 0 : 1,
      );
    } finally {
      f.close();
    }
  }
});
test("technical breach cannot rollback without separate permission", async () => {
  const f = fixture();
  try {
    const r = f.s.create(plan, "progressive_rollout");
    f.s.approve(r.id, approvalScope(r), true, false);
    const c = new Controller(f.s, f.a);
    await c.tick(r.id, 100_000);
    const get = f.a.window;
    f.a.window = async (r, from, to) => {
      const w = await get(r, from, to);
      w.treatment.errors = 6;
      return w;
    };
    await c.tick(r.id, 132_000);
    assert.equal(f.s.get(r.id).state, "Held");
    assert.equal(f.writes, 1);
    assert.equal(
      f.s.db.prepare("SELECT resolved FROM incidents").get()?.resolved,
      0,
    );
  } finally {
    f.close();
  }
});

test("restart before a stage write reconciles without exposing or skipping a stage", async () => {
  const f = fixture();
  try {
    const r = f.s.create(plan, "progressive_rollout");
    r.stage = 0;
    r.state = "Applying";
    r.original = { percentage: 0 };
    r.expected = r.original;
    r.build = "b".repeat(40);
    f.s.save(r);
    f.s.db
      .prepare("INSERT INTO intents VALUES(?,?,?,?,?,?,0)")
      .run(
        "interrupted",
        r.id,
        "stage",
        JSON.stringify(r.original),
        JSON.stringify({ percentage: 5 }),
        "pending",
      );
    f.s.recover("demo");
    const c = new Controller(f.s, f.a);
    await c.reconcile(r.id);
    const reviewed = f.s.get(r.id);
    assert.equal(reviewed.stage, -1);
    assert.equal(reviewed.state, "Awaiting approval");
    assert.equal(f.s.authorized(reviewed, "progress"), false);
    assert.equal(f.writes, 0);
    f.s.approve(r.id, approvalScope(reviewed), true, true);
    await c.tick(r.id, 100_000);
    assert.equal(f.s.get(r.id).stage, 0);
    assert.equal(f.writes, 1);
  } finally {
    f.close();
  }
});
test("frozen pre-release baseline is used at 100 percent; low baseline cannot pass", async () => {
  const f = fixture();
  try {
    const r = f.s.create(
      { ...plan, percentages: [100] },
      "progressive_rollout",
    );
    f.s.approve(r.id, approvalScope(r), true, true);
    const c = new Controller(f.s, f.a);
    await c.tick(r.id, 100_000);
    const active = f.s.get(r.id);
    const w = await f.a.window(active, 100_000, 131_000);
    w.control = { completed: 0, cartRate: null };
    assert.equal(evaluate(active, w, 132_000), "healthy");
    active.baseline!.control.completed = 0;
    assert.equal(evaluate(active, w, 221_000), "hold");
  } finally {
    f.close();
  }
});
