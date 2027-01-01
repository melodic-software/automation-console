import assert from "node:assert/strict";
import { test } from "node:test";

import { defaultExecGh } from "./github/entity-fetch.ts";
import {
  executeAsyncResumeComment,
  executeCreateGitHubIssue,
  fetchGitHubIssuesListViaGh,
  normalizeEntityActivity,
  sanitizeIssueLabels,
} from "./github/hil-issue-actions.ts";

test("the issue list refuses a gh answer without data and does not show an empty list", async () => {
  for (const stdout of ['{"status":"ok"}', '{"data":null}', "[]"]) {
    await assert.rejects(
      fetchGitHubIssuesListViaGh("acme/web", "open", async () => ({ stdout })),
      /^Error: GitHub GraphQL answer has no data object\. Fix: set GH_HOST /u,
    );
  }
});

test("the issue list names every GraphQL error, never quotes output that is not JSON, and says that gh was not found", async () => {
  const listFrom = (stdout: string) =>
    fetchGitHubIssuesListViaGh("acme/web", "open", async () => ({ stdout }));
  await assert.rejects(listFrom('{"errors":[{"message":" no access "},{"message":"x"}]}'), {
    message: "GitHub GraphQL error: no access; x",
  });
  for (const stdout of ["zq81-private-output", ""]) {
    await assert.rejects(listFrom(stdout), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, / is not valid JSON\. Fix: .+ Not a fix: /u);
      assert.doesNotMatch(error.message, /zq81/u);
      return true;
    });
  }
  await assert.rejects(
    fetchGitHubIssuesListViaGh("acme/web", "open", (_file, args, options) =>
      defaultExecGh("ac-no-such-gh", args, options),
    ),
    /^Error: gh was not found\. Fix: install the GitHub CLI .+ Not a fix: /u,
  );
});

test("production gh helpers: list filtering, issue creation argv/error scrubbing, activity sort, and label validation", async () => {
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
