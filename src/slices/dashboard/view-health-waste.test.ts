import assert from "node:assert/strict";
import { test } from "node:test";

import { buildDashboardViewModel, buildMonitorStylesheet, renderMonitor } from "./index.ts";
import { REPORT_LAYER_CSS } from "./styles/report.ts";
import { makeBudgetReserveSnapshot } from "./test-budget-reserve-snapshot.ts";

test("Fleet Matrix truncation, 390px mobile card layout, report headers, and mixed reserve gaps", () => {
  const css = buildMonitorStylesheet();
  assert.match(css, /\.matrix\.counts\s+thead\s+th\s*\{[^}]*white-space:\s*normal;/u);
  assert.match(css, /\.matrix\.counts\s+\.repo-cell\s+a\s*\{[^}]*text-overflow:\s*ellipsis;/u);
  assert.match(css, /\.table-shell\s*\{\s*overflow-x:\s*clip;/u);
  assert.match(css, /\.matrix\s*\{\s*display:\s*block;\s*width:\s*100%;\s*\}/u);
  assert.match(css, /\.matrix\s+tbody\s+td\.item-cell\s*\{[^}]*flex-direction:\s*column;/u);
  assert.match(css, /\.ac-issue-row-head\s*\{[^}]*flex-wrap:\s*nowrap;/u);
  assert.match(css, /\.ac-browse-controls\s*\{/u);

  assert.match(REPORT_LAYER_CSS, /\.report-doc\s+thead\s+th\s*\{[^}]*white-space:\s*normal;/u);

  const snap = makeBudgetReserveSnapshot({
    gaps: [
      {
        source: "Issues",
        reason: "Issue signals carried forward during GitHub API budget reserve",
      },
      { source: "Threads", reason: "Review threads unavailable · REST fallback" },
      { source: "Checks", reason: "Only 300 check runs observed" },
    ],
  });
  const vm = buildDashboardViewModel(snap as never);
  const html = renderMonitor(vm, new URLSearchParams("view=health-waste"), {
    liveConsole: true,
    hilEnabled: true,
  });
  assert.match(html, /title="acme\/service"/u);
  assert.match(html, /Main branch\u00a0↓/u);
  assert.match(html, /Partial data · service \(Only 300 check runs observed\)/u);
  assert.doesNotMatch(html, /Partial data · service \(Issue signals carried forward/u);
  assert.doesNotMatch(html, /Partial data · service \(Review threads unavailable/u);
});
