import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { get } from "node:http";
import { ControllerStore, approvalScope } from "../src/controller.js";
test("operator HTTP rejects hostile origins, DNS rebinding, unauthenticated and forged approvals", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pilot-http-"));
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "tests/fixtures/pilot-server.ts"],
    {
      windowsHide: true,
      env: {
        ...process.env,
        PILOT_PORT: "3397",
        PILOT_CONTROL_SECRET: "test-only-control-value-".repeat(3),
        TEST_RUNTIME: dir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(
        () => reject(Error("Pilot fixture startup timeout")),
        10_000,
      );
      child.stdout!.on("data", (data) => {
        if (data.toString().includes("ReleasePilot operator")) {
          clearTimeout(t);
          resolve();
        }
      });
      child.once("exit", (code) => {
        clearTimeout(t);
        reject(Error("Fixture exit " + code));
      });
    });
    const base = "http://127.0.0.1:3397";
    assert.equal((await fetch(base + "/api/state")).status, 401);
    const hostileStatus = await new Promise<number | undefined>(
      (resolve, reject) => {
        get(base + "/", { headers: { Host: "hostile.example" } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        }).on("error", reject);
      },
    );
    assert.equal(hostileStatus, 403);
    assert.equal(
      (
        await fetch(base + "/", {
          headers: { Origin: "https://hostile.example" },
        })
      ).status,
      403,
    );
    const page = await fetch(base + "/");
    const html = await page.text();
    const script = html.match(/<script>([\s\S]*)<\/script>/)?.[1];
    assert.ok(script);
    assert.doesNotThrow(() => new Function(script));
    const cookie = page.headers.getSetCookie()[0].split(";")[0];
    const state = await (
      await fetch(base + "/api/state", { headers: { Cookie: cookie } })
    ).json();
    assert.equal(state.releases.length, 0);
    assert.equal(state.foundation.passed, false);
    assert.equal(state.foundation.checks.realPR, false);
    assert.match(state.mode, /Observer only/);
    // Seed only a local proposal to exercise the real authenticated permission route.
    // No GitHub/AI/Flagsmith proof is fabricated for this service.
    const controllerStore = new ControllerStore(join(dir, "controller.sqlite"));
    try {
      const release = controllerStore.create(
        {
          repo: "test/repo",
          pr: 1,
          head: "a".repeat(40),
          environment: state.environment,
          flag: "menu_redesign",
          percentages: [5, 100],
        },
        "progressive_rollout",
      );
      const permission = await fetch(base + "/api/approve", {
        method: "POST",
        headers: {
          Cookie: cookie,
          "Content-Type": "application/json",
          "X-Pilot-CSRF": state.csrf,
        },
        body: JSON.stringify({
          id: release.id,
          scope: approvalScope(release),
          progress: true,
          rollback: true,
        }),
      });
      assert.equal(permission.status, 400);
      assert.match((await permission.json()).error, /foundation gate blocks/);
      assert.equal(
        controllerStore.authorized(controllerStore.get(release.id), "progress"),
        false,
      );
      assert.equal(
        controllerStore.authorized(controllerStore.get(release.id), "rollback"),
        false,
      );
    } finally {
      controllerStore.close();
    }
    assert.equal(
      (
        await fetch(base + "/api/approve", {
          method: "POST",
          headers: { Cookie: cookie, "Content-Type": "application/json" },
          body: JSON.stringify({ id: "fake", progress: true, rollback: true }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(base + "/api/sync", {
          method: "POST",
          headers: {
            Cookie: cookie,
            "Content-Type": "application/json",
            "X-Pilot-CSRF": state.csrf,
            Origin: "https://hostile.example",
          },
          body: "{}",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(base + "/api/sync", {
          method: "POST",
          headers: {
            Cookie: cookie,
            "Content-Type": "application/json",
            "X-Pilot-CSRF": state.csrf,
          },
          body: "{}",
        })
      ).status,
      200,
    );
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
