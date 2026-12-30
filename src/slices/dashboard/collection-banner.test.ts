import assert from "node:assert/strict";
import { test } from "node:test";

import { buildDashboardViewModel, renderMonitor } from "./index.ts";
import { makeBudgetReserveSnapshot } from "./test-budget-reserve-snapshot.ts";

test("reserve banner deduplicates budget-reserve Incomplete data warning and tints budget bar danger", () => {
  const vm = buildDashboardViewModel(makeBudgetReserveSnapshot() as never);
  const html = renderMonitor(vm, new URLSearchParams(), { liveConsole: true, hilEnabled: true });

  assert.match(html, /data-collection="budget-reserve"/u);
  assert.doesNotMatch(html, /Incomplete data/u);
  assert.match(html, /class="danger">38%<\/small>/u);
  assert.match(html, /class="rail-summary"/u);
  assert.match(html, /data-new-issue-trigger/u);
  assert.match(html, /data-browse-issues-trigger/u);
});
