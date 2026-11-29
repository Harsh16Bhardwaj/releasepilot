import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const demo = join(root, "demo-workspaces", "bite");
const worktree = join(root, "demo-workspaces", "bite-rehearsal");
const branch = "efficiency/rehearsal-unguarded-menu";
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, {
  cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
}).trim();
const remote = "https://github.com/Harsh16Bhardwaj/releasepilot-bite-demo.git";
if (git(demo, "remote", "get-url", "origin") !== remote) throw Error("Separate demo remote required");
if (!existsSync(worktree)) {
  git(demo, "worktree", "add", "-b", branch, worktree, "demo-baseline-v1");
  const paths = ["apps/bite/src/App.tsx", "apps/bite/src/style.css", "apps/bite/src/baseline.css"];
  git(worktree, "restore", "--source", "demo-redesign-v1", "--worktree", "--", ...paths);
  const path = join(worktree, paths[0]);
  const source = readFileSync(path, "utf8");
  if (!source.includes('const redesigned = session?.version === "redesign";'))
    throw Error("Archived redesign selector changed; review the rehearsal recipe");
  writeFileSync(path, source
    .replace('// menu_redesign: server-issued Flagsmith version; original is the safe fallback.', '// Proposed visual refresh for every visitor.')
    .replace('const redesigned = session?.version === "redesign";', 'const redesigned = true;'));
  git(worktree, "add", "--", ...paths);
  git(worktree, "commit", "-m", "demo(bite): add intentionally unguarded refresh for repair rehearsal");
}
if (git(worktree, "status", "--porcelain")) throw Error("Rehearsal worktree has changes; refusing publication");
if (git(worktree, "branch", "--show-current") !== branch) throw Error("Unexpected rehearsal branch");
console.log(`Prepared isolated repair rehearsal at ${worktree}. Original recording branch is untouched.`);
if (process.argv.includes("--publish")) {
  git(worktree, "push", "-u", "origin", branch);
  const body = join(root, "demo-kit", "REPAIR-REHEARSAL-PR.md");
  execFileSync(process.execPath, ["--import", "tsx", join(root, "scripts", "github-pr.ts"),
    "--repo", "Harsh16Bhardwaj/releasepilot-bite-demo", "--head", branch,
    "--title", "Draft rehearsal: menu refresh needs a controlled rollout", "--body", body, "--draft"],
    { cwd: root, stdio: "inherit", windowsHide: true });
}
