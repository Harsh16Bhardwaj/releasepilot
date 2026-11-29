import { test } from "node:test";
import assert from "node:assert/strict";
import { dashboard } from "../src/operator-dashboard.js";

const prHead = "a".repeat(40);
function fixture(hasJob = true) {
  const release = {
    id: "release-1",
    plan: { repo: "owner/bite", pr: 4, head: prHead, flag: "menu_redesign", percentages: [5, 25, 50, 100] },
    version: 1, stage: -1, state: "Awaiting approval", reason: "Review the plan", approvalScope: "scope-v1",
    foundation: { passed: true, checks: { realPR: true, freshCodexAnalysis: true } }, latestWindow: null,
  };
  return {
    repo: "owner/bite", csrf: "unit-test-csrf", mode: "Observer only",
    foundation: { passed: false, checks: { realPR: true, freshCodexAnalysis: true, flagsmithMutationReadbackCohortsAndRestore: false } },
    watcher: { intervalSeconds: 10, durationSeconds: 3600, lastSync: Date.now(), expiresAt: Date.now() + 3600000, error: null, intakeActive: true },
    health: { bite: { commit: prHead, dirty: false }, flags: { source: "flagsmith", percentage: 0, lastSdkUpdate: Date.now(), sdkRefreshFailed: false } },
    jobCards: hasJob ? [{ key: "job-4", pr: 4, head: prHead, title: "Improve the menu", url: "https://github.com/owner/bite/pull/4", state: "completed", attempts: 1,
      result: { classification: "progressive_rollout", risk: "low", summary: "Improve ordering clarity", flag: { key: "menu_redesign", fallback: "Original remains available" }, evidence: [{ path: "App.tsx", line: 3, quote: "const redesign = flag", claim: "Flag controls the presentation" }], unknowns: [], prerequisites: [] } }] : [],
    releases: hasJob ? [release] : [], incidents: [], audit: [], notes: [], refineRequests: [], repairs: [],
  };
}
async function until(fn: () => boolean) {
  const deadline = Date.now() + 2500;
  while (!fn()) {
    if (Date.now() > deadline) throw Error("Dashboard did not reach the expected state");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
async function open(initial = fixture()) {
  const { JSDOM } = await import("jsdom");
  let state: any = initial;
  const calls: { path: string; body: any; headers: any }[] = [];
  const dom = new JSDOM(dashboard, {
    url: "http://127.0.0.1:3300/", runScripts: "dangerously", pretendToBeVisual: true,
    beforeParse(window: any) {
      window.setInterval = () => 0;
      window.EventSource = undefined;
      window.fetch = async (path: string, options: any = {}) => {
        if (options.method === "POST") calls.push({ path, body: JSON.parse(options.body), headers: options.headers });
        return { ok: true, status: 200, json: async () => path === "/api/state" ? JSON.parse(JSON.stringify(state)) : { ok: true } };
      };
    },
  });
  await until(() => dom.window.document.getElementById("repository")?.textContent === "owner/bite");
  const document = dom.window.document;
  const button = (text: string) => Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === text)!;
  return { dom, document, calls, button, update(next: any) { state = next; }, async refresh() { await (dom.window as any).__releasePilot.refresh(); }, async close() { await until(() => (dom.window as any).__releasePilot.isIdle()); dom.window.close(); } };
}

test("operator console renders honest empty state and usable local service navigation", async () => {
  const ui = await open(fixture(false));
  try {
    assert.match(ui.document.getElementById('view-queue')!.textContent!, /No pull requests/);
    assert.equal(ui.document.querySelectorAll(".job").length, 0);
    assert.equal(ui.document.querySelectorAll("#approval-form").length, 0);
    assert.equal(ui.document.getElementById("stat-exposure")?.textContent, "0%");
    ui.document.querySelector<HTMLButtonElement>('[data-view="settings"]')!.click();
    assert.equal(ui.document.getElementById("view-settings")?.hidden, false);
    assert.equal(ui.document.getElementById("view-queue")?.hidden, true);
    assert.equal(ui.document.querySelector<HTMLAnchorElement>('a[href="http://127.0.0.1:3100/lab"]')?.target, "_blank");
  } finally { await ui.close(); }
});

test("PR titles and source evidence remain inert text, never executable markup or links", async () => {
  const state: any = fixture();
  state.jobCards[0].title = '<img src=x onerror="window.bad=true">';
  state.jobCards[0].url = "javascript:window.bad=true";
  state.jobCards[0].result.evidence[0].quote = '<script>window.bad=true</script>';
  const ui = await open(state);
  try {
    assert.equal(ui.document.querySelector("img[src=x]"), null);
    assert.match(ui.document.querySelector(".job-title")!.textContent!, /<img/);
    assert.equal(ui.document.querySelector('a[href^="javascript:"]'), null);
    ui.button("Evidence").click();
    assert.match(ui.document.querySelector(".evidence-card code")!.textContent!, /<script>/);
    assert.equal((ui.dom.window as any).bad, undefined);
  } finally { await ui.close(); }
});

test("policy drafts survive refresh and save complete numeric guardrails using scoped CSRF", async () => {
  const state: any = fixture();
  const ui = await open(state);
  try {
    ui.button("Policy").click();
    const duration = ui.document.querySelector<HTMLInputElement>('[name="observeSeconds"]')!;
    duration.value = "60";
    duration.dispatchEvent(new ui.dom.window.Event("input", { bubbles: true }));
    state.health.flags.lastSdkUpdate = Date.now() + 1;
    ui.update(state); await ui.refresh();
    assert.equal(ui.document.querySelector<HTMLInputElement>('[name="observeSeconds"]')!.value, "60");
    ui.button("Add metric").click();
    const latency = Array.from(ui.document.querySelectorAll<HTMLSelectElement>('.metric-row select')).at(-1)!;
    latency.value = "p95Latency";
    latency.dispatchEvent(new ui.dom.window.Event("change", { bubbles: true }));
    ui.document.getElementById("policy-form")!.dispatchEvent(new ui.dom.window.Event("submit", { bubbles: true, cancelable: true }));
    await until(() => ui.calls.some((c) => c.path === "/api/plan"));
    const call = ui.calls.find((c) => c.path === "/api/plan")!;
    assert.equal(call.body.id, "release-1");
    assert.deepEqual(call.body.percentages, [5, 25, 50, 100]);
    assert.equal(call.body.policy.observeSeconds, 60);
    assert.equal(call.body.policy.metrics.p95Latency, true);
    assert.equal(call.body.policy.metricThresholds.p95Latency, 100);
    assert.equal(call.body.policy.minTreatmentRequests, 50);
    assert.equal(call.body.policy.maxErrorPercent, 5);
    assert.equal(call.headers["X-Pilot-CSRF"], "unit-test-csrf");
  } finally { await ui.close(); }
});

test("release permissions are never preselected and bind the displayed revision scope", async () => {
  const ui = await open();
  try {
    const progress = ui.document.querySelector<HTMLInputElement>('#approval-form [name="progress"]')!;
    const rollback = ui.document.querySelector<HTMLInputElement>('#approval-form [name="rollback"]')!;
    assert.equal(progress.checked, false); assert.equal(rollback.checked, false);
    progress.checked = true;
    ui.document.getElementById("approval-form")!.dispatchEvent(new ui.dom.window.Event("submit", { cancelable: true }));
    await until(() => ui.calls.some((c) => c.path === "/api/approve"));
    assert.deepEqual(ui.calls.find((c) => c.path === "/api/approve")!.body, { id: "release-1", scope: "scope-v1", progress: true, rollback: false });
  } finally { await ui.close(); }
});

test("repair review exposes partial checks honestly and queues feedback for the selected source job", async () => {
  const state: any = fixture();
  state.jobCards[0].repair = { state: "published", url: "https://github.com/owner/bite/pull/5", summary: "Add safe fallback", checks: [
    { name: "Syntax boundaries", status: "passed", detail: "Parsed sources" },
    { name: "Full application tests", status: "not_run", detail: "Required before deployment" },
  ] };
  const ui = await open(state);
  try {
    ui.button("Repair").click();
    assert.match(ui.document.getElementById("detail-body")!.textContent!, /NOT RUN/);
    assert.match(ui.document.getElementById("detail-body")!.textContent!, /Static checks only/);
    assert.equal(ui.document.querySelector<HTMLAnchorElement>('a[href="https://github.com/owner/bite/pull/5"]')?.textContent, "Review repair PR");
    const textarea = ui.document.querySelector<HTMLTextAreaElement>("#job-instruction")!;
    textarea.value = "Keep the original menu as the fallback";
    textarea.form!.dispatchEvent(new ui.dom.window.Event("submit", { cancelable: true }));
    await until(() => ui.calls.some((c) => c.path === "/api/refine"));
    assert.deepEqual(ui.calls.find((c) => c.path === "/api/refine")!.body, { jobKey: "job-4", instruction: "Keep the original menu as the fallback" });
  } finally { await ui.close(); }
});

test("watcher session controls use seconds and leave rollout permissions separate", async () => {
  const ui = await open();
  try {
    ui.document.querySelector<HTMLButtonElement>('[data-view="settings"]')!.click();
    ui.document.querySelector<HTMLInputElement>("#poll-seconds")!.value = "15";
    ui.document.querySelector<HTMLInputElement>("#session-minutes")!.value = "30";
    ui.document.getElementById("watcher-form")!.dispatchEvent(new ui.dom.window.Event("submit", { cancelable: true }));
    await until(() => ui.calls.some((c) => c.path === "/api/watcher"));
    assert.deepEqual(ui.calls.find((c) => c.path === "/api/watcher")!.body, { intervalSeconds: 15, durationSeconds: 1800 });
    assert.equal(ui.calls.some((c) => c.path === "/api/approve"), false);
  } finally { await ui.close(); }
});

test("failed job exposes an explicit retry without changing release permissions", async () => {
  const state: any = fixture();
  state.jobCards[0].state = 'failed';
  state.jobCards[0].result = null;
  state.releases = [];
  const ui = await open(state);
  try {
    ui.button('Retry scan').click();
    await until(() => ui.calls.some(c => c.path === '/api/retry-analysis'));
    assert.deepEqual(ui.calls.find(c => c.path === '/api/retry-analysis')?.body, { jobKey: 'job-4' });
    assert.equal(ui.calls.some(c => c.path === '/api/approve'), false);
  } finally { await ui.close(); }
});

test("failed repair retries its own job without approving or merging the source", async () => {
  const state:any=fixture();
  state.jobCards[0].repair={id:'repair-4',state:'failed',error:'Generation timed out',checks:[]};
  const ui=await open(state);
  try {
    ui.button('Repair').click();ui.button('Retry code repair').click();
    await until(()=>ui.calls.some(c=>c.path==='/api/retry-repair'));
    assert.deepEqual(ui.calls.find(c=>c.path==='/api/retry-repair')?.body,{repairId:'repair-4'});
    assert.equal(ui.calls.some(c=>c.path==='/api/approve'),false);
  } finally {await ui.close();}
});

test("simulation preset is editable dropdown metrics with independent thresholds, not approval", async () => {
  const ui = await open();
  try {
    ui.button('Policy').click();ui.button('Simulation preset').click();
    assert.equal(ui.document.querySelector<HTMLInputElement>('[name="percentages"]')?.value, '3, 8, 20, 45, 75, 100');
    assert.equal(ui.document.querySelector<HTMLInputElement>('[name="minSessions"]')?.value, '8');
    assert.equal(ui.document.querySelector<HTMLInputElement>('[name="minTreatmentRequests"]')?.value, '8');
    assert.equal(ui.document.querySelector<HTMLInputElement>('[name="simulationOnly"]')?.checked, true);
    const rows = Array.from(ui.document.querySelectorAll<HTMLElement>('.metric-row'));
    assert.deepEqual(rows.map(r => r.querySelector<HTMLSelectElement>('select')!.value), ['engagementRate','avgActiveSeconds']);
    rows[0].querySelector<HTMLInputElement>('[data-threshold]')!.value='12.5';
    rows[1].querySelector<HTMLInputElement>('[data-threshold]')!.value='3';
    ui.document.querySelector<HTMLInputElement>('[name="observeSeconds"]')!.value='45';
    ui.document.querySelector<HTMLInputElement>('[name="maxWaitSeconds"]')!.value='150';
    ui.document.getElementById('policy-form')!.dispatchEvent(new ui.dom.window.Event('submit',{cancelable:true}));
    await until(()=>ui.calls.some(c=>c.path==='/api/plan'));
    const request=ui.calls.find(c=>c.path==='/api/plan')!.body;
    assert.equal(request.policy.observeSeconds,45);assert.equal(request.policy.minSessions,8);
    assert.deepEqual(request.policy.metricThresholds,{engagementRate:12.5,avgActiveSeconds:3});
    assert.equal(request.policy.metrics.cartRate,false);
    assert.equal(request.policy.consecutiveWindows,1);assert.equal(request.policy.simulationOnly,true);
    assert.equal(ui.calls.some(c=>c.path==='/api/approve'),false);
  }finally{await ui.close();}
});

test("job details can be edited locally and unexposed jobs archived without PR mutation", async () => {
  const ui=await open();
  try{
    ui.document.querySelector<HTMLInputElement>('#job-label')!.value='Healthy rollout rehearsal';
    ui.document.querySelector<HTMLTextAreaElement>('#job-note')!.value='Compare engagement against the original.';
    ui.document.getElementById('job-form')!.dispatchEvent(new ui.dom.window.Event('submit',{cancelable:true}));
    await until(()=>ui.calls.some(c=>c.path==='/api/note'));
    assert.deepEqual(ui.calls.find(c=>c.path==='/api/job')!.body,{jobKey:'job-4',label:'Healthy rollout rehearsal'});
    assert.equal(ui.calls.find(c=>c.path==='/api/note')!.body.instruction,'Compare engagement against the original.');
    await until(()=>(ui.dom.window as any).__releasePilot.isIdle());
    ui.button('Archive job').click();
    await until(()=>ui.calls.some(c=>c.path==='/api/archive'));
    assert.deepEqual(ui.calls.find(c=>c.path==='/api/archive')!.body,{jobKey:'job-4'});
    assert.equal(ui.calls.some(c=>/approve|rollback|merge/.test(c.path)),false);
  }finally{await ui.close();}
});

test("exposed jobs cannot be archived and incident reports include real measured values", async () => {
  const state:any=fixture();const release=state.releases[0];
  release.state='Rolled back';release.stage=2;release.plan.percentages=[3,8,20,45,75,100];
  release.plan.policy={metrics:{cartRate:false,engagementRate:true,avgActiveSeconds:true},metricThresholds:{engagementRate:15,avgActiveSeconds:2}};
  release.latestWindow={window:{control:{completed:12,engagementRate:83,avgActiveSeconds:6},treatment:{completed:12,engagementRate:25,avgActiveSeconds:1,requests:60,errors:0},from:Date.now()-45000,to:Date.now()-1000,frozen:true,fresh:true,eligible:true}};
  state.incidents=[{id:'incident-4',release_id:release.id,reason:'Engagement dropped by 58 percentage points',resolved:1}];
  const ui=await open(state);
  try{
    assert.equal(Array.from(ui.document.querySelectorAll('button')).some(b=>b.textContent==='Archive job'),false);
    const report=ui.document.querySelector<HTMLAnchorElement>('a[download^="releasepilot-incident"]')!;
    assert.equal(report.getAttribute('href'),'/api/incidents/incident-4/report');
    assert.match(ui.document.getElementById('detail-body')!.textContent!,/Engagement rate: original 83.0% · redesign 25.0%/);
    assert.match(ui.document.getElementById('detail-body')!.textContent!,/Average active time: original 6.0 s · redesign 1.0 s/);
  }finally{await ui.close();}
});

test("scenario controls request actual ten requests per second and label enrichment separately", async () => {
  const ui=await open();
  try{
    ui.document.querySelector<HTMLButtonElement>('[data-view="settings"]')!.click();
    ui.document.querySelector<HTMLSelectElement>('#simulation-scenario')!.value='stage_drop';
    ui.document.getElementById('simulation-form')!.dispatchEvent(new ui.dom.window.Event('submit',{cancelable:true}));
    await until(()=>ui.calls.some(c=>c.path==='/api/traffic/start'));
    const request=ui.calls.find(c=>c.path==='/api/traffic/start')!.body;
    assert.equal(request.rate,10);assert.equal(request.rateUnit,'requests');
    assert.equal(request.stageAware,true);assert.equal(request.oversampleTreatment,true);
    assert.equal(request.mode,'flagsmith');assert.equal(request.scenario,'stage_drop');
    assert.equal(request.jitter,.15);assert.equal(request.batchSessions,24);
    assert.equal(request.seed,'42');
    assert.match(ui.document.getElementById('simulation-controls')!.textContent!,/does not represent the rollout's visitor share/);
    assert.equal(ui.calls.some(c=>c.path==='/api/approve'),false);
  }finally{await ui.close();}
});

test("archived releases never reappear as fallback job cards",async()=>{
  const state:any=fixture();state.jobCards[0].archived=true;state.releases[0].state='Archived';
  const ui=await open(state);
  try{assert.equal(ui.document.querySelectorAll('.job').length,0);}finally{await ui.close();}
});

test("deferred progressive job edits a saved draft without inventing a release or approval",async()=>{
 const state:any=fixture();state.releases=[];
 state.jobCards[0].policyDraft={percentages:[3,8,20,45,75,100],policy:{observeSeconds:45,maxWaitSeconds:150,minSessions:8,minTreatmentRequests:8,consecutiveWindows:1,simulationOnly:true,metrics:{cartRate:false,engagementRate:true,avgActiveSeconds:true},metricThresholds:{engagementRate:18,avgActiveSeconds:3}}};
 const ui=await open(state);
 try{
  ui.button('Policy').click();
  assert.match(ui.document.getElementById('detail-body')!.textContent!,/Queued job settings/);
  assert.equal(ui.document.querySelector<HTMLInputElement>('[name="observeSeconds"]')?.value,'45');
  assert.equal(ui.document.getElementById('approval-form'),null);
  const limit=ui.document.querySelector<HTMLInputElement>('.metric-row [data-threshold]')!;limit.value='22';
  ui.document.getElementById('policy-form')!.dispatchEvent(new ui.dom.window.Event('submit',{cancelable:true}));
  await until(()=>ui.calls.some(c=>c.path==='/api/job-policy'));
  const request=ui.calls.find(c=>c.path==='/api/job-policy')!.body;
  assert.equal(request.jobKey,'job-4');assert.equal(request.id,undefined);
  assert.deepEqual(request.percentages,[3,8,20,45,75,100]);
  assert.equal(request.policy.metricThresholds.engagementRate,22);
  assert.equal(ui.calls.some(c=>c.path==='/api/approve'||c.path==='/api/plan'),false);
 }finally{await ui.close();}
});
