import assert from "node:assert/strict";
import { test } from "node:test";

import { computeFleetStatus, renderStatusOutput } from "./index.ts";

const SHA = "a".repeat(40);

test("status slice projects sorted multi-repo fleet status and formats --json and --pretty", () => {
  const report = computeFleetStatus(
    [
      {
        owner: "org",
        repo: "repo-b",
        observedAt: "2026-12-03T12:00:00Z",
        openReadyIssues: 3,
        activeWipSlots: 1,
        maxConcurrent: 4,
        prTimestamps: [{ number: 7, createdAt: "2026-12-03T09:00:00Z", title: "feat: demo pr" }],
        prs: [
          {
            number: 7,
            headSha: SHA,
            baseRef: "main",
            state: "OPEN",
            isDraft: false,
            mergeable: "MERGEABLE",
            reviewDecision: "APPROVED",
            checks: [{ name: "CI Status", kind: "check", state: "SUCCESS" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: true,
            ownerGatePending: false,
          },
        ],
      },
      {
        owner: "org",
        repo: "repo-a",
        observedAt: "2026-12-03T12:00:00Z",
        prs: [
          {
            number: 5,
            headSha: SHA,
            baseRef: "main",
            state: "OPEN",
            isDraft: false,
            mergeable: "MERGEABLE",
            reviewDecision: "APPROVED",
            checks: [{ name: "CI Status", kind: "check", state: "FAILURE" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: true,
            ownerGatePending: false,
          },
        ],
      },
    ],
    { observedAt: "2026-12-03T12:00:00Z" },
  );

  assert.equal(report.schemaVersion, 1);
  assert.equal(report.summary.repoCount, 2);
  assert.equal(report.summary.readyPrs, 1);
  assert.equal(report.summary.blockedPrs, 1);
  assert.equal(report.summary.ciRegressions, 1);
  assert.equal(report.repositories[0]?.repository, "org/repo-a");
  assert.equal(report.repositories[1]?.repository, "org/repo-b");
  assert.equal(report.repositories[1]?.prTimestamps?.[0]?.title, "feat: demo pr");

  const json = JSON.parse(renderStatusOutput(report, { ndjson: true })) as {
    readonly schemaVersion: number;
    readonly kind: string;
    readonly summary: { readonly totalPrs: number };
  };
  assert.equal(json.schemaVersion, 1);
  assert.equal(json.kind, "status");
  assert.equal(json.summary.totalPrs, 2);

  const pretty = renderStatusOutput(report, { pretty: true });
  assert.match(pretty, /Repository status/u);
  assert.match(pretty, /org\/repo-a/u);
  assert.match(pretty, /#5/u);
});

test("status slice sorts non-stacked PRs deterministically (non-draft first) and defaults maxConcurrent to 3", () => {
  const report = computeFleetStatus(
    [
      {
        owner: "acme",
        repo: "app",
        observedAt: "2026-12-03T12:00:00Z",
        prs: [
          {
            number: 99,
            headSha: SHA,
            baseRef: "main",
            state: "OPEN",
            isDraft: true,
            mergeable: "MERGEABLE",
            reviewDecision: null,
            checks: [{ name: "CI", kind: "check", state: "SUCCESS" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: false,
            ownerGatePending: false,
          },
          {
            number: 12,
            headSha: SHA,
            baseRef: "main",
            state: "OPEN",
            isDraft: false,
            mergeable: "MERGEABLE",
            reviewDecision: "APPROVED",
            checks: [{ name: "CI", kind: "check", state: "FAILURE" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: true,
            ownerGatePending: false,
          },
        ],
      },
    ],
    { observedAt: "2026-12-03T12:00:00Z" },
  );
  assert.equal(report.repositories[0]?.maxConcurrent, 3);
  assert.equal(report.repositories[0]?.frontierPr, 12);

  const stackedReport = computeFleetStatus(
    [
      {
        owner: "acme",
        repo: "trunk-app",
        defaultBranch: "trunk",
        observedAt: "2026-12-03T12:00:00Z",
        prs: [
          {
            number: 30,
            headSha: SHA,
            baseRef: "feat/base",
            state: "OPEN",
            isDraft: true,
            mergeable: "MERGEABLE",
            reviewDecision: null,
            checks: [{ name: "CI", kind: "check", state: "SUCCESS" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: false,
            ownerGatePending: false,
          },
          {
            number: 25,
            headSha: SHA,
            baseRef: "feat/base",
            state: "OPEN",
            isDraft: false,
            mergeable: "MERGEABLE",
            reviewDecision: "APPROVED",
            checks: [{ name: "CI", kind: "check", state: "FAILURE" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: true,
            ownerGatePending: false,
          },
          {
            number: 20,
            headSha: SHA,
            baseRef: "feat/base",
            state: "OPEN",
            isDraft: false,
            mergeable: "MERGEABLE",
            reviewDecision: "APPROVED",
            checks: [{ name: "CI", kind: "check", state: "FAILURE" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: true,
            ownerGatePending: false,
          },
          {
            number: 10,
            headSha: SHA,
            baseRef: "trunk",
            state: "OPEN",
            isDraft: false,
            mergeable: "MERGEABLE",
            reviewDecision: "APPROVED",
            checks: [{ name: "CI", kind: "check", state: "SUCCESS" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: true,
            ownerGatePending: false,
          },
        ],
      },
    ],
    { observedAt: "2026-12-03T12:00:00Z" },
  );
  const verdictNums = stackedReport.repositories[0]?.verdicts.map((v) => v.number);
  assert.deepEqual(verdictNums, [10, 20, 25, 30]);
  assert.equal(stackedReport.repositories[0]?.frontierPr, 20);
});
