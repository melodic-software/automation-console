import assert from "node:assert/strict";
import { test } from "node:test";

import { buildDashboardViewModel, renderMonitor } from "./index.ts";
import { issueCount } from "./repos-view.ts";
import { makeBudgetReserveSnapshot } from "./test-budget-reserve-snapshot.ts";

test("inspector sheet resolves any PR number and issue-#N target cleanly", () => {
  const vm = buildDashboardViewModel(makeBudgetReserveSnapshot() as never);
  const prHtml = renderMonitor(vm, new URLSearchParams("open=acme/service#42"), {
    liveConsole: true,
    hilEnabled: true,
  });
  assert.match(prHtml, /id="entity-live-root"[^>]*data-item-number="42"/u);
  assert.match(prHtml, /feat: sample PR/u);

  const issueHtml = renderMonitor(vm, new URLSearchParams("open=acme/service#issue-99"), {
    liveConsole: true,
    hilEnabled: true,
  });
  assert.match(
    issueHtml,
    /id="entity-live-root"[^>]*data-item-number="99"[^>]*data-item-kind="issue"/u,
  );
  assert.match(issueHtml, /Not in the current snapshot; live details appear below\./u);

  const checkpointSnap = makeBudgetReserveSnapshot({
    workStatusIssues: [
      {
        number: 55,
        title: "Checkpoint issue #55",
        url: "https://github.com/acme/service/issues/55",
        trustedAssignees: ["alice"],
        updatedAt: "2026-12-24T08:00:00Z",
      },
    ],
  });
  const checkpointVm = buildDashboardViewModel(checkpointSnap as never);
  const checkpointHtml = renderMonitor(
    checkpointVm,
    new URLSearchParams("view=needs-you&open=acme/service%23issue-55"),
    { liveConsole: true, hilEnabled: true },
  );
  assert.match(
    checkpointHtml,
    /id="entity-live-root"[^>]*data-item-number="55"[^>]*data-item-kind="issue"/u,
  );
  assert.match(
    checkpointHtml,
    /id="label-picker-trigger"[^>]*data-item-number="55"[^>]*data-item-kind="issue"/u,
  );

  const carriedGap = [
    { source: "Issues", reason: "Issue signals carried forward during GitHub API budget reserve" },
  ];
  assert.equal(issueCount({ openReadyIssues: 0, gaps: carriedGap } as never), "0 (cached)");
  assert.equal(issueCount({ openReadyIssues: 3, gaps: carriedGap } as never), "3 (cached)");
});
