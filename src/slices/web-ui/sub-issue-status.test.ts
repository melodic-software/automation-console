import assert from "node:assert/strict";
import { test } from "node:test";

import { subIssueBadge } from "./client/delegation-tree.js";
import { fetchSubIssues } from "./terminal/github-sub-issues.ts";

const TARGET = { kind: "issue", repository: "acme/web", number: 1 } as const;

function edges(numbers: readonly number[], state = "OPEN", repo = "acme/web") {
  const nodes = numbers.map((number) => ({ number, state, repository: { nameWithOwner: repo } }));
  return { totalCount: nodes.length, nodes };
}

function child(number: number, extra: Record<string, unknown> = {}) {
  return { number, state: "OPEN", repository: { nameWithOwner: "acme/web" }, ...extra };
}

async function statuses(
  children: readonly Record<string, unknown>[],
  runs: readonly Record<string, unknown>[] = [],
) {
  const items = await fetchSubIssues(TARGET, async (_file, args) => {
    if (args[1] === "graphql") {
      const subIssues = { nodes: children, pageInfo: { hasNextPage: false } };
      return { stdout: JSON.stringify({ data: { repository: { issue: { subIssues } } } }) };
    }
    const status = /status=(\w+)/u.exec(String(args[1]))?.[1];
    const workflow_runs = runs.filter((run) => run.status === status);
    return { stdout: JSON.stringify({ workflow_runs }) };
  });
  return items.map((item) => item.dependencyStatus.label);
}

test("closed is Done, open blockers block, closed blockers do not", async () => {
  assert.deepEqual(
    await statuses([
      child(2, { state: "CLOSED", blockedBy: edges([9]) }),
      child(3, { blockedBy: edges([5, 4]) }),
      child(4, { blockedBy: edges([2], "CLOSED") }),
      child(5, { blockedBy: edges([7], "OPEN", "acme/api") }),
    ]),
    ["Done", "Blocked by #4, #5", "Ready", "Blocked by acme/api#7"],
  );
});

test("a dependency cycle reports each member as blocked by the other", async () => {
  assert.deepEqual(
    await statuses([
      child(2, { blockedBy: edges([3]), blocking: edges([3]) }),
      child(3, { blockedBy: edges([2]), blocking: edges([2]) }),
    ]),
    ["Blocked by #3", "Blocked by #2"],
  );
});

test("truncated blocker lists never report Ready", async () => {
  const blockedBy = { ...edges([9], "CLOSED"), totalCount: 21 };
  assert.deepEqual(await statuses([child(2, { blockedBy })]), ["Blocked by unlisted issues"]);
});

test("session-owned label and active runs mark a child In Flight", async () => {
  const runs = [
    { status: "in_progress", head_branch: "automation/issue-3-fix", display_title: "Fix" },
    { status: "queued", head_branch: "main", display_title: "Implement #4" },
    { status: "queued", head_branch: "12-slug", display_title: "Other acme/api#5" },
    { status: "queued", head_branch: "main", display_title: "Implement acme/web#7" },
    { status: "completed", head_branch: "issue-6", display_title: "#6" },
  ];
  const owned = { labels: { nodes: [{ name: "Session-Owned" }] } };
  assert.deepEqual(
    await statuses(
      [child(2, owned), child(3), child(4), child(5), child(6), child(7), child(12), child(1)],
      runs,
    ),
    ["In Flight", "In Flight", "In Flight", "Ready", "Ready", "In Flight", "In Flight", "Ready"],
  );
});

test("client badge renders the server status and tolerates its absence", () => {
  const blocked = { kind: "blocked", label: "Blocked by #3" };
  assert.deepEqual(subIssueBadge({ dependencyStatus: blocked }), {
    status: "Blocked by #3",
    tone: "warn",
  });
  assert.deepEqual(subIssueBadge({ state: "CLOSED" }), { status: "Done", tone: "ok" });
  assert.deepEqual(subIssueBadge({ state: "OPEN" }), { status: "Active", tone: "info" });
});
