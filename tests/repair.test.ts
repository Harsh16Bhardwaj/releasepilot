import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { config } from "../src/config.js";
import { GitHub } from "../src/github.js";
import type { Bundle } from "../src/analysis.js";
import { RepairWorker, validateRepairPatch, addPrometheusDependency, type RepairRequest } from "../src/repair-worker.js";
const head = "a".repeat(40);
const repo = "owner/bite";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const app = 'declare const session: {version:string}; const redesigned = false; const view = redesigned ? "app redesign" : "app original";';
const server = 'declare const sdk:any; const flags = sdk.getIdentityFlags("visitor"); flags.isFeatureEnabled("menu_redesign");';
const packageContent = JSON.stringify({ dependencies: { "@flagsmith/nodejs": "9.5.0" } });
const sources = [{ path: "apps/bite/src/App.tsx", content: app, baseHash: sha(app) }, { path: "src/bite/server.ts", content: server, baseHash: sha(server) }, { path: "package.json", content: packageContent, baseHash: sha(packageContent) }];
function request(): RepairRequest {
  return { bundle: { repository: repo, pr: 1, headSha: head, files: [], profile: { paths: sources.map(s => s.path) } } as unknown as Bundle,
    analysis: { classification: "needs_flag", flag: { readiness: "missing" } }, metrics: [] };
}
const patch = () => ({ repository: repo, pr: 1, headSha: head, summary: "Gate redesigned presentation", flagStrategy: "Server-issued version with original fallback", metricStrategy: "Preserve existing collector", changes: [{ path: sources[0].path, baseHash: sources[0].baseHash, content: app.replace("const redesigned = false", 'const redesigned = session?.version === "redesign"'), edits:null, reason: "Honor flag" }], limitations: ["Full build/runtime checks not executed"] });

test("bounded anchored edits preserve unrelated source and reject ambiguous matches", () => {
  const value:any=patch();value.changes[0].content=null;
  value.changes[0].edits=[{before:'const redesigned = false',after:'const redesigned = session?.version === "redesign"'}];
  const result=validateRepairPatch(value,request(),sources);
  assert.equal(result.patch.changes[0].content,patch().changes[0].content);
  value.changes[0].edits[0].before='not present';
  assert.throws(()=>validateRepairPatch(value,request(),sources),/anchor/);
  value.changes[0].edits[0].before='const';
  assert.throws(()=>validateRepairPatch(value,request(),sources),/anchor/);
});

test("repair patches require exact revision/source hashes, bounded paths and real fallback code", () => {
  assert.equal(validateRepairPatch(patch(), request(), sources).checks.filter(c => c.status === "not_run").length, 2);
  const stale = patch(); stale.headSha = "b".repeat(40);
  assert.throws(() => validateRepairPatch(stale, request(), sources), /revision/);
  const mismatch = patch(); mismatch.changes[0].baseHash = "wrong";
  assert.throws(() => validateRepairPatch(mismatch, request(), sources), /hash/);
  const unsafe = patch(); unsafe.changes[0].path = "../.env";
  assert.throws(() => validateRepairPatch(unsafe, request(), sources), /path/);
  const superficial = patch(); superficial.changes[0].content = '// menu_redesign fixes everything\nconst redesigned=true;';
  assert.throws(() => validateRepairPatch(superficial, request(), sources), /presentation/);
  const syntax = patch(); syntax.changes[0].content += '\nconst missing = ;';
  assert.throws(() => validateRepairPatch(syntax, request(), sources), /parse/);
});

test("selected missing metrics cannot be published as covered", () => {
  const input = request(); input.metrics = { selected: ["cartRate"] };
  assert.throws(() => validateRepairPatch(patch(), input, sources), /adapter remains missing/);
});

function fixture(timeoutAfterPr = false, missingSdk = false) {
  const dir = mkdtempSync(join(tmpdir(), "repair-test-"));
  let now = Date.now(), writes = 0, prs = 0, generations = 0;
  let branchSha: string | null = null, openPr: any = null;
  const github = new GitHub(repo);
  const sourcePr = { head: { sha: head, ref: "feature/menu", repo: { full_name: repo } }, base: { repo: { full_name: repo } }, state: "open" };
  github.get = async (path: string) => {
    if (path.endsWith("/pulls/1")) return sourcePr;
    if (path.includes("/git/commits/")) return { tree: { sha: "base-tree" } };
    const source = sources.find(s => path.includes("/contents/" + s.path + "?"));
    if (source) {
      const content = missingSdk && source.path === "package.json" ? '{"dependencies":{}}' : source.content;
      return { type: "file", encoding: "base64", size: content.length, content: Buffer.from(content).toString("base64") };
    }
    throw Error("Unexpected read " + path);
  };
  const transport = { request: async (path: string, method = "GET", body?: any): Promise<any> => {
    if (path.includes("/git/ref/heads/")) {
      if (!branchSha) throw Object.assign(Error("not found"), { status: 404 });
      return { object: { sha: branchSha } };
    }
    if (method === "POST") writes++;
    if (path.endsWith("/git/blobs")) return { sha: "blob" };
    if (path.endsWith("/git/trees")) return { sha: "next-tree" };
    if (path.endsWith("/git/commits")) return { sha: "c".repeat(40) };
    if (path.endsWith("/git/refs")) { branchSha = body.sha; return {}; }
    if (path.includes("/pulls?")) return openPr ? [openPr] : [];
    if (path.endsWith("/pulls") && method === "POST") {
      prs++; openPr = { number: 2, html_url: "https://github.com/owner/bite/pull/2" };
      assert.equal(body.base, "feature/menu");
      assert.match(body.body, /not_run: Trusted full build/);
      if (timeoutAfterPr) throw Error("ambiguous timeout after PR write");
      return openPr;
    }
    throw Error("Unexpected write " + path);
  } };
  const deps = { transport, generate: async () => { generations++; return patch(); }, now: () => now };
  let worker = new RepairWorker(repo, config({}), github, join(dir, "jobs.sqlite"), deps);
  return { get worker() { return worker; }, sourcePr, advance() { now += 120_000; }, drift() { branchSha = "e".repeat(40); }, restart() { worker.close(); worker = new RepairWorker(repo, config({}), github, join(dir, "jobs.sqlite"), deps); }, counters: () => ({ writes, prs, generations }), close() { worker.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test("worker creates one review-only stacked PR and deduplicates the exact source request", async () => {
  const f = fixture();
  try {
    const first = f.worker.enqueue(request());
    assert.equal(f.worker.enqueue(request()).id, first.id);
    await f.worker.tick();
    const result = f.worker.list()[0];
    assert.equal(result.state, "awaiting_review");
    assert.equal(result.url, "https://github.com/owner/bite/pull/2");
    assert.equal(result.fullChecksPassed, false);
    await f.worker.tick();
    assert.equal(f.counters().prs, 1);
    assert.equal(f.counters().generations, 1);
  } finally { f.close(); }
});

test("manual repair retry is bounded to a failed scoped job and preserves failure history", () => {
  const f=fixture();
  try {
    const job=f.worker.enqueue(request());
    assert.throws(()=>f.worker.retry(job.id),/failed repair/);
    f.worker.db.prepare("UPDATE repair_jobs SET state='failed',attempts=3,error='test failure' WHERE id=?").run(job.id);
    const result=f.worker.retry(job.id);
    assert.equal(result.state,'queued');assert.equal(result.attempts,0);
    assert.equal(f.worker.db.prepare("SELECT count(*) n FROM repair_events WHERE kind='repair_retry_requested'").get()?.n,1);
    assert.deepEqual(f.counters(),{writes:0,prs:0,generations:0});
    assert.throws(()=>f.worker.retry('different-job'),/failed repair/);
  } finally {f.close();}
});

test("ambiguous PR creation is reconciled instead of creating a duplicate", async () => {
  const f = fixture(true);
  try {
    f.worker.enqueue(request()); await f.worker.tick();
    assert.equal(f.worker.list()[0].state, "failed");
    f.advance(); await f.worker.tick();
    assert.equal(f.worker.list()[0].state, "awaiting_review");
    assert.equal(f.counters().prs, 1);
    assert.equal(f.counters().generations, 1);
  } finally { f.close(); }
});

test("changed/fork source is held without model or external writes", async () => {
  const f = fixture();
  try {
    f.worker.enqueue(request()); f.sourcePr.head.sha = "d".repeat(40);
    await f.worker.tick();
    assert.equal(f.worker.list()[0].state, "superseded");
    assert.deepEqual(f.counters(), { writes: 0, prs: 0, generations: 0 });
  } finally { f.close(); }
});

test("missing supported SDK is a setup requirement, never a fabricated integration", async () => {
  const f = fixture(false, true);
  try {
    f.worker.enqueue(request()); await f.worker.tick();
    assert.equal(f.worker.list()[0].state, "needs_setup");
    assert.deepEqual(f.counters(), { writes: 0, prs: 0, generations: 0 });
  } finally { f.close(); }
});

test("restart recovers saved publishing state and never overwrites external repair-branch drift", async () => {
  const f = fixture(true);
  try {
    f.worker.enqueue(request()); await f.worker.tick();
    f.worker.db.prepare("UPDATE repair_jobs SET state='checking'").run();
    f.restart(); f.advance(); await f.worker.tick();
    assert.equal(f.worker.list()[0].state, "awaiting_review");
    assert.equal(f.counters().generations, 1);
    // A fresh request gets its own branch; force a previously interrupted job
    // back to publishing to exercise read-before-write drift reconciliation.
    f.worker.db.prepare("UPDATE repair_jobs SET state='publishing',attempts=1,next_at=0").run();
    f.drift(); await f.worker.tick();
    assert.equal(f.worker.list()[0].state, "failed");
    assert.match(f.worker.list()[0].error, /changed externally/);
    assert.equal(f.counters().prs, 1);
  } finally { f.close(); }
});

test("vetted Prometheus overlay adds only pinned library metadata without executing package scripts", async () => {
  const pkg = JSON.stringify({ name: "bite", dependencies: { react: "19.3.1" }, scripts: { test: "must never execute" } });
  const lock = JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "bite", dependencies: { react: "19.3.1" } } } });
  const files = [{ path: "package.json", content: pkg, baseHash: sha(pkg) }, { path: "package-lock.json", content: lock, baseHash: sha(lock) }];
  const changes = [{ path: "src/bite/repair-telemetry.ts", baseHash: null, content: 'import { Registry } from "prom-client";', reason: "instrumentation" }];
  const dependencies: Record<string, any> = { "prom-client": { "@opentelemetry/api": "^1.4.0", tdigest: "^0.1.1" }, tdigest: { bintrees: "1.0.2" } };
  const result = await addPrometheusDependency(files, changes, async (name, version) => ({ name, version, dependencies: dependencies[name], license: "Apache-2.0", dist: { tarball: "https://registry.npmjs.org/a.tgz", integrity: "sha512-YWJjZA==" } }));
  assert.equal(result.length, 3);
  const updated = JSON.parse(result.find(c => c.path === "package.json")!.content);
  assert.equal(updated.dependencies["prom-client"], "15.1.3");
  assert.equal(updated.scripts.test, "must never execute");
  await assert.rejects(() => addPrometheusDependency(files, changes, async (name, version) => ({ name, version, dist: { tarball: "https://evil.example/a", integrity: "sha512-YWJjZA==" } })), /metadata/);
});
