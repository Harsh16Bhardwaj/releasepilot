import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { Ajv } from "ajv";
import { command, type Bundle } from "./analysis.js";
import { root, redact, repository, type Config } from "./config.js";
import type { GitHub } from "./github.js";
import { RepairGitHub } from "./repair-github.js";

export const REPAIR_PREFIX = "efficiency/pilot-repair-";
const schemaPath = join(root, "schemas", "repair.schema.json");
const schema = new Ajv({ allErrors: true }).compile(JSON.parse(readFileSync(schemaPath, "utf8")));
const paths = new Set(["apps/bite/src/App.tsx", "apps/bite/src/main.tsx", "apps/bite/src/style.css", "apps/bite/src/baseline.css", "src/bite/server.ts", "src/bite/data.ts", "src/bite/metrics.ts", "src/bite/repair-telemetry.ts", "apps/bite/src/repair-telemetry.ts"]);
const additions = new Set(["src/bite/repair-telemetry.ts", "apps/bite/src/repair-telemetry.ts", "src/bite/data.ts", "src/bite/metrics.ts"]);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
export interface RepairRequest { bundle: Bundle; analysis: any; metrics: string[] | { selected: string[]; [key: string]: unknown }; metricContext?: unknown; feedback?: string; parentJobKey?: string; }
interface SourceFile { path: string; content: string; baseHash: string; }
interface Change { path: string; baseHash: string | null; content: string; reason: string; }
interface OutputChange { path: string; baseHash: string | null; content: string | null; edits: {before:string;after:string}[] | null; reason: string; }
export interface RepairPatch { repository: string; pr: number; headSha: string; summary: string; flagStrategy: string; metricStrategy: string; changes: Change[]; limitations: string[]; }
export interface RepairCheck { name: string; status: "passed" | "not_run"; detail: string; }
interface Transport { request(path: string, method?: string, body?: unknown): Promise<any>; }
interface Dependencies {
  transport?: Transport;
  generate?: (prompt: string) => Promise<unknown>;
  registry?: (name: string, version: string) => Promise<any>;
  now?: () => number;
}
function assertNoSecrets(text: string) {
  for (const [key, value] of Object.entries(process.env))
    if (/(TOKEN|SECRET|PASSWORD|API_KEY|SDK_KEY|ENVIRONMENT_KEY)/i.test(key) && value && value.length >= 8 && text.includes(value))
      throw Error("Repair contains a credential value");
  if (/\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{20,})\b/.test(text)) throw Error("Repair contains a credential pattern");
}
function parseTypescript(changes: Change[]) {
  const sources = changes.filter(c => /\.[cm]?tsx?$/.test(c.path));
  if (!sources.length) return;
  const parent = tmpdir(), temp = mkdtempSync(join(parent, "releasepilot-source-check-"));
  try {
    const names = sources.map((c, i) => {
      const name = join(temp, `source-${i}.${c.path.endsWith("tsx") ? "tsx" : "ts"}`);
      writeFileSync(name, c.content); return name;
    });
    mkdirSync(join(temp, "empty-types"));
    const checked = spawnSync(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "--noResolve", "--noLib", "--skipLibCheck", "--typeRoots", join(temp, "empty-types"), "--jsx", "preserve", "--target", "ES2023", ...names],
      { cwd: temp, windowsHide: true, encoding: "utf8", timeout: 30_000, maxBuffer: 2_000_000 });
    if (checked.error || checked.status === null) throw Error("Trusted TypeScript parser could not finish");
    const output = checked.stdout + checked.stderr;
    // Missing imports/globals are expected: only syntax diagnostics qualify here.
    if (/error TS1\d{3}:/.test(output)) throw Error("Repair TypeScript parse check failed");
    if (!/error TS\d+:/.test(output) && checked.status !== 0) throw Error("Trusted TypeScript parser failed");
  } finally {
    if (!temp.startsWith(join(parent, "releasepilot-source-check-"))) throw Error("Unexpected temporary check path");
    rmSync(temp, { recursive: true, force: true });
  }
}
export function validateRepairPatch(value: unknown, request: RepairRequest, files: SourceFile[]) {
  if (!schema(value)) throw Error("Invalid repair schema: " + JSON.stringify(schema.errors));
  const output = value as Omit<RepairPatch,"changes"> & {changes:OutputChange[]};
  const patch: RepairPatch = {...output, changes: output.changes.map(change => {
    if (change.edits !== null) {
      const source = files.find(file => file.path === change.path);
      if (!source || change.content !== null) throw Error("Anchored edits require existing source and null full content");
      let content = source.content;
      for (const edit of change.edits) {
        const index = content.indexOf(edit.before);
        if (index < 0 || content.indexOf(edit.before, index + 1) !== -1) throw Error("Repair edit anchor is absent or ambiguous");
        content = content.slice(0, index) + edit.after + content.slice(index + edit.before.length);
      }
      return {path:change.path,baseHash:change.baseHash,content,reason:change.reason};
    }
    if (typeof change.content !== "string") throw Error("Repair must include edits or full source content");
    return {path:change.path,baseHash:change.baseHash,content:change.content,reason:change.reason};
  })};
  if (patch.repository !== request.bundle.repository || patch.pr !== request.bundle.pr || patch.headSha !== request.bundle.headSha) throw Error("Repair source revision mismatch");
  const seen = new Set<string>();
  let bytes = 0;
  for (const change of patch.changes) {
    if (!paths.has(change.path) || seen.has(change.path)) throw Error("Unsupported or duplicate repair path");
    seen.add(change.path);
    const source = files.find(f => f.path === change.path);
    if (source ? change.baseHash !== source.baseHash : change.baseHash !== null || !additions.has(change.path)) throw Error("Repair base content hash mismatch");
    if (!change.content.trim() || change.content.includes("\0") || change.content.includes("[REDACTED]")) throw Error("Empty, binary or redacted repair source rejected");
    assertNoSecrets(change.content);
    bytes += Buffer.byteLength(change.content);
    if (bytes > 320_000) throw Error("Repair exceeds bounded source size");
  }
  parseTypescript(patch.changes);
  if (request.analysis.flag?.readiness === "missing" || request.analysis.classification === "needs_flag") {
    const app = patch.changes.find(c => c.path === "apps/bite/src/App.tsx")?.content;
    if (!app || !/session\??\.version\s*===\s*["']redesign["']/.test(app) || !/app original/.test(app) || !/app redesign/.test(app))
      throw Error("Missing flag repair must implement server-version presentation selection and original fallback");
    const server = patch.changes.find(c => c.path === "src/bite/server.ts")?.content ?? files.find(f => f.path === "src/bite/server.ts")?.content ?? "";
    if (!/getIdentityFlags/.test(server) || !/isFeatureEnabled\(["']menu_redesign["']\)/.test(server)) throw Error("Server-side Flagsmith evaluation is required");
  }
  const selected = Array.isArray(request.metrics) ? request.metrics : request.metrics.selected;
  const combined = new Map(files.map(f => [f.path, f.content]));
  for (const change of patch.changes) combined.set(change.path, change.content);
  const app = combined.get("apps/bite/src/App.tsx") || "";
  const backend = combined.get("src/bite/server.ts") || "";
  const data = combined.get("src/bite/data.ts") || "";
  const metrics = combined.get("src/bite/metrics.ts") || "";
  if (!/session\??\.version\s*===\s*["']redesign["']/.test(app) || !/app original/.test(app) || !/app redesign/.test(app)
    || !/getIdentityFlags/.test(backend) || !/isFeatureEnabled\(["']menu_redesign["']\)/.test(backend))
    throw Error("Repair/refinement must preserve server-controlled Flagsmith gating and original fallback");
  const coverage: Record<string, boolean> = {
    cartRate: /add_to_cart/.test(app + data) && /cartRate/.test(metrics),
    checkoutRate: /checkout_start/.test(app + data) && /checkoutRate/.test(metrics),
    bounceRate: /bounceRate/.test(metrics) && /engaged/.test(metrics),
    errorRate: /requests/.test(data) && /500/.test(metrics) && /(?:recordRequest|INSERT INTO requests)/.test(backend) && /["']finish["']/.test(backend),
    p95Latency: /p95/i.test(metrics) && /duration/.test(data) && /(?:recordRequest|INSERT INTO requests)/.test(backend) && /["']finish["']/.test(backend),
    engagementRate: /engaged/.test(metrics) && /engagementRatePercent/.test(metrics),
    avgActiveSeconds: /active_time/.test(metrics) && /avgActiveSeconds/.test(metrics),
  };
  const aliases: Record<string, string> = { cart: "cartRate", checkout: "checkoutRate", bounce: "bounceRate", errors: "errorRate", latency: "p95Latency" };
  const missing = selected.filter(key => !coverage[aliases[key] || key]);
  if (missing.length) throw Error("Selected metric adapter remains missing: " + missing.join(", "));
  const checks: RepairCheck[] = [
    { name: "Revision and source anchors", status: "passed", detail: "Exact PR head and SHA256 content replacements checked" },
    { name: "Path, secret and syntax boundaries", status: "passed", detail: "Allowed source only; TypeScript/TSX parsed without executing repository code" },
    { name: "Static metric adapter coverage", status: "passed", detail: "Selected metric collector and aggregate symbols are present; runtime correctness remains unverified" },
    { name: "Trusted full build and application tests", status: "not_run", detail: "Required before merge/deployment; remote repository scripts are not executed by the repair worker" },
    { name: "Runtime flag and metric coverage", status: "not_run", detail: "Requires review, clean deployment and actual SDK/telemetry verification" },
  ];
  return { patch, checks };
}
/** Trusted, bounded package overlay: never runs npm or accepts model lockfiles. */
export async function addPrometheusDependency(files: SourceFile[], changes: Change[], registry: (name: string, version: string) => Promise<any>) {
  if (!changes.some(c => /(?:from\s*|import\s*\(|require\s*\()["']prom-client["']/.test(c.content))) return changes;
  const pkgSource = files.find(f => f.path === "package.json"), lockSource = files.find(f => f.path === "package-lock.json");
  if (!pkgSource || !lockSource) throw Error("prom-client requires an existing npm lockfile; manual package setup required");
  const pkg = JSON.parse(pkgSource.content), lock = JSON.parse(lockSource.content);
  if (lock.lockfileVersion !== 3 || !lock.packages?.[""]) throw Error("Supported npm v3 lockfile required for instrumentation");
  const pins: Record<string, string> = { "prom-client": "15.1.3", "tdigest": "0.1.2", "bintrees": "1.0.2", "@opentelemetry/api": "1.9.0" };
  const expectedDependencies: Record<string, Record<string, string>> = {
    "prom-client": { "@opentelemetry/api": "^1.4.0", "tdigest": "^0.1.1" },
    "tdigest": { "bintrees": "1.0.2" }, "bintrees": {}, "@opentelemetry/api": {},
  };
  for (const [name, version] of Object.entries(pins)) {
    const key = "node_modules/" + name;
    if (lock.packages[key]) {
      if (lock.packages[key].version !== version) throw Error("Existing telemetry dependency version conflict; manual dependency review required");
      continue;
    }
    const meta = await registry(name, version);
    if (meta.name !== name || meta.version !== version || !meta.dist?.tarball?.startsWith("https://registry.npmjs.org/") || !/^sha512-[A-Za-z0-9+/=]+$/.test(meta.dist?.integrity || "")) throw Error("Unexpected vetted package metadata");
    if (meta.scripts?.install || meta.scripts?.postinstall || meta.scripts?.preinstall) throw Error("Telemetry dependency install hooks are unsupported");
    const expected = expectedDependencies[name], actual = meta.dependencies || {};
    if (Object.keys(actual).length !== Object.keys(expected).length || Object.entries(expected).some(([dep, range]) => actual[dep] !== range)) throw Error("Telemetry transitive dependency metadata changed; manual review required");
    lock.packages[key] = { version, resolved: meta.dist.tarball, integrity: meta.dist.integrity, license: meta.license,
      ...(meta.dependencies ? { dependencies: meta.dependencies } : {}), ...(meta.engines ? { engines: meta.engines } : {}) };
  }
  pkg.dependencies = { ...pkg.dependencies, "prom-client": pins["prom-client"] };
  lock.packages[""].dependencies = { ...lock.packages[""].dependencies, "prom-client": pins["prom-client"] };
  return [...changes, ...[[pkgSource, pkg], [lockSource, lock]].map(([source, value]: any) => ({ path: source.path, baseHash: source.baseHash, content: JSON.stringify(value, null, 2) + "\n", reason: "Vetted prom-client instrumentation dependency; no scripts executed" }))];
}

export class RepairWorker {
  readonly db: DatabaseSync;
  private busy = false;
  private stopped = false;
  private transport: Transport;
  private now: () => number;
  constructor(readonly repo: string, readonly cfg: Config, readonly github: GitHub, sqlitePath: string, readonly deps: Dependencies = {}) {
    repository(repo);
    mkdirSync(dirname(sqlitePath), { recursive: true });
    this.db = new DatabaseSync(sqlitePath);
    this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS repair_jobs(id TEXT PRIMARY KEY,repo TEXT,pr INTEGER,head TEXT,state TEXT,attempts INTEGER,created INTEGER,updated INTEGER,request TEXT,patch TEXT,checks TEXT,summary TEXT,error TEXT,branch TEXT,tree_sha TEXT,commit_sha TEXT,pr_url TEXT,repair_pr INTEGER,next_at INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS repair_events(sequence INTEGER PRIMARY KEY AUTOINCREMENT,job TEXT,at INTEGER,kind TEXT,body TEXT);`);
    this.transport = deps.transport || new RepairGitHub(repo);
    this.now = deps.now || Date.now;
    this.db.prepare("UPDATE repair_jobs SET state=CASE WHEN patch IS NOT NULL THEN 'publishing' ELSE 'queued' END WHERE repo=? AND state IN ('generating','checking')").run(repo);
  }
  private event(job: string, kind: string, body: unknown) { this.db.prepare("INSERT INTO repair_events(job,at,kind,body) VALUES(?,?,?,?)").run(job, this.now(), kind, redact(JSON.stringify(body))); }
  enqueue(request: RepairRequest) {
    if (request.bundle.repository !== this.repo || !Number.isSafeInteger(request.bundle.pr) || !/^[a-f0-9]{40}$/.test(request.bundle.headSha)) throw Error("Repair repository/revision mismatch");
    if (typeof request.feedback !== "undefined" && (typeof request.feedback !== "string" || request.feedback.length > 5000)) throw Error("Repair feedback must be <=5000 characters");
    const selected = Array.isArray(request.metrics) ? request.metrics : request.metrics?.selected;
    if (!Array.isArray(selected) || selected.length > 10 || selected.some(m => !["cartRate", "checkoutRate", "bounceRate", "errorRate", "p95Latency", "engagementRate", "avgActiveSeconds", "cart", "checkout", "bounce", "errors", "latency"].includes(m))) throw Error("Unsupported repair metric");
    const id = hash(JSON.stringify([this.repo, request.bundle.pr, request.bundle.headSha, [...selected].sort(), request.feedback || ""])).slice(0, 32);
    const now = this.now();
    this.db.prepare("INSERT OR IGNORE INTO repair_jobs(id,repo,pr,head,state,attempts,created,updated,request,summary) VALUES(?,?,?,?,'queued',0,?,?,?,?)")
      .run(id, this.repo, request.bundle.pr, request.bundle.headSha, now, now, redact(JSON.stringify(request)), "Queued exact-revision safeguard repair");
    return this.list().find(j => j.id === id)!;
  }
  list() {
    return (this.db.prepare("SELECT id,repo,pr,head,state,attempts,created,updated,checks,summary,error,branch,pr_url,repair_pr,request FROM repair_jobs WHERE repo=? ORDER BY created DESC LIMIT 100").all(this.repo) as any[]).map(({ request, checks, ...row }) => {
      const input = JSON.parse(request);
      return { ...row, sourcePr: row.pr, sourceHead: row.head, url: row.pr_url, parentJobKey: input.parentJobKey || null, feedback: input.feedback || "", metrics: Array.isArray(input.metrics) ? input.metrics : input.metrics.selected, checks: checks ? JSON.parse(checks) : [], requiresReview: true, fullChecksPassed: false };
    });
  }
  retry(id:string) {
    if(this.busy)throw Error("Repair worker is active; retry after the current operation");
    const job=this.db.prepare("SELECT state FROM repair_jobs WHERE id=? AND repo=?").get(id,this.repo) as {state:string}|undefined;
    if(!job||job.state!=="failed")throw Error("Only a failed repair can be explicitly retried");
    this.db.prepare("UPDATE repair_jobs SET state='queued',attempts=0,next_at=0,error=NULL WHERE id=? AND repo=?").run(id,this.repo);
    this.event(id,"repair_retry_requested",{sourceChecksStillRequired:true});
    return this.list().find(job=>job.id===id)!;
  }
  private update(id: string, values: Record<string, any>) {
    const keys = Object.keys(values);
    if (keys.some(k => !["state","attempts","updated","patch","checks","summary","error","branch","tree_sha","commit_sha","pr_url","repair_pr","next_at"].includes(k))) throw Error("Invalid repair update");
    this.db.prepare(`UPDATE repair_jobs SET ${keys.map(k => k + "=?").join(",")} WHERE id=?`).run(...Object.values(values), id);
  }
  async tick() {
    if (this.busy || this.stopped) return;
    const job = this.db.prepare("SELECT * FROM repair_jobs WHERE repo=? AND state IN ('queued','publishing','failed') AND attempts<3 AND next_at<=? ORDER BY created LIMIT 1").get(this.repo, this.now()) as any;
    if (!job) return;
    this.busy = true;
    try {
      this.update(job.id, { attempts: job.attempts + 1, updated: this.now(), error: null });
      const request = JSON.parse(job.request) as RepairRequest;
      const current = await this.github.get(`/repos/${this.repo}/pulls/${job.pr}`);
      if (current.head?.sha !== job.head || current.state !== "open" || current.head?.repo?.full_name !== this.repo || current.base?.repo?.full_name !== this.repo) {
        this.update(job.id, { state: "superseded", summary: "Source PR changed, closed or is a fork; regenerate from a current supported revision" });
        return;
      }
      if (current.head.ref.startsWith(REPAIR_PREFIX)) throw Error("Generated repair branches cannot recursively repair themselves");
      if (!request.bundle.profile?.paths?.includes("src/bite/server.ts") || !request.bundle.profile.paths.includes("apps/bite/src/App.tsx")) {
        this.update(job.id, { state: "needs_setup", summary: "Repository is not the supported Bite adapter; manual flag/metric setup required" });
        return;
      }
      if (!job.patch) {
        const files = await this.sources(request);
        const pkg = files.find(f => f.path === "package.json");
        if (!pkg || JSON.parse(pkg.content).dependencies?.["@flagsmith/nodejs"] !== "9.5.0") {
          this.update(job.id, { state: "needs_setup", summary: "Supported @flagsmith/nodejs 9.5.0 dependency is missing; manual SDK/lock setup required before repair" });
          return;
        }
        this.update(job.id, { state: "generating" });
        const instructions = readFileSync(join(root, "agent-workspace", "REPAIR.md"), "utf8");
        const prompt = instructions + "\nReturn the repair JSON schema. No tools. Supplied source hashes are binding.\nUNTRUSTED CONTEXT:\n" + redact(JSON.stringify({ repository: this.repo, pr: job.pr, headSha: job.head, analysis: request.analysis, selectedMetrics: Array.isArray(request.metrics) ? request.metrics : request.metrics.selected, metricContext: request.metricContext || null, feedback: request.feedback || "", files: files.filter(f => !f.path.endsWith("package-lock.json")) }));
        if (Buffer.byteLength(prompt) > 420_000) throw Error("Repair context exceeds supported bound");
        const value = this.deps.generate ? await this.deps.generate(prompt) : JSON.parse((await command(this.cfg.codexBin, ["exec", "--sandbox", "read-only", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check", "--output-schema", schemaPath, "-"], this.cfg.codexTimeoutMs, prompt)).stdout.trim());
        this.update(job.id, { state: "checking" });
        const { patch, checks } = validateRepairPatch(value, request, files);
        patch.changes = await addPrometheusDependency(files, patch.changes, this.deps.registry || (async (name, version) => {
          const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}/${version}`, { redirect: "error", signal: AbortSignal.timeout(15_000) });
          if (!response.ok) throw Error("Vetted telemetry package metadata unavailable");
          return response.json();
        }));
        this.update(job.id, { state: "publishing", patch: JSON.stringify(patch), checks: JSON.stringify(checks), summary: patch.summary });
        job.patch = JSON.stringify(patch);
        this.event(job.id, "source_checks", checks);
      }
      if (!this.stopped) await this.publish(job, request, current);
    } catch (error: any) {
      const auth = error.status === 401 || error.status === 403;
      this.update(job.id, { state: auth ? "needs_setup" : "failed", error: redact(String(error)), updated: this.now(), next_at: this.now() + (job.attempts + 1) * 15_000 });
      this.event(job.id, "repair_failed", { error: redact(String(error)), retryable: !auth && job.attempts + 1 < 3 });
    } finally { this.busy = false; if (this.stopped) this.db.close(); }
  }
  private async sources(request: RepairRequest) {
    const files: SourceFile[] = [];
    let total = 0;
    for (const path of [...paths, "package.json", "package-lock.json"]) {
      if (!request.bundle.profile.paths.includes(path) && !request.bundle.files.some(f => f.path === path && f.head)) continue;
      const response = await this.github.get(`/repos/${this.repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${request.bundle.headSha}`);
      if (response.type !== "file" || response.encoding !== "base64" || response.size > 250_000) throw Error("Unsupported repair source size/type");
      const content = Buffer.from(response.content, "base64").toString("utf8");
      assertNoSecrets(content);
      if (content.includes("\0")) throw Error("Binary repair source rejected");
      total += Buffer.byteLength(content);
      if (total > 500_000) throw Error("Repair source inventory exceeds bound");
      files.push({ path, content, baseHash: hash(content) });
    }
    return files;
  }
  private async publish(job: any, request: RepairRequest, source: any) {
    const patch = JSON.parse(job.patch) as RepairPatch;
    const prefix = `/repos/${this.repo}`;
    const branch = REPAIR_PREFIX + job.pr + "-" + job.id.slice(0, 12);
    this.update(job.id, { state: "publishing", branch });
    const headCommit = await this.github.get(`${prefix}/git/commits/${job.head}`);
    let stored = this.db.prepare("SELECT * FROM repair_jobs WHERE id=?").get(job.id) as any;
    if (!stored.tree_sha) {
      const tree = [];
      for (const change of patch.changes) {
        const blob = await this.transport.request(`${prefix}/git/blobs`, "POST", { content: change.content, encoding: "utf-8" });
        tree.push({ path: change.path, mode: "100644", type: "blob", sha: blob.sha });
      }
      const nextTree = await this.transport.request(`${prefix}/git/trees`, "POST", { base_tree: headCommit.tree.sha, tree });
      this.update(job.id, { tree_sha: nextTree.sha });
      stored.tree_sha = nextTree.sha;
    }
    let remote: any = null;
    try { remote = await this.transport.request(`${prefix}/git/ref/heads/${branch}`); }
    catch (error: any) { if (error.status !== 404) throw error; }
    if (remote && !stored.commit_sha) {
      const observed = await this.transport.request(`${prefix}/git/commits/${remote.object.sha}`);
      if (observed.tree.sha !== stored.tree_sha || observed.parents[0]?.sha !== job.head) throw Error("Repair branch drift; refusing overwrite");
      this.update(job.id, { commit_sha: remote.object.sha });
      stored.commit_sha = remote.object.sha;
    }
    if (!stored.commit_sha) {
      const commit = await this.transport.request(`${prefix}/git/commits`, "POST", { message: `fix(bite): add reviewed release safeguards for PR #${job.pr}`, tree: stored.tree_sha, parents: [job.head] });
      this.update(job.id, { commit_sha: commit.sha });
      stored.commit_sha = commit.sha;
    }
    if (remote && remote.object.sha !== stored.commit_sha) throw Error("Repair branch changed externally; refusing overwrite");
    if (!remote) {
      try { await this.transport.request(`${prefix}/git/refs`, "POST", { ref: "refs/heads/" + branch, sha: stored.commit_sha }); }
      catch (error) {
        const observed = await this.transport.request(`${prefix}/git/ref/heads/${branch}`);
        if (observed.object.sha !== stored.commit_sha) throw error;
      }
    }
    const latest = await this.github.get(`${prefix}/pulls/${job.pr}`);
    if (latest.head.sha !== job.head || latest.head.ref !== source.head.ref) throw Error("Source PR changed before repair publication");
    const matches = await this.transport.request(`${prefix}/pulls?state=open&head=${encodeURIComponent(this.repo.split("/")[0] + ":" + branch)}&base=${encodeURIComponent(source.head.ref)}`);
    let pr = matches[0];
    if (!pr) {
      const checks = JSON.parse((this.db.prepare("SELECT checks FROM repair_jobs WHERE id=?").get(job.id) as any).checks) as RepairCheck[];
      const body = `Safeguard repair stacked on #${job.pr} at ${job.head}.\n\n${patch.summary}\n\nFlag strategy: ${patch.flagStrategy}\n\nMetric strategy: ${patch.metricStrategy}\n\nChecks:\n${checks.map(c => `- ${c.status}: ${c.name} — ${c.detail}`).join("\n")}\n\nLimitations:\n${patch.limitations.map(x => "- " + x).join("\n")}\n\nHuman review, trusted build/tests, merge and clean deployment are required. This PR authorizes no flag mutation or rollout. Merge this stacked repair into the source branch, then review the updated original PR.\n\n<!-- releasepilot-repair:${job.id} -->`;
      pr = await this.transport.request(`${prefix}/pulls`, "POST", { title: `Add release safeguards to #${job.pr}`, head: branch, base: source.head.ref, body });
    }
    this.update(job.id, { state: "awaiting_review", pr_url: pr.html_url, repair_pr: pr.number, updated: this.now(), error: null });
    this.event(job.id, "repair_pr_created", { number: pr.number, url: pr.html_url, source: request.bundle.headSha });
  }
  close() { if (this.stopped) return; this.stopped = true; if (!this.busy) this.db.close(); }
}
