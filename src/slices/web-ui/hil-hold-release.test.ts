import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

import { startDashboardServer } from "./dashboard-server.ts";
import { emptySnapshot, readChunksUntil } from "./test-server.ts";

const HEAD = "abc12345".repeat(5);
const REQUEST = { repo: "acme/web", number: 17, expectedHeadSha: HEAD };

async function releaseServer(
  t: TestContext,
  labels = ["needs-human"],
  allowedLabels?: readonly string[],
) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-release-"));
  const filePath = path.join(dir, "audit.jsonl");
  const refreshed: string[] = [];
  const calls: (readonly string[])[] = [];
  const server = await startDashboardServer({
    getSnapshot: () => emptySnapshot("2026-12-25T00:00:00Z"),
    auditLog: { filePath },
    triggerRepoRefresh: (repo) => refreshed.push(repo),
    hil: {
      allowedRepositories: [REQUEST.repo],
      ...(allowedLabels ? { allowedLabels } : {}),
      execFileImpl: async (_file, args, options) => {
        assert.equal(options.shell, false);
        calls.push(args);
        if (args[0] === "pr" && args[1] === "view") {
          assert.match(args.join(" "), /headRefOid/u);
          assert.match(args.join(" "), /labels/u);
          return {
            stdout: JSON.stringify({
              number: REQUEST.number,
              headRefOid: HEAD,
              labels: labels.map((name) => ({ name })),
            }),
          };
        }
        assert.deepEqual(args.slice(0, 6), [
          "pr",
          "comment",
          "17",
          "--repo",
          REQUEST.repo,
          "--body",
        ]);
        return { stdout: "" };
      },
    },
  });
  t.after(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const url = `${server.url}/api/hil/release-hold`;
  const post = (patch = {}, headers = {}) =>
    fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: server.url,
        "x-console-token": server.csrfToken,
        ...headers,
      },
      body: JSON.stringify({ ...REQUEST, ...patch }),
    });
  return { post, calls, refreshed, url, audit: () => readFileSync(filePath, "utf8"), server };
}

test("release-hold rejects a moved live head with 409 before commenting", async (t) => {
  const { post, calls, refreshed } = await releaseServer(t);
  assert.equal((await post({ expectedHeadSha: "f".repeat(40) })).status, 409);
  assert.equal(calls.length, 1);
  assert.deepEqual(refreshed, []);
});

test("release-hold rejects an unheld PR with 400 even with other human gates", async (t) => {
  const { post, calls, refreshed } = await releaseServer(t, ["owner-gate"]);
  assert.equal((await post()).status, 400);
  assert.equal(calls.length, 1);
  assert.deepEqual(refreshed, []);
});

test("release-hold posts exactly the full SHA command and refreshes via SSE", async (t) => {
  const { post, calls, refreshed, audit, server } = await releaseServer(t);
  const events = await fetch(`${server.url}/api/events`);
  const reader = events.body?.getReader();
  assert.ok(reader);
  try {
    assert.equal((await post()).status, 200);
    assert.equal(calls.length, 2);
    assert.equal(calls[1]?.[6], `/release-hold ${HEAD}`);
    assert.deepEqual(refreshed, [REQUEST.repo]);
    assert.match(audit(), /"action":"hil.release-hold"/u);
    assert.ok(audit().includes(HEAD));
    const data = await readChunksUntil(reader, (buf) => buf.includes("hil-release-hold"));
    assert.match(data, /event: signal\.applied/u);
    assert.ok(data.includes(HEAD));
  } finally {
    await reader.cancel();
  }
});

test("release-hold guards origin, CSRF, policy, SHA shape and rationale before GitHub I/O", async (t) => {
  const { url, post, calls } = await releaseServer(t);
  assert.equal((await fetch(url)).status, 405);
  assert.equal((await post({}, { origin: "https://outside.example" })).status, 403);
  assert.equal((await post({}, { origin: "" })).status, 403);
  assert.equal((await post({}, { "x-console-token": "wrong" })).status, 403);
  assert.equal((await post({ repo: "foreign/web", repository: REQUEST.repo })).status, 403);
  for (const patch of [
    { expectedHeadSha: HEAD.slice(0, 7) },
    { expectedHeadSha: `${HEAD} ` },
    { expectedHeadSha: "g".repeat(40) },
    { expectedHeadSha: null },
    { number: 0 },
    { number: "17" },
    { rationale: 5 },
    { rationale: "A".repeat(2001) },
  ])
    assert.equal((await post(patch)).status, 400);
  assert.deepEqual(calls, []);
});

test("release-hold isolates untrusted rationale below the command and keeps it out of audit", async (t) => {
  const { post, calls, audit } = await releaseServer(t);
  const rationale = "Reviewed scope\r\n/another-command <!-- fake -->";
  assert.equal((await post({ expectedHeadSha: HEAD.toUpperCase(), rationale })).status, 200);
  const body = calls[1]?.[6] ?? "";
  assert.ok(
    body.startsWith(`/release-hold ${HEAD}\n\n<untrusted-reviewer-feedback>\nReviewed scope`),
  );
  assert.doesNotMatch(body, /<!--|^\/another-command|async-hil-resume/mu);
  assert.doesNotMatch(audit(), /Reviewed scope/u);
});

test("live PR inspector exposes the latest review hold for this head only", async () => {
  const { fetchGitHubEntityViaGh } = await import("./terminal/github-entity-fetch.ts");
  const comment = (
    sha: string,
    message: string,
    createdAt: string,
    login = "github-actions",
    meta = `<!-- automation-review-pull-request:v1 sha=${sha} outcome=hold -->\n`,
  ) => ({
    createdAt,
    author: { login },
    authorAssociation: "CONTRIBUTOR",
    body: `<!-- automation-review-pull-request -->\n${meta}- Hold: ${message}`,
  });
  const read = async (sha: string, extra: readonly unknown[] = []) =>
    fetchGitHubEntityViaGh("pull_request", REQUEST.repo, REQUEST.number, async (_file, args) => {
      if (args[0] !== "pr") return { stdout: "[]" };
      assert.match(args.join(" "), /headRefOid/u);
      return {
        stdout: JSON.stringify({
          headRefOid: HEAD,
          labels: [{ name: "needs-human" }],
          comments: [
            comment(sha, "Review production scope", "2026-12-25T12:00:00Z"),
            { body: "- Hold: Unrelated text", createdAt: "2026-12-25T14:00:00Z" },
            comment(HEAD, "Earlier reason", "2026-12-25T11:00:00Z"),
            ...extra,
          ],
        }),
      };
    });
  const pr = await read(HEAD);
  assert.equal(pr.headSha, HEAD);
  assert.equal(pr.holdReason, "Review production scope");
  assert.equal((await read("a".repeat(40))).holdReason, undefined);
  const spoofed = comment(HEAD, "Only formatting", "2026-12-25T15:00:00Z", "outside-contributor");
  assert.equal((await read(HEAD, [spoofed])).holdReason, "Review production scope");
  const unbound = comment(HEAD, "No commit named", "2026-12-25T15:00:00Z", "github-actions", "");
  assert.equal((await read(HEAD, [unbound])).holdReason, undefined);
});

test("a generic label signal cannot clear a CI hold, whatever kind or case it names", async (t) => {
  const { server, calls } = await releaseServer(t, ["needs-human"], ["needs-human", "Needs-Human"]);
  for (const [targetKind, label] of [
    ["pull_request", "needs-human"],
    ["issue", "Needs-Human"],
  ]) {
    const response = await fetch(`${server.url}/api/hil/signal`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: server.url,
        "x-console-token": server.csrfToken,
      },
      body: JSON.stringify({
        repository: REQUEST.repo,
        targetNumber: REQUEST.number,
        targetKind,
        action: "remove-label",
        label,
      }),
    });
    assert.equal(response.status, 400);
    assert.match(await response.text(), /Release Hold/u);
  }
  assert.deepEqual(calls, []);
});
