import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DOSSIER_COMMAND_EVENT_LABELS,
  type DossierBranchCandidate,
  type DossierCommand,
  type DossierEventLabel,
  type DossierTransitionResult,
  detectOrphanedDossierBranches,
  extractDossierBranch,
  type HandoffCheckpoint,
  normalizeWorkStatus,
  ORPHANED_DOSSIER_THRESHOLD_MS,
  type OrphanedDossierBranch,
  parseHandoffCheckpoint,
  transitionDossierStatus,
  type WorkStatus,
} from "./dossier-lifecycle.ts";

test("normalizeWorkStatus maps canonical and aliased Work status labels", () => {
  const status: WorkStatus | null = normalizeWorkStatus("Agent Ready");
  assert.equal(status, "agent-ready");
  assert.equal(normalizeWorkStatus("In_Progress"), "in-progress");
  assert.equal(normalizeWorkStatus("Needs Triage"), "triaging");
  assert.equal(normalizeWorkStatus("Needs You"), "needs-human");
  assert.equal(normalizeWorkStatus("in review"), "in-review");
  assert.equal(normalizeWorkStatus("Done"), "done");
  assert.equal(normalizeWorkStatus("unknown-value"), null);
  assert.equal(normalizeWorkStatus("constructor"), null);
  assert.equal(normalizeWorkStatus(null), null);
});

test("transitionDossierStatus enforces valid FSM transitions and emits command->event labels", () => {
  const cmd: DossierCommand = "start";
  const expectedLabel: DossierEventLabel = DOSSIER_COMMAND_EVENT_LABELS[cmd];
  assert.equal(expectedLabel, "work:started");

  const started = transitionDossierStatus("agent-ready", "start");
  assert.equal(started.ok, true);
  if (started.ok) {
    const val: DossierTransitionResult = started.value;
    assert.equal(val.nextStatus, "in-progress");
    assert.equal(val.eventLabel, "work:started");
  }

  const hil = transitionDossierStatus("in-progress", "request-human");
  assert.equal(hil.ok, true);
  if (hil.ok) {
    assert.equal(hil.value.nextStatus, "needs-human");
    assert.equal(hil.value.eventLabel, "work:needs-human");
  }

  const invalid = transitionDossierStatus("done", "start");
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.equal(invalid.error.code, "INVALID_DOSSIER_TRANSITION");
});

test("parseHandoffCheckpoint parses key=value and JSON *-handoff:v1 Async HIL markers", () => {
  const kvBody = [
    "Needs operator approval before merge.",
    '<!-- automation-handoff:v1 checkpoint_id="chk-42" phase="design-review" reason="Confirm schema change" requested_action="approve" branch="dossier/issue-42" linked_pr=108 updated_at="2026-12-24T01:00:00Z" -->',
  ].join("\n");
  const cp1: HandoffCheckpoint | null = parseHandoffCheckpoint(kvBody);
  assert.ok(cp1);
  assert.equal(cp1.version, "v1");
  assert.equal(cp1.kind, "automation-handoff");
  assert.equal(cp1.checkpointId, "chk-42");
  assert.equal(cp1.phase, "design-review");
  assert.equal(cp1.reason, "Confirm schema change");
  assert.equal(cp1.requestedAction, "approve");
  assert.equal(cp1.branch, "dossier/issue-42");
  assert.equal(cp1.linkedPrNumber, 108);

  const jsonBody =
    '<!-- workflow-handoff:v1 {"id":"cp-9","phase":"verify","branch":"dossier/issue-9","pr":19} -->';
  const cp2 = parseHandoffCheckpoint(jsonBody);
  assert.ok(cp2);
  assert.equal(cp2.checkpointId, "cp-9");
  assert.equal(cp2.branch, "dossier/issue-9");
  assert.equal(cp2.linkedPrNumber, 19);

  const camelKvBody =
    '<!-- automation-handoff:v1 checkpointId="chk-camel" requestedAction="merge" dossierBranch="dossier/camel-1" updatedAt="2026-12-24T03:00:00Z" linkedPrNumber=55 -->';
  const cpCamel = parseHandoffCheckpoint(camelKvBody);
  assert.ok(cpCamel);
  assert.equal(cpCamel.checkpointId, "chk-camel");
  assert.equal(cpCamel.requestedAction, "merge");
  assert.equal(cpCamel.branch, "dossier/camel-1");
  assert.equal(cpCamel.updatedAt, "2026-12-24T03:00:00Z");
  assert.equal(cpCamel.linkedPrNumber, 55);

  const hostileUnclosed = `${"<!-- ".repeat(10_000)}automation-handoff:v1`;
  assert.equal(parseHandoffCheckpoint(hostileUnclosed), null);
  const oversizedPayload = `<!-- automation-handoff:v1 reason="${"a".repeat(5000)}" -->`;
  assert.equal(parseHandoffCheckpoint(oversizedPayload), null);

  assert.equal(parseHandoffCheckpoint("regular issue body"), null);
  assert.equal(extractDossierBranch("Working on branch dossier/task-77 now."), "dossier/task-77");
  assert.equal(extractDossierBranch("Branch custom/task-5 ready", "custom/"), "custom/task-5");
});

test("detectOrphanedDossierBranches flags closed/missing dossier/* branches older than 24h", () => {
  assert.equal(ORPHANED_DOSSIER_THRESHOLD_MS, 24 * 60 * 60 * 1000);
  const candidates: readonly DossierBranchCandidate[] = [
    {
      repository: "acme/app",
      branch: "dossier/issue-10",
      issueNumber: 10,
      issueState: "closed",
      closedAt: "2026-12-22T00:00:00Z",
    },
    {
      repository: "acme/app",
      branch: "dossier/issue-11",
      issueNumber: 11,
      issueState: "closed",
      closedAt: "2026-12-23T12:00:00Z",
    },
    {
      repository: "acme/app",
      branch: "dossier/issue-12",
      issueNumber: 12,
      issueState: "open",
      closedAt: null,
    },
    {
      repository: "acme/app",
      branch: "feat/not-a-dossier",
      issueNumber: 13,
      issueState: "closed",
      closedAt: "2026-12-01T00:00:00Z",
    },
    {
      repository: "acme/app",
      branch: "dossier/orphan-missing",
      issueState: "missing",
      lastCommitAt: "2026-12-20T00:00:00Z",
    },
  ];

  const orphaned: readonly OrphanedDossierBranch[] = detectOrphanedDossierBranches(
    candidates,
    "2026-12-24T00:00:00Z",
  );
  assert.deepEqual(
    orphaned.map((o) => o.branch),
    ["dossier/issue-10", "dossier/orphan-missing"],
  );
  assert.equal(orphaned[0]?.issueNumber, 10);
});
