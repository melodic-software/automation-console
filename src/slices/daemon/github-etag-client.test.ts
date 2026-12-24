import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createGitHubEtagClient } from "./index.ts";

test("ETag client sends If-None-Match, reuses body on 304 Not Modified, and backs off on x-ratelimit-reset", async () => {
  const seenHeaders: Record<string, string>[] = [];
  const sleeps: number[] = [];
  let now = 1_700_000_000_000;
  let step = 0;

  const client = createGitHubEtagClient({
    token: "ghs_supersecret1234567890",
    nowMs: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    fetchImpl: async (_url, init) => {
      seenHeaders.push((init?.headers ?? {}) as Record<string, string>);
      step += 1;
      if (step === 1) {
        return new Response(JSON.stringify([{ number: 42 }]), {
          status: 200,
          headers: {
            etag: '"abc-123"',
            "x-ratelimit-limit": "5000",
            "x-ratelimit-remaining": "4999",
          },
        });
      }
      if (step === 2) {
        return new Response(null, {
          status: 304,
          headers: {
            etag: '"abc-123"',
            "x-ratelimit-limit": "5000",
            "x-ratelimit-remaining": "4999",
          },
        });
      }
      if (step === 3) {
        return new Response("{}", {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(Math.floor((now + 4000) / 1000)),
          },
        });
      }
      return new Response(JSON.stringify([{ number: 43 }]), {
        status: 200,
        headers: {
          etag: '"def-456"',
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": "4998",
        },
      });
    },
  });

  const first = await client.getJson("/repos/org/demo/pulls");
  assert.equal(first.status, 200);
  assert.equal(first.fromCache, false);
  assert.deepEqual(first.data, [{ number: 42 }]);

  const second = await client.getJson("/repos/org/demo/pulls");
  assert.equal(second.status, 304);
  assert.equal(second.fromCache, true);
  assert.deepEqual(second.data, [{ number: 42 }]);
  assert.equal(seenHeaders[1]?.["if-none-match"], '"abc-123"');
  assert.equal(client.getBudgetState().peakUtilizationRatio < 0.5, true);

  const third = await client.getJson("/repos/org/demo/pulls");
  assert.equal(third.status, 200);
  assert.deepEqual(third.data, [{ number: 43 }]);
  assert.equal(sleeps.length, 1);
  assert.equal(sleeps[0], 5000);

  const budget = client.getBudgetState();
  assert.equal(budget.notModifiedHits, 1);
  assert.equal(budget.remaining, 4998);
});

test("GitHubEtagClient refuses cross-origin Bearer leaks and aborts streaming binary downloads exceeding 10 MiB without Content-Length", async () => {
  const seenAuth: string[] = [];
  const client = createGitHubEtagClient({
    token: "ghs_secretToken123",
    fetchImpl: async (_url, init) => {
      const headers = new Headers(init?.headers);
      const auth = headers.get("authorization");
      if (auth) seenAuth.push(auth);
      let chunksEmitted = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksEmitted += 1;
          if (chunksEmitted <= 12) {
            controller.enqueue(new Uint8Array(1024 * 1024));
          } else {
            controller.close();
          }
        },
      });
      return new Response(body, { status: 200 });
    },
  });

  await assert.rejects(
    () => client.getJson("https://evil.example/exfiltrate"),
    /untrusted origin/u,
  );
  assert.equal(seenAuth.length, 0);

  const downloadBinary = client.downloadBinary;
  assert.ok(downloadBinary);
  await assert.rejects(
    () => downloadBinary("/repos/org/project/actions/artifacts/9/zip"),
    /exceeds maximum size/u,
  );
});

test("GitHubEtagClient refuses an artifact redirect to plain HTTP and never requests it", async () => {
  const requested: string[] = [];
  const { downloadBinary } = createGitHubEtagClient({
    token: "ghs_secretToken123",
    fetchImpl: async (url) => {
      requested.push(String(url));
      return new Response(null, {
        status: 302,
        headers: { location: "http://blob.example/9.zip" },
      });
    },
  });
  assert.ok(downloadBinary);
  await assert.rejects(
    () => downloadBinary("/repos/org/project/actions/artifacts/9/zip"),
    /unsupported protocol/u,
  );
  assert.deepEqual(requested, ["https://api.github.com/repos/org/project/actions/artifacts/9/zip"]);
});

test("a broken ETag cache file is reported without quoting it, and the next save replaces it", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ac-broken-etag-"));
  try {
    const etagCacheFilePath = path.join(dir, "etag-cache.json");
    writeFileSync(etagCacheFilePath, '{"entries": zq81-cached-body}', "utf8");
    const warnings: string[] = [];
    const createClient = () =>
      createGitHubEtagClient({
        token: "tok",
        etagCacheFilePath,
        onWarning: (_repository, message) => warnings.push(message),
        fetchImpl: async () => Response.json({ id: 1 }, { headers: { etag: '"v1"' } }),
      });

    const client = createClient();
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? "", /^ETag disk cache read failed: .+ Fix: .+ Not a fix: /u);
    assert.ok(warnings[0]?.includes(etagCacheFilePath), warnings[0]);
    assert.doesNotMatch(warnings[0] ?? "", /zq81/u);

    await client.getJson("/repos/acme/web");
    assert.equal(client.persistEtagCache?.(), true);
    createClient();
    assert.equal(warnings.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ETag client reports a non-JSON reply without quoting its body", async () => {
  const client = createGitHubEtagClient({
    token: "tok",
    sleep: async () => {},
    fetchImpl: async () => new Response("<html>planted-body-text</html>"),
  });

  await assert.rejects(client.getJson("/repos/org/demo/pulls"), (error: Error) => {
    assert.match(error.message, /^GitHub API response on .+ is not valid JSON\. Fix: /u);
    assert.doesNotMatch(error.message, /planted/u);
    return true;
  });
});
