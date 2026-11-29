import { randomUUID } from "node:crypto";
import type { ControllerStore } from "./controller.js";
import { redact } from "./config.js";
export interface WatcherSettings {
  intervalSeconds: number;
  durationSeconds: number;
  paused: boolean;
  startedAt: number;
  expiresAt: number;
}
export function watcherActive(value: WatcherSettings, now = Date.now()) {
  return !value.paused && now < value.expiresAt;
}
export function updateWatcher(
  previous: WatcherSettings | undefined,
  input: unknown = {},
  now = Date.now(),
): WatcherSettings {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("Watcher settings must be an object");
  const v = input as any;
  if (
    Object.keys(v).some(
      (k) =>
        ![
          "intervalSeconds",
          "durationSeconds",
          "pollIntervalSeconds",
          "sessionDurationSeconds",
          "paused",
          "action",
        ].includes(k),
    )
  )
    throw Error("Unknown watcher setting");
  const result = {
    intervalSeconds: 10,
    durationSeconds: 3600,
    paused: false,
    startedAt: now,
    expiresAt: now + 3600_000,
    ...previous,
  };
  const interval = v.intervalSeconds ?? v.pollIntervalSeconds,
    duration = v.durationSeconds ?? v.sessionDurationSeconds;
  if (interval !== undefined) {
    if (!Number.isInteger(interval) || interval < 10 || interval > 300)
      throw Error("Poll interval must be 10..300 seconds");
    result.intervalSeconds = interval;
  }
  if (duration !== undefined) {
    if (!Number.isInteger(duration) || duration < 60 || duration > 86400)
      throw Error("Intake duration must be 60..86400 seconds");
    result.durationSeconds = duration;
    result.expiresAt = result.startedAt + duration * 1000;
  }
  if (v.paused !== undefined) {
    if (typeof v.paused !== "boolean") throw Error("Paused must be boolean");
    result.paused = v.paused;
  }
  if (v.action !== undefined) {
    if (!["pause", "resume", "restart"].includes(v.action))
      throw Error("Unknown watcher action");
    if (v.action === "pause") result.paused = true;
    if (v.action === "resume") result.paused = false;
    if (v.action === "restart") {
      result.startedAt = now;
      result.expiresAt = now + result.durationSeconds * 1000;
      result.paused = false;
    }
  }
  return result;
}
export function initializeFeedback(store: ControllerStore) {
  store.db.exec(
    `CREATE TABLE IF NOT EXISTS operator_feedback(id TEXT PRIMARY KEY,repo TEXT NOT NULL,job_key TEXT NOT NULL,pr INTEGER NOT NULL,head TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL,state TEXT NOT NULL,at INTEGER NOT NULL,repair_id TEXT);`,
  );
}
export function recordFeedback(
  store: ControllerStore,
  repo: string,
  kind: "note" | "refine",
  input: any,
) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("Feedback must be an object");
  const key = input.jobKey ?? `${repo}:${input.pr}:${input.head}`;
  if (typeof key !== "string" || !key.startsWith(repo + ":"))
    throw Error("Job outside repository");
  const job = store.db
    .prepare("SELECT * FROM ingestion WHERE key=?")
    .get(key) as any;
  if (!job) throw Error("Unknown job");
  if (kind === "refine" && job.state !== "completed")
    throw Error("Refinement requires completed validated analysis");
  const detail = JSON.parse(job.body),
    text = input.text ?? input.instruction;
  if (typeof text !== "string" || !text.trim() || text.length > 4000)
    throw Error("Feedback requires 1..4000 characters");
  const row = {
    id: randomUUID(),
    repo,
    jobKey: key,
    pr: detail.pr,
    head: detail.head,
    kind,
    text: redact(text.trim()),
    state: kind === "refine" ? "pending" : "recorded",
    at: Date.now(),
  };
  store.db
    .prepare("INSERT INTO operator_feedback VALUES(?,?,?,?,?,?,?,?,?,NULL)")
    .run(
      row.id,
      repo,
      key,
      row.pr,
      row.head,
      kind,
      row.text,
      row.state,
      row.at,
    );
  store.audit("", "operator_" + kind, { id: row.id, jobKey: key });
  return row;
}
export function feedbackRows(store: ControllerStore, repo: string) {
  return store.db
    .prepare(
      "SELECT id,repo,job_key AS jobKey,pr,head,kind,text,state,at,repair_id AS repairId FROM operator_feedback WHERE repo=? ORDER BY at DESC LIMIT 200",
    )
    .all(repo) as any[];
}

export function retryAnalysis(store: ControllerStore, repo: string, input: any) {
  const key = input?.jobKey;
  if (typeof key !== "string" || !key.startsWith(repo + ":") || key.length > 512)
    throw Error("Analysis job outside repository");
  return store.transaction(() => {
    const job = store.db.prepare("SELECT state,body FROM ingestion WHERE key=?").get(key) as { state: string; body: string } | undefined;
    if (!job || job.state !== "failed") throw Error("Only a failed scan can be retried");
    const detail = JSON.parse(job.body);
    store.db.prepare("UPDATE ingestion SET state='pending',attempts=0,body=? WHERE key=? AND state='failed'")
      .run(JSON.stringify({ ...detail, error: null, retryAt: 0 }), key);
    store.audit("", "analysis_retry_requested", { jobKey: key, pr: detail.pr, head: detail.head });
    return { jobKey: key, state: "pending" };
  });
}
