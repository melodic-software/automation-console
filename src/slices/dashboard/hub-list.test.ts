import assert from "node:assert/strict";
import { test } from "node:test";

import { computeFleetStatus } from "../status/index.ts";
import { buildDashboardViewModel, renderMonitorFragment } from "./index.ts";

const observedAt = "2026-12-24T08:00:00Z";
const prs = Array.from({ length: 12 }, (_, i) => ({
  number: 201 + i,
  headSha: "abcdef0123456789abcdef0123456789abcdef01",
  baseRef: "main",
  state: "OPEN" as const,
  isDraft: false,
  mergeable: "CONFLICTING" as const,
  reviewDecision: "APPROVED" as const,
  checks: [],
  unresolvedThreads: [],
  hadPreviousPassingCi: false,
  ownerGatePending: false,
}));
const status = computeFleetStatus(
  [{ owner: "acme", repo: "web", observedAt, openReadyIssues: 0, activeWipSlots: 1, prs }],
  { observedAt },
);
const vm = buildDashboardViewModel({ status }, { generatedAt: observedAt });
const incidents = (query: string): string =>
  renderMonitorFragment(vm, new URLSearchParams(`view=incidents&size=10&${query}`)).html;
const rowCount = (html: string): number => html.split("data-row-id=").length - 1;

test("incidents list pages its rows and clamps a page past the end", () => {
  const first = incidents("page=1");
  assert.equal(rowCount(first), 10);
  assert.match(first, /Showing 1–10 of 12<.*Page 1 of 2<.*>Next</u);
  assert.doesNotMatch(first, />Previous</u);

  const clamped = incidents("page=9");
  assert.equal(rowCount(clamped), 2);
  assert.match(clamped, /Showing 11–12 of 12<.*>Previous<.*Page 2 of 2</u);
});

test("incidents facet groups select the kinds that their counts sum", () => {
  assert.match(incidents("filter=pr-blockers"), /of 12</u);
  assert.match(incidents("filter=critical"), /No incidents match these filters/u);
  assert.match(incidents("filter=unknown-facet"), /aria-current="true">All active </u);
});
