// Local integration adapter. Never print credentials or copy management keys to Bite.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, root } from "../src/config.js";

const cfg = config();
if (!cfg.flagsmith.sdkKey || !cfg.flagsmith.environmentKey || !cfg.flagsmith.rolloutSegmentId)
  throw Error("Dedicated Flagsmith connection is incomplete; run diagnostics.");
const secret = process.env.PILOT_CONTROL_SECRET?.length! >= 32
  ? process.env.PILOT_CONTROL_SECRET!
  : randomBytes(32).toString("hex");
function update(file: string, values: Record<string, string>) {
  let content = existsSync(file) ? readFileSync(file, "utf8") : "";
  for (const [key, value] of Object.entries(values)) {
    if (/[\r\n]/.test(value)) throw Error("Unexpected multiline configuration");
    const line = `${key}=${value}`;
    const pattern = new RegExp(`^${key}=.*$`, "m");
    content = pattern.test(content) ? content.replace(pattern, () => line)
      : content.trimEnd() + "\n" + line + "\n";
  }
  writeFileSync(file, content);
}
update(join(root, ".env"), {
  PILOT_CONTROL_SECRET: secret,
  BITE_DEPLOYMENT_URL: "http://127.0.0.1:3100",
  METRICS_URL: "http://127.0.0.1:3100/api/metrics",
});
for (const [folder, port] of [["bite", "3100"], ["bite-redesign", "3102"], ["bite-healthy", "3102"], ["bite-retention-drop", "3103"]]) {
  const location = join(root, "demo-workspaces", folder);
  if(!existsSync(location) && ["bite-healthy","bite-retention-drop"].includes(folder))continue;
  if (!existsSync(join(location, "DEMO-MANIFEST.json"))) throw Error("Missing isolated demo worktree");
  update(join(location, ".env"), {
    BITE_PORT: port,
    FLAGSMITH_SDK_KEY: cfg.flagsmith.sdkKey,
    FLAGSMITH_SDK_URL: cfg.flagsmith.sdkUrl,
    FLAGSMITH_REFRESH_SECONDS: "15",
    FLAGSMITH_ROLLOUT_SEGMENT_ID: cfg.flagsmith.rolloutSegmentId,
    PILOT_CONTROL_SECRET: secret,
    BITE_DISABLE_FLAGSMITH: "false",
  });
}
console.log("Configured local app/service connection. Bite received SDK access only; no management credentials copied. Values withheld.");
