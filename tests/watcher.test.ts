import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { GitHub } from "../src/github.js";
test("conditional polling retains page ETags and paginates without following foreign links", async () => {
  const urls: string[] = [];
  const replacement = mock.method(
    globalThis,
    "fetch",
    async (url: any, options: any) => {
      urls.push(String(url));
      if (urls.length === 1) {
        assert.equal(options.headers["If-None-Match"], "saved");
        return new Response(null, {
          status: 304,
          headers: {
            etag: "saved",
            link: '<https://hostile.example/>; rel="next"',
          },
        });
      }
      return new Response(
        JSON.stringify([{ number: 3, head: { sha: "a".repeat(40) } }]),
        { headers: { etag: "new" } },
      );
    },
  );
  try {
    const pages = await new GitHub("owner/repo").pollPRs({ "1": "saved" });
    assert.equal(pages.length, 2);
    assert.equal(pages[0].items, null);
    assert.equal(pages[1].etag, "new");
    assert.ok(
      urls.every((u) =>
        u.startsWith("https://api.github.com/repos/owner/repo/"),
      ),
    );
  } finally {
    replacement.mock.restore();
  }
});
test("rate limits persist a future retry time and authentication failures do not retry", async () => {
  const replacement = mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response("{}", { status: 429, headers: { "retry-after": "60" } }),
  );
  try {
    await assert.rejects(
      () => new GitHub("owner/repo").pollPRs(),
      (e: any) => e.retryAt >= Date.now() + 59_000,
    );
    assert.equal(replacement.mock.callCount(), 1);
    replacement.mock.mockImplementation(
      async () => new Response("{}", { status: 401 }),
    );
    await assert.rejects(
      () => new GitHub("owner/repo").pollPRs(),
      /repair required/,
    );
    assert.equal(replacement.mock.callCount(), 2);
  } finally {
    replacement.mock.restore();
  }
});
