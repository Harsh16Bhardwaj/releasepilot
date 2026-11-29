import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { RequestBudget, stagedBehaviour } from "../src/traffic/staged.js";
import { validateOptions } from "../src/traffic/simulator.js";
import { BiteData } from "../src/bite/data.js";
import { metrics } from "../src/bite/metrics.js";
import { createServer } from "node:http";
import { once } from "node:events";
import { runTraffic } from "../src/traffic/simulator.js";

test("one FIFO request budget caps concurrent callers and seeded jitter never accelerates traffic", async () => {
  async function sequence(jitter: number) {
    let now = 0;
    const waits: number[] = [];
    const budget = new RequestBudget(10, "recording", jitter, new AbortController().signal, () => now,
      async ms => { waits.push(ms); now += ms; });
    await Promise.all(Array.from({ length: 20 }, () => budget.take()));
    assert.equal(budget.count, 20);
    return { now, waits };
  }
  assert.equal((await sequence(0)).now, 1900);
  const jitter = await sequence(0.1);
  assert.ok(jitter.now >= 1900 && jitter.now <= 2090);
  assert.deepEqual(jitter, await sequence(0.1));
  assert.ok(jitter.waits.every(ms => ms >= 100));
});

test("stage_drop preserves early healthy stages and all control behavior, then drops actual dwell/engagement", () => {
  for (let i = 0; i < 100; i++) {
    for (const stage of [3, 8]) assert.deepEqual(stagedBehaviour("42", i, "healthy", "redesign", stage), stagedBehaviour("42", i, "stage_drop", "redesign", stage));
    for (const stage of [3, 8, 20, 50, 100]) assert.deepEqual(stagedBehaviour("42", i, "healthy", "original", stage), stagedBehaviour("42", i, "stage_drop", "original", stage));
  }
  const healthy = Array.from({ length: 1000 }, (_, i) => stagedBehaviour("42", i, "healthy", "redesign", 20));
  const degraded = Array.from({ length: 1000 }, (_, i) => stagedBehaviour("42", i, "stage_drop", "redesign", 20));
  assert.ok(healthy.filter(b => b.engage).length - degraded.filter(b => b.engage).length > 400);
  assert.ok(healthy.every(b => b.activeSeconds >= 4));
  assert.ok(degraded.every(b => b.activeSeconds < 1));
});

test("request-budget settings preserve legacy defaults and reject preview substitution for stage-aware sampling", () => {
  assert.equal(validateOptions({}).rateUnit, "visits");
  assert.throws(() => validateOptions({ scenario: "stage_drop" }), /actual Flagsmith/);
  const option = validateOptions({ mode: "flagsmith", scenario: "stage_drop", rateUnit: "requests", stageAware: true, oversampleTreatment: true, rate: 10, durationSeconds: 300 });
  assert.equal(option.batchSessions, 24);
  assert.throws(() => validateOptions({ ...option, jitter: 0.5 }), /jitter/);
});

test("engagement and active-time aggregates require completed server-timestamped heartbeat coverage", () => {
  const dir = mkdtempSync(join(tmpdir(), "retention-metrics-"));
  const data = new BiteData(join(dir, "data.sqlite"));
  try {
    const now = Date.now(), from = now - 20_000, to = now - 1000;
    const a = data.createSession(randomUUID(), "original", "flagsmith", "build", false, { simulated: true, releaseId: "release", stageId: "stage" });
    const b = data.createSession(randomUUID(), "redesign", "flagsmith", "build", false, { simulated: true, releaseId: "release", stageId: "stage" });
    for (const [session, activeSeconds, engaged] of [[a, 4, true], [b, 0.4, false]] as const) {
      data.db.prepare("UPDATE sessions SET created=?,last_seen=?,completed=? WHERE id=?").run(now - 10_000, now - 2000, now - 1500, session.id);
      data.db.prepare("INSERT INTO events(id,session_id,name,created) VALUES(?,?,?,?)").run(randomUUID(), session.id, "page_view", now - 8000);
      data.db.prepare("INSERT INTO events(id,session_id,name,created) VALUES(?,?,?,?)").run(randomUUID(), session.id, "active_time", now - 8000 + activeSeconds * 1000);
      if (engaged) data.db.prepare("INSERT INTO events(id,session_id,name,created) VALUES(?,?,?,?)").run(randomUUID(), session.id, "item_click", now - 3000);
    }
    const result = metrics(data, { from, to, build: "build", releaseId: "release", stageId: "stage" }, now);
    assert.equal(result.cohorts.original.avgActiveSeconds, 4);
    assert.equal(result.cohorts.redesign.avgActiveSeconds, 0.4);
    assert.equal(result.cohorts.original.engagementRatePercent, 100);
    assert.equal(result.cohorts.redesign.engagementRatePercent, 0);
    assert.equal(result.cohorts.redesign.activeTimeCoveragePercent, 100);
    const missing = data.createSession(randomUUID(), "original", "flagsmith", "other");
    data.db.prepare("UPDATE sessions SET created=?,last_seen=?,completed=? WHERE id=?").run(now - 10_000, now - 2000, now - 1500, missing.id);
    const absent = metrics(data, { from, to, build: "other" }, now);
    assert.equal(absent.cohorts.original.avgActiveSeconds, null);
    assert.equal(absent.cohorts.original.activeTimeCoveragePercent, 0);
    assert.equal(absent.cohorts.redesign.avgActiveSeconds, null);
  } finally { data.db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("finite staged HTTP batch drains, shares the request cap and measures real dwell without preview overrides", { timeout: 35_000 }, async () => {
  const arrivals: number[] = [], timing = new Map<string, { page?: number; active?: number; completed?: number }>();
  let sessions = 0;
  const server = createServer(async (req, res) => {
    arrivals.push(performance.now());
    assert.equal(req.headers["x-bite-preview"], undefined);
    const visitor = /bite_visitor=([^;]+)/.exec(req.headers.cookie || "")?.[1] || "";
    const current = timing.get(visitor) || {};
    timing.set(visitor, current);
    let raw = ""; for await (const chunk of req) raw += chunk;
    let body: any = {};
    if (req.url === "/api/flags") body = { source: "flagsmith", percentage: 3, stageId: "test:0", releasePercentage: 3, sdkRefreshFailed: false };
    if (req.url === "/api/session") body = { version: sessions++ % 2 ? "redesign" : "original", source: "flagsmith", preview: false };
    if (req.url === "/api/events") {
      const event = JSON.parse(raw);
      if (event.name === "page_view") current.page = performance.now();
      if (event.name === "active_time") current.active = performance.now();
      assert.equal(event.duration, undefined);
      assert.equal(event.timestamp, undefined);
    }
    if (req.url === "/api/session/end") current.completed = performance.now();
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(body));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  try {
    const result = await runTraffic(validateOptions({ baseUrl: `http://127.0.0.1:${port}`, mode: "flagsmith", rateUnit: "requests", stageAware: true, oversampleTreatment: false, rate: 10, sessions: 16, batchSessions: 16, durationSeconds: 60, scenario: "healthy" }), randomUUID(), new AbortController().signal, () => {});
    assert.equal(result.completed, 16);
    assert.equal(result.failed, 0);
    assert.equal(result.original, 8); assert.equal(result.redesign, 8);
    assert.equal(result.batches, 1);
    assert.equal(arrivals.length, result.requests);
    // HTTP arrival spacing can compress under concurrent runner/socket scheduling;
    // assert the measured total budget, not exact inter-packet arrival timing.
    assert.ok(arrivals.at(-1)! - arrivals[0] >= (arrivals.length - 1) * 95, "all requests honor the total 10rps budget");
    for (const value of [...timing.values()].filter(v => v.page !== undefined)) {
      assert.ok(value.completed && value.active && value.active - value.page! >= 3900, "real active-time wait was observed by the server");
    }
  } finally { server.close(); await once(server, "close"); }
});
