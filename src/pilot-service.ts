import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  Controller,
  ControllerStore,
  approvalScope,
  type Adapter,
  type Plan,
  type Release,
  type Window,
} from "./controller.js";
import { root, redact, type Config } from "./config.js";
import { GitHub } from "./github.js";
import { Store } from "./store.js";
import { analyze } from "./analysis.js";
import { proposeFromAnalysis } from "./proposal.js";
import { foundationGate, recordBundleProof, withFoundation } from "./gate.js";
import {
  FlagsmithManagement,
  cleanRules,
  withPercentage,
} from "./flagsmith.js";

function localUrl(value: string, fallback: string) {
  const u = new URL(value || fallback);
  if (
    u.protocol !== "http:" ||
    u.hostname !== "127.0.0.1" ||
    u.username ||
    u.password ||
    u.search ||
    u.hash
  )
    throw Error("Pilot application URL must be plain loopback HTTP");
  return u;
}
export async function startPilot(
  repo: string,
  cfg: Config,
  github: GitHub,
  analysisStore: Store,
  runtime = join(root, ".runtime"),
) {
  const port = Number(process.env.PILOT_PORT || 3300);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error("Invalid PILOT_PORT");
  const origin = `http://127.0.0.1:${port}`;
  const secret = process.env.PILOT_CONTROL_SECRET || "";
  if (secret.length < 32)
    throw Error(
      "Set a local PILOT_CONTROL_SECRET of at least 32 characters in .env for both Bite and Pilot; never paste it into chat",
    );
  const bite = localUrl(cfg.deploymentUrl, "http://127.0.0.1:3100");
  const store = new ControllerStore(join(runtime, "controller.sqlite"));
  const environment =
    String(cfg.flagsmith.projectId) + ":" + cfg.flagsmith.environmentKey;
  // The lock key is hashed by the adapter scope; never persist a raw environment key.
  const { createHash } = await import("node:crypto");
  const environmentId = createHash("sha256")
    .update(cfg.flagsmith.url + "|" + environment)
    .digest("hex");
  try {
    store.lock(environmentId);
  } catch (e) {
    store.close();
    throw e;
  }
  store.recover(environmentId);
  let stopped = false,
    syncing = false,
    lastSync: number | null = null,
    error: string | null = null,
    nextSync = 0,
    commanding = false;
  const token = randomBytes(32).toString("hex");
  const menuCfg = {
    ...cfg,
    flagsmith: {
      ...cfg.flagsmith,
      segmentId: cfg.flagsmith.rolloutSegmentId,
      flag: "menu_redesign",
    },
  };
  if (!/^\d+$/.test(menuCfg.flagsmith.segmentId)) {
    store.close();
    throw Error("FLAGSMITH_ROLLOUT_SEGMENT_ID required");
  }
  const api = new FlagsmithManagement(menuCfg);
  let readiness = await foundationGate(analysisStore, cfg, github);
  let checkingGate = false;
  const releaseGates = new Map<
    string,
    Awaited<ReturnType<typeof foundationGate>>
  >();
  async function refreshReadiness() {
    if (checkingGate || stopped) return;
    checkingGate = true;
    try {
      readiness = await foundationGate(analysisStore, cfg, github);
      for (const r of store
        .all()
        .filter(
          (r) => r.plan.repo === repo && r.plan.environment === environmentId,
        ))
        releaseGates.set(
          r.id,
          await foundationGate(analysisStore, cfg, github, {
            pr: r.plan.pr,
            head: r.plan.head,
          }),
        );
    } finally {
      checkingGate = false;
    }
  }
  let managementEnvironmentId: string | null = null;
  async function app(path: string, method = "GET", value?: unknown) {
    const response = await fetch(new URL(path, bite), {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        "Content-Type": "application/json",
        "X-Pilot-Control": secret,
      },
      ...(value !== undefined ? { body: JSON.stringify(value) } : {}),
    });
    if (!response.ok)
      throw Error(`Bite ${path.split("?")[0]} HTTP ${response.status}`);
    return response.json() as Promise<any>;
  }
  function window(value: any): Window {
    return {
      from: value.query.from,
      to: value.query.to,
      build: value.query.build,
      releaseId: value.query.releaseId,
      stageId: value.query.stageId,
      frozen: value.frozen,
      fresh: !value.freshness.stale,
      eligible: value.quality.rolloutEligible,
      control: {
        completed: value.cohorts.original.completed,
        cartRate: value.cohorts.original.cartRatePercent,
      },
      treatment: {
        completed: value.cohorts.redesign.completed,
        cartRate: value.cohorts.redesign.cartRatePercent,
        requests: value.cohorts.redesign.requests,
        errors: value.cohorts.redesign.errors,
      },
    };
  }
  const adapter: Adapter = {
    read: async () => {
      const current = await api.read();
      const flags = await app("/api/flags");
      if (managementEnvironmentId === null)
        managementEnvironmentId = String(
          (
            await api.request(
              `environments/${encodeURIComponent(cfg.flagsmith.environmentKey)}/`,
            )
          ).id,
        );
      if (
        !flags.featureId ||
        flags.defaultEnabled !== false ||
        String(current.feature) !== String(flags.featureId) ||
        String(flags.projectId) !== cfg.flagsmith.projectId ||
        String(flags.environmentId) !== managementEnvironmentId
      )
        throw Error(
          "Management segment, disabled menu flag and SDK environment must match before mutation",
        );
      return cleanRules(current.rules);
    },
    desired: (original, p) => withPercentage(original as any, p),
    write: async (value) => {
      const release = store
        .all()
        .find(
          (r) =>
            r.plan.repo === repo &&
            r.plan.environment === environmentId &&
            ["Applying", "Rolling back"].includes(r.state),
        );
      if (!release) throw Error("Owned active release action required");
      if (release.state === "Rolling back") {
        // Existing authorized restoration remains available even when proof ages out.
        await api.apply(value as any);
      } else
        await withFoundation(
          analysisStore,
          cfg,
          github,
          { pr: release.plan.pr, head: release.plan.head },
          () => api.apply(value as any),
        );
    },
    propagated: async (p) => {
      const expected =
        p === null
          ? Number(
              (
                store.all().find((r) => r.state === "Rolling back")
                  ?.original as any
              )?.[0]?.conditions?.[0]?.value,
            )
          : p;
      for (let i = 0; i < 3; i++) {
        const f = await app("/api/flags");
        if (
          f.source === "flagsmith" &&
          !f.sdkRefreshFailed &&
          f.lastSdkUpdate &&
          Date.now() - f.lastSdkUpdate <= 45_000 &&
          f.percentage === expected
        )
          return true;
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
      return false;
    },
    context: async (value) => {
      await app("/api/internal/release-context", "POST", value);
      if (value === null) {
        const session = await app("/api/session");
        if (
          session.version !== "original" ||
          session.source !== "flagsmith" ||
          session.preview
        )
          throw Error("Application original-session recovery unverified");
      }
    },
    deployment: async (plan) => {
      const pr = await github.get(`/repos/${repo}/pulls/${plan.pr}`);
      const health = await app("/api/health");
      return {
        merged: pr.merged === true,
        head: pr.head.sha,
        mergeSha: pr.merge_commit_sha,
        commit: health.commit,
        dirty: health.dirty,
        mode: health.mode,
        ready: health.rolloutReady === true,
      };
    },
    baseline: async (build, now) => {
      const m = await app(
        `/api/metrics?from=${now - 120_000}&to=${now - 1000}&build=${build}`,
      );
      const w = window(m);
      w.eligible = m.quality.flagsmithOnly && !m.quality.previewIncluded;
      return w;
    },
    window: async (r, from, to) =>
      window(
        await app(
          "/api/metrics?" +
            new URLSearchParams({
              from: String(from),
              to: String(to),
              build: r.build!,
              releaseId: r.id,
              stageId: `${r.id}:${r.stage}`,
            }),
        ),
      ),
  };
  const controller = new Controller(store, adapter);
  async function sync() {
    if (syncing || stopped) return;
    syncing = true;
    try {
      const cursor = store.db
        .prepare("SELECT body FROM cursors WHERE key=?")
        .get(repo) as any;
      const etags = cursor ? JSON.parse(cursor.body) : {};
      for (const page of await github.pollPRs(etags)) {
        if (page.etag) etags[String(page.page)] = page.etag;
        for (const pr of page.items || []) {
          if (!pr.head?.sha || !Number.isSafeInteger(pr.number)) continue;
          const key = `${repo}:${pr.number}:${pr.head.sha}`;
          store.db
            .prepare(
              "INSERT OR IGNORE INTO ingestion(key,body,state) VALUES(?,?,'pending')",
            )
            .run(key, JSON.stringify({ pr: pr.number, head: pr.head.sha }));
        }
      }
      store.db
        .prepare("INSERT OR REPLACE INTO cursors VALUES(?,?)")
        .run(repo, JSON.stringify(etags));
      lastSync = Date.now();
      error = null;
    } catch (e: any) {
      error = redact(String(e));
      nextSync = Math.max(Date.now() + 15_000, e.retryAt || 0);
    } finally {
      syncing = false;
    }
  }
  let analyzing = false;
  async function analyzeNext() {
    if (analyzing || stopped) return;
    const job = store.db
      .prepare(
        "SELECT * FROM ingestion WHERE instr(key,?)=1 AND state IN ('pending','failed') AND attempts<3 ORDER BY rowid LIMIT 1",
      )
      .get(repo + ":") as any;
    if (!job) return;
    analyzing = true;
    try {
      store.db
        .prepare(
          "UPDATE ingestion SET state='analyzing',attempts=attempts+1 WHERE key=?",
        )
        .run(job.key);
      const detail = JSON.parse(job.body);
      const bundle = await github.bundle(detail.pr);
      if (bundle.headSha !== detail.head)
        throw Error("PR revision changed before analysis");
      recordBundleProof(analysisStore, bundle);
      const result = await analyze(bundle, cfg, analysisStore);
      store.db
        .prepare("UPDATE ingestion SET state='completed',body=? WHERE key=?")
        .run(
          JSON.stringify({ pr: detail.pr, head: detail.head, result }),
          job.key,
        );
      store.audit("", "analysis_completed", {
        pr: detail.pr,
        head: detail.head,
        classification: result.classification,
      });
      // Local proposal creation has no permission/write authority. Its failures
      // are audited separately and must not turn validated analysis into failure.
      proposeFromAnalysis(store, repo, environmentId, result);
    } catch (e) {
      store.db
        .prepare("UPDATE ingestion SET state='failed' WHERE key=?")
        .run(job.key);
      store.audit("", "analysis_failed", {
        key: job.key,
        error: redact(String(e)),
      });
    } finally {
      analyzing = false;
    }
  }
  store.db
    .prepare("UPDATE ingestion SET state='failed' WHERE state='analyzing'")
    .run();
  const clients = new Set<import("node:http").ServerResponse>();
  function snapshot() {
    return {
      repo,
      foundation: readiness,
      mode: readiness.passed
        ? "Release gates available"
        : "Observer only — release permissions/exposure blocked",
      watcher: { lastSync, error, syncing, analyzing, nextSync },
      environment: environmentId,
      releases: store
        .all()
        .filter((r) => r.plan.repo === repo)
        .map((r) => {
          const latest = store.db
            .prepare(
              "SELECT body FROM audit WHERE release_id=? AND kind='evaluation' ORDER BY sequence DESC LIMIT 1",
            )
            .get(r.id) as { body: string } | undefined;
          return {
            ...r,
            approvalScope: approvalScope(r),
            foundation: releaseGates.get(r.id) || null,
            latestWindow: latest ? JSON.parse(latest.body) : null,
          };
        }),
      jobs: store.db
        .prepare(
          "SELECT key,state,attempts,body FROM ingestion WHERE instr(key,?)=1 ORDER BY rowid DESC LIMIT 30",
        )
        .all(repo + ":"),
      incidents: store.db
        .prepare("SELECT * FROM incidents ORDER BY rowid DESC LIMIT 100")
        .all(),
      audit: store.db
        .prepare("SELECT * FROM audit ORDER BY sequence DESC LIMIT 100")
        .all(),
    };
  }
  const server = createServer(async (req, res) => {
    let ownsCommand = false;
    const reply = (code: number, value: unknown) => {
      res.writeHead(code, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(JSON.stringify(value));
    };
    if (
      req.headers.host !== `127.0.0.1:${port}` ||
      (req.headers.origin && req.headers.origin !== origin) ||
      req.headers["sec-fetch-site"] === "cross-site"
    ) {
      reply(403, { error: "Same-origin loopback access required" });
      return;
    }
    try {
      const path = new URL(req.url || "/", origin).pathname;
      if (req.method === "GET" && path === "/") {
        res.writeHead(200, {
          "Content-Type": "text/html",
          "Cache-Control": "no-store",
          "Content-Security-Policy":
            "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
          "Set-Cookie": `pilot_session=${token}; HttpOnly; SameSite=Strict; Path=/`,
        });
        res.end(dashboard);
        return;
      }
      const cookie = req.headers.cookie
        ?.split(";")
        .some((s) => s.trim() === `pilot_session=${token}`);
      if (!cookie) {
        reply(401, { error: "Open operator page first" });
        return;
      }
      if (req.method === "GET" && path === "/api/state") {
        reply(200, { ...snapshot(), csrf: token });
        return;
      }
      if (req.method === "GET" && path === "/api/stream") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
        });
        res.write("data: refresh\n\n");
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
      }
      if (
        req.method !== "POST" ||
        req.headers["content-type"] !== "application/json" ||
        req.headers["x-pilot-csrf"] !== token
      ) {
        reply(403, { error: "Authenticated JSON command required" });
        return;
      }
      if (commanding || controller.busy) {
        reply(409, { error: "Controller action in progress; retry command" });
        return;
      }
      commanding = true;
      ownsCommand = true;
      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
        if (Buffer.byteLength(raw) > 16_384) throw Error("Body too large");
      }
      const body = JSON.parse(raw || "{}");
      if (path === "/api/sync") {
        await sync();
        reply(200, { synced: true });
        return;
      }
      if (path === "/api/create") {
        const job = store.db
          .prepare(
            "SELECT body FROM ingestion WHERE key=? AND state='completed'",
          )
          .get(`${repo}:${body.pr}:${body.head}`) as any;
        if (!job) throw Error("Validated analysis for this revision required");
        const analysis = JSON.parse(job.body).result;
        if (body.flag !== analysis.flag.key || body.flag !== "menu_redesign")
          throw Error("Plan flag must match validated supported analysis");
        const plan: Plan = {
          repo,
          pr: body.pr,
          head: body.head,
          environment: environmentId,
          flag: body.flag,
          percentages: body.percentages,
        };
        reply(200, store.create(plan, analysis.classification));
        return;
      }
      const r = store.get(body.id);
      if (r.plan.repo !== repo || r.plan.environment !== environmentId)
        throw Error("Release outside service scope");
      if (path === "/api/approve") {
        await withFoundation(
          analysisStore,
          cfg,
          github,
          { pr: r.plan.pr, head: r.plan.head },
          () => store.approve(r.id, body.scope, body.progress, body.rollback),
        );
      } else if (path === "/api/plan") {
        store.revise(r.id, { ...r.plan, percentages: body.percentages });
      } else if (path === "/api/hold") {
        controller.hold(r, "Operator hold");
      } else if (path === "/api/reconcile") {
        await controller.reconcile(r.id);
      } else if (path === "/api/rollback") {
        await controller.rollback(r, "Operator requested rollback");
      } else {
        reply(404, { error: "Unknown command" });
        return;
      }
      reply(200, { ok: true });
    } catch (e) {
      reply(400, { error: redact(String(e)) });
    } finally {
      if (ownsCommand) commanding = false;
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  let cycling = false,
    nextController = 0;
  const interval = setInterval(() => {
    if (cycling || stopped || commanding) return;
    cycling = true;
    void (async () => {
      try {
        if (Date.now() >= nextSync) {
          nextSync = Date.now() + 15_000;
          void sync();
        }
        if (!commanding && Date.now() >= nextController) {
          nextController = Date.now() + 15_000;
          void refreshReadiness();
          for (const r of store.all().filter((r) => r.plan.repo === repo)) {
            if (r.state === "Waiting for deployment") {
              try {
                await withFoundation(
                  analysisStore,
                  cfg,
                  github,
                  { pr: r.plan.pr, head: r.plan.head },
                  () => {},
                );
              } catch (e) {
                controller.hold(r, redact(String(e)));
                continue;
              }
            }
            await controller.tick(r.id);
          }
        }
        void analyzeNext();
        for (const client of clients) client.write("data: refresh\n\n");
      } catch (e) {
        error = redact(String(e));
      } finally {
        cycling = false;
      }
    })();
  }, 1000);
  console.log(
    `ReleasePilot operator: ${origin}/ — no release is approved automatically.`,
  );
  await new Promise<void>((resolve) => {
    const stop = () => {
      stopped = true;
      clearInterval(interval);
      for (const c of clients) c.end();
      server.close(() => resolve());
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  while (cycling || analyzing || syncing || checkingGate)
    await new Promise((resolve) => setTimeout(resolve, 100));
  store.close();
}

const dashboard = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>ReleasePilot operator</title><style>body{font:16px system-ui;max-width:1100px;margin:40px auto;padding:20px;background:#111b27;color:#ecf1f7}button,input,textarea{font:inherit;padding:8px;margin:6px;background:#213247;color:inherit;border:1px solid #638097;border-radius:5px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#172637;padding:16px}article{border:1px solid #638097;padding:20px;margin:20px 0}label{display:block}small{color:#b9cadd}</style><h1>ReleasePilot operator</h1><p>Local demo policies. Human permissions bind the displayed PR revision and immutable plan. Simulated traffic is labelled in evidence; it does not prove real-user preference.</p><button id="sync">Sync GitHub</button><p id="notice"></p><h2>Foundation readiness</h2><pre id="foundation"></pre><h2>Connection and watcher</h2><pre id="watcher"></pre><h2>Validated analysis jobs</h2><pre id="jobs"></pre><form id="create"><h3>Create a release from validated progressive analysis</h3><input name="pr" type="number" placeholder="PR number" required><input name="head" placeholder="40-character head SHA" required><input name="flag" value="menu_redesign" required><input name="percentages" value="5,25,50,100" required><button>Create proposal</button></form><main id="releases"></main><h2>Incidents and audit</h2><pre id="audit"></pre><script>
let csrf='',lastReleases='';const $=id=>document.getElementById(id);async function post(path,body){try{const r=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Pilot-CSRF':csrf},body:JSON.stringify(body)});const v=await r.json();$('notice').textContent=r.ok?'Command recorded':v.error;await refresh()}catch(e){$('notice').textContent=String(e)}}
function pre(value){const p=document.createElement('pre');p.textContent=JSON.stringify(value,null,2);return p}
async function refresh(){const r=await fetch('/api/state');if(!r.ok){$('notice').textContent='Session expired. Reload this page.';return}const s=await r.json();csrf=s.csrf;$('foundation').textContent=JSON.stringify({mode:s.mode,...s.foundation},null,2);$('watcher').textContent=JSON.stringify(s.watcher,null,2);$('jobs').textContent=JSON.stringify(s.jobs,null,2);$('audit').textContent=JSON.stringify({incidents:s.incidents,audit:s.audit},null,2);const signature=JSON.stringify(s.releases);if(signature===lastReleases)return;lastReleases=signature;$('releases').replaceChildren();for(const x of s.releases){const a=document.createElement('article');const h=document.createElement('h2');h.textContent=x.state+' — PR #'+x.plan.pr;a.append(h,pre(x));if(x.latestWindow){const w=x.latestWindow.window;for(const [label,c]of [['Control',x.plan.percentages[x.stage]===100&&x.baseline?x.baseline.control:w.control],['Treatment',w.treatment]]){const l=document.createElement('label');l.textContent=label+': '+c.completed+'/50 complete sessions; cart '+(c.cartRate===null?'missing':c.cartRate.toFixed(1)+'%');const samples=document.createElement('progress');samples.max=50;samples.value=c.completed;const rate=document.createElement('progress');rate.max=100;rate.value=c.cartRate||0;l.append(samples,rate);a.append(l)}}const stages=document.createElement('input');stages.value=x.plan.percentages.join(',');a.append(stages);const edit=document.createElement('button');edit.textContent='Save new plan revision';edit.onclick=()=>post('plan',{id:x.id,percentages:stages.value.split(',').map(Number)});a.append(edit);const p=document.createElement('input'),b=document.createElement('input');p.type=b.type='checkbox';for(const [c,text]of [[p,'Allow progression for this scope'],[b,'Allow restoration on breach for this scope']]){const l=document.createElement('label');l.append(c,document.createTextNode(text));a.append(l)}for(const [label,path]of [['Record explicit permissions','approve'],['Hold','hold'],['Review restart reconciliation','reconcile'],['Restore captured configuration','rollback']]){const button=document.createElement('button');button.textContent=label;if(path==='approve')button.disabled=!x.foundation?.passed;button.onclick=()=>post(path,{id:x.id,scope:x.approvalScope,progress:p.checked,rollback:b.checked});a.append(button)}$('releases').append(a)}}
$('sync').onclick=()=>post('sync',{});$('create').onsubmit=e=>{e.preventDefault();const f=new FormData(e.target);post('create',{pr:Number(f.get('pr')),head:f.get('head'),flag:f.get('flag'),percentages:String(f.get('percentages')).split(',').map(Number)})};refresh();const stream=new EventSource('/api/stream');stream.onmessage=refresh;stream.onopen=refresh;stream.onerror=()=>{$('notice').textContent='Connection interrupted; reconnecting and reloading persisted state.'};</script></html>`;
