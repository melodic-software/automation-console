import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createAuditLogger } from "./audit-log.ts";
import { sortChecksBySeverity } from "./client/entity-sections.js";
import { resolveHilAccess } from "./hil-validators.ts";
import { startDashboardServer } from "./index.ts";
import { defaultExecGh } from "./terminal/github-entity-fetch.ts";
import {
  executeAsyncResumeComment,
  executeCreateGitHubIssue,
  fetchGitHubIssuesListViaGh,
  normalizeEntityActivity,
  sanitizeIssueLabels,
} from "./terminal/hil-issue-actions.ts";
import { emptySnapshot } from "./test-server.ts";

test("Wave 3 --hil-org dynamic allowlist, GET /api/entity/issues, and POST /api/hil/issue enforce policy", async () => {
  const access = resolveHilAccess({
    allowedOrgs: ["acme"],
    getDiscoveredRepositories: () => ["acme/web", "acme/api", "other/repo"],
  });
  assert.equal(access.dispatch, true);
  assert.equal(access.signal, true);
  assert.deepEqual(access.allowedRepos, ["acme/api", "acme/web"]);
  assert.equal(access.isRepoAllowed("acme/web"), true);
  assert.equal(access.isRepoAllowed("acme/unmonitored"), false);
  assert.equal(access.isRepoAllowed("other/repo"), false);

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ac-wave3-hil-"));
  const auditPath = path.join(tmpDir, "audit.v1.jsonl");
  const createdIssues: unknown[] = [];
  const snap = emptySnapshot("2026-12-24T09:00:00.000Z");
  const snapWithRepo = {
    ...snap,
    status: {
      ...snap.status,
      repositories: [
        {
          repository: "acme/web",
          observedAt: "2026-12-24T09:00:00.000Z",
          prCount: 0,
          readyCount: 0,
          waitingCount: 0,
          blockedCount: 0,
          activeWipSlots: 0,
          maxConcurrent: 3,
          openReadyIssues: 1,
          ciRegressions: [],
          verdicts: [],
        },
      ],
    },
  };

  const server = await startDashboardServer({
    host: "127.0.0.1",
    port: 0,
    getSnapshot: () => snapWithRepo as never,
    hil: { allowedOrgs: ["acme"] },
    auditLog: createAuditLogger({ filePath: auditPath }),
    hilEntityClient: {
      fetchIssuesList: async (repo, state) => [
        {
          number: 77,
          title: `Issue in ${repo} (${state})`,
          state: "OPEN",
          url: `https://github.com/${repo}/issues/77`,
          author: "octocat",
          updatedAt: "2026-12-24T09:00:00Z",
          commentCount: 2,
          labels: [],
        },
      ],
      createIssue: async (params) => {
        createdIssues.push(params);
        return {
          repository: params.repository,
          number: 88,
          url: `https://github.com/${params.repository}/issues/88`,
          title: params.title,
          labels: params.labels,
        };
      },
    },
  });

  try {
    const sessRes = await fetch(`${server.url}/api/session`);
    assert.equal(sessRes.status, 200);
    const sess = (await sessRes.json()) as { csrfToken: string; allowedRepositories: string[] };
    assert.deepEqual(sess.allowedRepositories, ["acme/web"]);
    const postIssue = (body: unknown) =>
      fetch(`${server.url}/api/hil/issue`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: server.url,
          "Sec-Fetch-Site": "same-origin",
          "X-Console-Token": sess.csrfToken,
        },
        body: JSON.stringify(body),
      });

    const listRes = await fetch(`${server.url}/api/entity/issues?repo=acme/web&state=open`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as { issues: { number: number }[] };
    assert.equal(listBody.issues[0]?.number, 77);

    for (const forbiddenRepo of ["other/repo", "acme/undiscovered"]) {
      const deniedRead = await fetch(`${server.url}/api/entity/issues?repo=${forbiddenRepo}`, {
        headers: { "Sec-Fetch-Site": "same-origin" },
      });
      assert.equal(deniedRead.status, 403);
      const deniedWrite = await postIssue({ repository: forbiddenRepo, title: "Nope" });
      assert.equal(deniedWrite.status, 403);
    }

    for (const badLabel of ["agent-ready", "needs-human", "arbitrary-label"]) {
      const badRes = await postIssue({
        repository: "acme/web",
        title: "Disallowed label test",
        labels: [badLabel],
      });
      assert.equal(badRes.status, 400);
    }

    const tooLongRes = await postIssue({
      repository: "acme/web",
      title: "Oversized body",
      body: "x".repeat(16_001),
    });
    assert.equal(tooLongRes.status, 400);

    const createRes = await postIssue({
      repository: "acme/web",
      title: "Add end-to-end ideation workflow",
      body: "User-initiated issue from console",
      labels: ["needs-research"],
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { ok: boolean; issue: { number: number } };
    assert.equal(created.ok, true);
    assert.equal(created.issue.number, 88);
    assert.equal(createdIssues.length, 1);

    const auditText = readFileSync(auditPath, "utf8");
    assert.match(auditText, /"outcome":"denied"/u);
    assert.match(auditText, /Disallowed issue label: agent-ready/u);
  } finally {
    await server.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("the issue list refuses a gh answer without data and does not show an empty list", async () => {
  for (const stdout of ['{"status":"ok"}', '{"data":null}', "[]"]) {
    await assert.rejects(
      fetchGitHubIssuesListViaGh("acme/web", "open", async () => ({ stdout })),
      /^Error: GitHub GraphQL answer has no data object\. Fix: set GH_HOST /u,
    );
  }
});

test("Wave 3 production gh helpers: list filtering, issue creation argv/error scrubbing, activity sort, and label validation", async () => {
  const seenCalls: { file: string; args: readonly string[] }[] = [];
  const items = await fetchGitHubIssuesListViaGh("acme/2048", "open", async (file, args) => {
    seenCalls.push({ file, args });
    return {
      stdout: JSON.stringify({
        data: {
          repository: {
            issues: {
              nodes: [
                {
                  number: 110,
                  title: "Pure GraphQL issue",
                  state: "OPEN",
                  url: "https://github.com/acme/2048/issues/110",
                  author: { login: "alice" },
                  updatedAt: "2026-12-24T08:00:00Z",
                  comments: { totalCount: 4 },
                  labels: { nodes: [{ name: "bug", isDefault: true }, { name: "needs-research" }] },
                },
              ],
            },
          },
        },
      }),
      stderr: "",
    };
  });
  assert.equal(seenCalls[0]?.file, "gh");
  assert.equal(seenCalls[0]?.args[0], "api");
  assert.equal(seenCalls[0]?.args[1], "graphql");
  assert.ok(seenCalls[0]?.args.includes("-f"));
  assert.ok(!seenCalls[0]?.args.includes("-F"));
  assert.ok(seenCalls[0]?.args.includes("repo=2048"));
  assert.ok(seenCalls[0]?.args.includes("states[]=OPEN"));
  assert.equal(items.length, 1);
  assert.equal(items[0]?.number, 110);
  assert.equal(items[0]?.commentCount, 4);
  assert.deepEqual(
    items[0]?.labels.map((l) => l.isDefault),
    [true, false],
  );

  await assert.rejects(
    fetchGitHubIssuesListViaGh("acme/2048", "open", async () => {
      throw Object.assign(new Error("Command failed: gh api graphql -f query=HUGE_QUERY"), {
        code: 1,
        stderr: "rate limited",
      });
    }),
    (e: unknown) =>
      e instanceof Error && e.message.includes("rate limited") && !e.message.includes("HUGE_QUERY"),
  );

  const created = await executeCreateGitHubIssue({
    repository: "acme/web",
    title: "Test issue",
    body: "Body text",
    labels: ["needs-research"],
    execImpl: async (file, args) => {
      seenCalls.push({ file, args });
      return { stdout: "https://github.com/acme/web/issues/91\n", stderr: "" };
    },
  });
  assert.equal(created.number, 91);
  assert.deepEqual(seenCalls[1]?.args, [
    "issue",
    "create",
    "--repo",
    "acme/web",
    "--title",
    "Test issue",
    "--body",
    "Body text",
    "--label",
    "needs-research",
  ]);

  await assert.rejects(
    executeCreateGitHubIssue({
      repository: "acme/web",
      title: "Secret test",
      body: "SUPER_PRIVATE_BODY_TEXT",
      labels: [],
      execImpl: async () => {
        const err = Object.assign(
          new Error("Command failed: gh issue create --body SUPER_PRIVATE_BODY_TEXT"),
          { code: 1, stderr: "label not found" },
        );
        throw err;
      },
    }),
    (e: unknown) =>
      e instanceof Error &&
      /code 1.*label not found/u.test(e.message) &&
      !e.message.includes("SUPER_PRIVATE_BODY_TEXT"),
  );

  const timeline = normalizeEntityActivity({
    comments: [{ author: { login: "b" }, createdAt: "2026-12-24T02:00:00Z", body: "second" }],
    reviews: [
      {
        author: { login: "a" },
        submittedAt: "2026-12-24T01:00:00Z",
        state: "APPROVED",
        body: "first",
      },
    ],
  });
  assert.deepEqual(
    timeline.map((t) => `${t.kind}:${t.author}`),
    ["review:a", "comment:b"],
  );

  assert.deepEqual(sanitizeIssueLabels(["c++", "P1 (urgent)"]), ["c++", "P1 (urgent)"]);
  assert.equal(sanitizeIssueLabels(["bad,comma"]), null);
  assert.equal(sanitizeIssueLabels(["bad\nnewline"]), null);

  await assert.rejects(
    executeCreateGitHubIssue({
      repository: "acme/web",
      title: "Real exec stderr propagation",
      body: "SECRET_SHOULD_NOT_APPEAR",
      labels: [],
      execImpl: (_file, _args, opts) =>
        defaultExecGh(
          process.execPath,
          ["-e", "process.stderr.write('real-gh-stderr-detail\\n'); process.exit(1);"],
          opts,
        ),
    }),
    (e: unknown) =>
      e instanceof Error &&
      e.message.includes("real-gh-stderr-detail") &&
      !e.message.includes("SECRET_SHOULD_NOT_APPEAR"),
  );

  await assert.rejects(
    executeCreateGitHubIssue({
      repository: "acme/web",
      title: "Timeout test",
      body: "Body",
      labels: [],
      execImpl: async () => {
        throw Object.assign(new Error("timed out"), { killed: true, signal: "SIGTERM" });
      },
    }),
    /gh issue create timed out; the write may have completed on GitHub—verify before retrying/u,
  );
  await assert.rejects(
    executeAsyncResumeComment({
      repository: "acme/web",
      targetKind: "issue",
      targetNumber: 12,
      decision: "approve",
      commentBody: "ok",
      execImpl: async () => {
        throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
      },
    }),
    /gh comment timed out; the write may have completed on GitHub—verify before retrying/u,
  );
});

test("Wave 3 client behavioral contracts: check severity sorting and terminal-session-modal asset", async () => {
  const sorted = sortChecksBySeverity([
    { name: "skip-1", conclusion: "SKIPPED" },
    { name: "pass-1", conclusion: "SUCCESS" },
    { name: "pend-1", status: "IN_PROGRESS", conclusion: null },
    { name: "fail-1", conclusion: "FAILURE" },
    { name: "cancel-1", conclusion: "CANCELLED" },
    { name: "stale-1", conclusion: "STALE" },
    { name: "unknown-1", conclusion: "UNEXPECTED_TERMINAL" },
    { name: "skip-2", conclusion: "NEUTRAL" },
    { name: "err-1", conclusion: "TIMED_OUT" },
  ]);
  assert.deepEqual(
    sorted.map((c) => c.name),
    ["fail-1", "cancel-1", "stale-1", "unknown-1", "err-1", "pend-1", "pass-1", "skip-1", "skip-2"],
  );

  const server = await startDashboardServer({
    host: "127.0.0.1",
    port: 0,
    getSnapshot: () => emptySnapshot("2026-12-24T09:00:00.000Z"),
  });
  try {
    const res = await fetch(`${server.url}/app/terminal-session-modal.js`);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /export function openNewSessionModal/u);
    assert.match(body, /ac-modal-actions/u);

    const helpersRes = await fetch(`${server.url}/app/terminal-workspace-helpers.js`);
    assert.equal(helpersRes.status, 200);
    const helpersBody = await helpersRes.text();
    assert.match(helpersBody, /ac:overlay-open/u);
    assert.match(helpersBody, /ac:overlay-close/u);

    const sectionsRes = await fetch(`${server.url}/app/entity-sections.js`);
    assert.equal(sectionsRes.status, 200);
    assert.match(await sectionsRes.text(), /export function sortChecksBySeverity/u);

    const issueModalsRes = await fetch(`${server.url}/app/entity-issue-modals.js`);
    assert.equal(issueModalsRes.status, 200);
    const issueModalsBody = await issueModalsRes.text();
    assert.match(issueModalsBody, /iss\.commentCount === 1 \? "comment" : "comments"/u);
  } finally {
    await server.close();
  }
});
