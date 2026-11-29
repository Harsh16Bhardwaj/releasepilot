import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ControllerStore } from "../src/controller.js";
import { retryAnalysis } from "../src/operator-state.js";

test("explicit scan retry preserves history and grants no permissions", () => {
  const dir = mkdtempSync(join(tmpdir(), 'pilot-retry-'));
  const store = new ControllerStore(join(dir, 'test.sqlite'));
  const key = 'owner/repo:1:' + 'a'.repeat(40);
  try {
    store.db.prepare("INSERT INTO ingestion VALUES(?,?,'failed',3)").run(key, JSON.stringify({ pr: 1, head: 'a'.repeat(40), error: 'failed', retryAt: Date.now() + 90000 }));
    store.audit('', 'analysis_failed', { jobKey: key });
    assert.throws(() => retryAnalysis(store, 'other/repo', { jobKey: key }), /outside/);
    retryAnalysis(store, 'owner/repo', { jobKey: key });
    const job = store.db.prepare('SELECT * FROM ingestion WHERE key=?').get(key) as any;
    assert.equal(job.state, 'pending'); assert.equal(job.attempts, 0);
    assert.equal(JSON.parse(job.body).retryAt, 0);
    assert.equal(store.db.prepare('SELECT count(*) n FROM audit').get()?.n, 2);
    assert.equal(store.db.prepare('SELECT count(*) n FROM approvals').get()?.n, 0);
    assert.throws(() => retryAnalysis(store, 'owner/repo', { jobKey: key }), /failed scan/);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
