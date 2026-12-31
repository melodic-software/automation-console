import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

import { startDashboardServer } from "./dashboard-server.ts";
import { type FakeEl, makeFakeEl, walkFakeEls } from "./test-dom.ts";
import { emptySnapshot, readChunksUntil } from "./test-server.ts";

const HEAD = "abc12345".repeat(5);
const REQUEST = { repo: "acme/web", number: 17, expectedHeadSha: HEAD };
const REMOVE_LABEL = ["pr", "edit", "17", "--repo", REQUEST.repo, "--remove-label", "needs-human"];

const refuseAppLogin = async () => assert.fail("CI accepts the removal only from a person");
const appClient = {
  dispatchWorkflow: refuseAppLogin,
  updateLabel: refuseAppLogin,
  setIssueField: refuseAppLogin,
};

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
      mutationClient: appClient,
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
        assert.deepEqual(args, REMOVE_LABEL);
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

test("release-hold rejects a moved live head with 409 and keeps the label", async (t) => {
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

test("release-hold only removes the label as the signed-in person, records the full SHA and refreshes via SSE", async (t) => {
  const { post, calls, refreshed, audit, server } = await releaseServer(t);
  const events = await fetch(`${server.url}/api/events`);
  const reader = events.body?.getReader();
  assert.ok(reader);
  try {
    assert.equal((await post()).status, 200);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], REMOVE_LABEL);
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

test("release-hold guards origin, CSRF, policy, and SHA shape before GitHub I/O", async (t) => {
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
  ])
    assert.equal((await post(patch)).status, 400);
  assert.deepEqual(calls, []);
});

test("release-hold accepts an uppercase SHA for the same commit", async (t) => {
  const { post, calls } = await releaseServer(t);
  assert.equal((await post({ expectedHeadSha: HEAD.toUpperCase() })).status, 200);
  assert.deepEqual(calls[1], REMOVE_LABEL);
});

test("live PR inspector exposes the latest review hold for this head only", async () => {
  const { fetchGitHubEntityViaGh } = await import("./github/entity-fetch.ts");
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

test("held PRs offer a confirmed SHA-bound release without generic preview approval", async (t) => {
  const client = (await import(
    new URL("./client/entity-decision-dock.js", import.meta.url).href
  )) as {
    renderDecisionDock: (
      el: FakeEl,
      entity: unknown,
      csrf: string,
      notify: () => void,
      allowed: string[],
    ) => void;
  };
  const preview = (await import(
    new URL("./client/prototype-preview.js", import.meta.url).href
  )) as { renderPrototypePreview: (el: FakeEl, entity: unknown, ctx: unknown) => void };
  const previous = globalThis.document;
  t.after(() => {
    globalThis.document = previous;
  });
  (globalThis as Record<string, unknown>).document = {
    body: { dataset: { hilEnabled: "true" } },
    createElement: makeFakeEl,
    querySelector: () => null,
  };
  const calls: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return Response.json({ ok: true });
  });
  const dock = makeFakeEl("div");
  const held = {
    repository: "acme/web",
    number: 17,
    kind: "pull_request",
    headSha: "abcdef01".repeat(5),
    holdReason: "Policy change",
    labels: [{ name: "needs-human" }],
  };
  const find = (label: string) => walkFakeEls(dock, (e) => e.textContent === label)[0];
  const render = (patch = {}, allowed = [held.repository]) =>
    client.renderDecisionDock(dock, { ...held, ...patch }, "csrf", () => {}, allowed);
  render({ kind: "issue" });
  assert.equal(find("Release Hold"), undefined);
  render({ labels: [{ name: "owner-gate", role: "human-gate" }] });
  assert.equal(find("Release Hold"), undefined);
  assert.ok(find("Approve"));
  render({}, []);
  assert.ok(dock.hidden);
  render({ headSha: "abcdef0" });
  assert.equal(find("Release Hold"), undefined);
  render();
  assert.ok(find("Policy change"));
  assert.ok(find("abcdef01abcd"));
  assert.equal(find("Approve"), undefined);
  find("Release Hold")?.click();
  find("Cancel")?.click();
  assert.deepEqual(calls, []);
  find("Release Hold")?.click();
  const submit = find("Confirm release");
  assert.ok(submit);
  submit.click();
  submit.click();
  assert.deepEqual(calls, [
    {
      url: "/api/hil/release-hold",
      body: { repo: held.repository, number: 17, expectedHeadSha: held.headSha },
    },
  ]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    walkFakeEls(dock, (e) => /needs-human is removed/u.test(e.textContent ?? "")).length > 0,
    true,
    "the dock must say that the hold is gone",
  );
  const host = makeFakeEl("div");
  preview.renderPrototypePreview(host, held, {
    csrf: "csrf",
    allowedRepositories: [held.repository],
    notify: () => {},
  });
  assert.equal(walkFakeEls(host, (e) => e.textContent === "Approve").length, 0);
});
