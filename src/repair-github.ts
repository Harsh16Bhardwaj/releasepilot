import { githubCredential } from "./credentials.js";
import { repository } from "./config.js";

export class RepairGitHub {
  constructor(readonly repo: string) { repository(repo); }
  async request(path: string, method = "GET", body?: unknown): Promise<any> {
    if (!path.startsWith(`/repos/${this.repo}/`)) throw Error("Cross-repository repair request rejected");
    const token = githubCredential();
    if (!token) throw Error("GitHub authentication is required for a repair PR");
    const response = await fetch(`https://api.github.com${path}`, {
      method, redirect: "error", signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "Content-Type": "application/json", "User-Agent": "ReleasePilot-repair", "X-GitHub-Api-Version": "2022-11-28" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      const e = new Error(`GitHub repair HTTP ${response.status}`) as Error & { status: number };
      e.status = response.status;
      throw e;
    }
    return response.status === 204 ? null : response.json();
  }
}
