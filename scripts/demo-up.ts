import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { root, repository, codexEnvironment } from "../src/config.js";

const { values } = parseArgs({ options: { repo: { type: "string", default: "Harsh16Bhardwaj/releasepilot-bite-demo" } } });
const repo = repository(values.repo!);
const appDir = join(root, "demo-workspaces", "bite");
if (!existsSync(join(appDir, "dist/bite/build.json")))
  throw Error("Build the demo baseline first: cd demo-workspaces/bite; npm.cmd run build");
if (!existsSync(join(appDir, ".env")))
  throw Error("Run npm.cmd run demo:configure before starting connected services");
const children: ChildProcess[] = [];
const targets = [
  { name: "Bite", port: 3100, path: "/api/health", cwd: appDir, file: join(appDir, "src/bite/server.ts"), args: ["--production"], service: "bite" },
  { name: "Traffic Lab", port: 3200, path: "/status", cwd: root, file: join(root, "src/traffic/server.ts"), args: [], service: "traffic-lab" },
  { name: "ReleasePilot", port: 3300, path: "/", cwd: root, file: join(root, "src/cli.ts"), args: ["start", "--repo", repo], service: null },
];
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill("SIGINT");
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
async function ready(target: typeof targets[number]) {
  try {
    const response = await fetch(`http://127.0.0.1:${target.port}${target.path}`, {
      signal: AbortSignal.timeout(1500), redirect: "error",
    });
    if (!response.ok) return false;
    if (target.service) {
      const state = await response.json() as any;
      if (state.service !== target.service) throw Error(`Unexpected service on port ${target.port}`);
    } else {
      const html = await response.text();
      if (!html.includes("ReleasePilot")) throw Error("Unexpected service on port 3300");
      // Check the actual watched repository, without displaying session credentials.
      const cookies = response.headers.getSetCookie().map(x => x.split(";")[0]).join("; ");
      const stateResponse = await fetch("http://127.0.0.1:3300/api/state", {
        headers: { Cookie: cookies }, signal: AbortSignal.timeout(1500), redirect: "error",
      });
      const state = await stateResponse.json() as any;
      if (!stateResponse.ok || state.repo !== repo) throw Error("Existing Pilot watches a different repository");
    }
    return true;
  } catch (error: any) {
    if (/Unexpected service|different repository/.test(String(error))) throw error;
    return false;
  }
}
try {
  for (const target of targets) {
    if (await ready(target)) {
      console.log(`${target.name}: reusing existing service on ${target.port}`);
      continue;
    }
    const child = spawn(process.execPath, ["--import", "tsx", target.file, ...target.args], {
      cwd: target.cwd, env: codexEnvironment(process.env), windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    child.on("error", error => { console.error(`${target.name} could not start: ${error.message}`); stop(); process.exitCode = 1; });
    // Service logs already redact integration failures. Never print environment/config.
    child.stdout?.on("data", chunk => process.stdout.write(`[${target.name}] ${chunk}`));
    child.stderr?.on("data", chunk => process.stderr.write(`[${target.name}] ${chunk}`));
    let healthy = false;
    for (let attempt = 0; attempt < 40 && !stopping; attempt++) {
      if (child.exitCode !== null) break;
      if (await ready(target)) { healthy = true; break; }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (!healthy) throw Error(`${target.name} did not become ready; inspect the service error above`);
  }
  console.log("\nConsole: http://127.0.0.1:3300/\nBite: http://127.0.0.1:3100/?preview=original\nTraffic Lab: http://127.0.0.1:3100/lab");
  console.log("Connected local services ready. No PR was created, merged or approved by this command.");
  if (children.length) {
    console.log("Ctrl+C stops only services started by this launcher; reused services stay running.");
    await Promise.all(children.map(child => new Promise<void>(resolve => {
      if (child.exitCode !== null) resolve(); else child.once("exit", () => resolve());
    })));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Local demo startup failed");
  process.exitCode = 1;
  stop();
}
