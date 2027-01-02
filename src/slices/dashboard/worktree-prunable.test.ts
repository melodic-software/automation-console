import assert from "node:assert/strict";
import test from "node:test";

import type { WorktreeAuditEntry, WorktreeAuditReport } from "../../shared/types.ts";
import { WORKTREES_NOT_READ } from "../../shared/worktree-reasons.ts";
import { buildDashboardViewModel } from "./dashboard-model.ts";
import { worktreesListing } from "./diagnostics-listings.ts";
import { parseQuery } from "./query.ts";
import { renderWorktreesSection } from "./section-renderers.ts";

const observedAt = "2026-12-05T12:00:00Z";

function makeEntry(fields: Partial<WorktreeAuditEntry>): WorktreeAuditEntry {
  return {
    path: "/wt/entry",
    branch: "feat/x",
    headSha: "a".repeat(40),
    dirty: false,
    detached: false,
    locked: false,
    prunable: false,
    stale: false,
    reasons: [],
    ...fields,
  };
}

const unreadActivity = makeEntry({
  path: "/wt/a-missing",
  reasons: ["last activity not fully read: git -C /wt/a-missing log failed: prunable"],
});
const detached = makeEntry({ path: "/wt/b-detached", detached: true, reasons: ["detached HEAD"] });
const stale = makeEntry({ path: "/wt/c-stale", stale: true, reasons: ["stale (>=7d or missing)"] });
const gone = makeEntry({
  path: "/wt/d-gone",
  prunable: true,
  stale: true,
  reasons: ["missing or prunable worktree directory", "stale (>=7d or missing)"],
});
const unreadRepo = makeEntry({
  path: "/wt/e-missing",
  statusChecked: false,
  reasons: [`${WORKTREES_NOT_READ}: git -C /wt/e-missing failed: prunable`],
});

const report: WorktreeAuditReport = {
  schemaVersion: 1,
  observedAt,
  readOnly: true,
  totalWorktrees: 5,
  dirtyCount: 0,
  staleCount: 2,
  lockedCount: 0,
  entries: [unreadActivity, detached, stale, gone, unreadRepo],
};

test("the worktree listing flags only a prunable worktree as prunable, whatever the reasons say", () => {
  const vm = buildDashboardViewModel({ worktrees: report }, { generatedAt: observedAt });
  const query = parseQuery(new URLSearchParams("view=diagnostics&tab=worktrees"));
  const states = worktreesListing(vm, query).rows.map(({ id, fields }) => [id, fields.State]);
  assert.deepEqual(states, [
    [unreadActivity.path, "Clean"],
    [detached.path, "Detached"],
    [stale.path, "Stale"],
    [gone.path, "Prunable, Stale"],
    [unreadRepo.path, "Unchecked"],
  ]);
});

test("the worktree section ranks only a prunable worktree as prunable, whatever the reasons say", () => {
  const html = renderWorktreesSection(report, null);
  const order = [...html.matchAll(/<th scope="row"><code>([^<]+)</gu)].map((match) => match[1]);
  assert.deepEqual(
    order,
    [unreadRepo, gone, stale, detached, unreadActivity].map((entry) => entry.path),
  );
});
