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
    assert.match(ui.document.body.textContent!, /Your next release starts with a PR/);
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
    const latency = ui.document.querySelector<HTMLInputElement>('[name="metric-p95Latency"]')!;
    latency.checked = true;
    latency.dispatchEvent(new ui.dom.window.Event("input", { bubbles: true }));
    ui.document.getElementById("policy-form")!.dispatchEvent(new ui.dom.window.Event("submit", { bubbles: true, cancelable: true }));
    await until(() => ui.calls.some((c) => c.path === "/api/plan"));
    const call = ui.calls.find((c) => c.path === "/api/plan")!;
    assert.equal(call.body.id, "release-1");
    assert.deepEqual(call.body.percentages, [5, 25, 50, 100]);
    assert.equal(call.body.policy.observeSeconds, 60);
    assert.equal(call.body.policy.metrics.p95Latency, true);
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
    assert.match(ui.document.getElementById("detail-body")!.textContent!, /Source checks are not full application acceptance/);
    assert.equal(ui.document.querySelector<HTMLAnchorElement>('a[href="https://github.com/owner/bite/pull/5"]')?.textContent, "Review safeguard PR ↗");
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
