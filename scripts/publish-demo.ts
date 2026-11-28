import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const cwd = join(root, "demo-workspaces", "bite-redesign");
const git = (...args: string[]) => execFileSync("git", args, {
  cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
}).trim();
const repo = "Harsh16Bhardwaj/releasepilot-bite-demo";
const expected = `https://github.com/${repo}.git`;
if (git("remote", "get-url", "origin") !== expected)
  throw Error("Unexpected demo remote; refusing to publish into the project repository");
if (git("status", "--porcelain"))
  throw Error("Commit the staged demo changes in demo-workspaces/bite-redesign first");
const branch = git("branch", "--show-current");
if (branch !== "efficiency/record-menu-redesign") throw Error("Recording branch required");
if (!git("log", "main..HEAD", "--oneline")) throw Error("No committed redesign above the baseline");
execFileSync("git", ["push", "-u", "origin", branch], { cwd, stdio: "inherit", windowsHide: true });
execFileSync(process.execPath, ["--import", "tsx", join(root, "scripts", "github-pr.ts"),
  "--repo", repo, "--head", branch, "--title", "Refresh Bite menu behind menu_redesign",
  "--body", join(cwd, "DEMO-PR.md")], { cwd: root, stdio: "inherit", windowsHide: true });
