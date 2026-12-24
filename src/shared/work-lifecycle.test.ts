import assert from "node:assert/strict";
import { test } from "node:test";

import {
  normalizeWorkStatus,
  parseHandoffCheckpoint,
  transitionWorkStatus,
  WORK_COMMAND_EVENT_LABELS,
} from "./work-lifecycle.ts";

test("normalizeWorkStatus maps aliases to canonical WorkStatus values", () => {
  assert.equal(normalizeWorkStatus("agent-ready"), "agent-ready");
  assert.equal(normalizeWorkStatus("Needs Human"), "needs-human");
  assert.equal(normalizeWorkStatus("needs_triage"), "triaging");
  assert.equal(normalizeWorkStatus("in_review"), "in-review");
  assert.equal(normalizeWorkStatus("canceled"), "cancelled");
  assert.equal(normalizeWorkStatus("unknown-status"), null);
  assert.equal(normalizeWorkStatus(null), null);
});

test("transitionWorkStatus enforces valid FSM transitions and emits command->event labels", () => {
  assert.equal(WORK_COMMAND_EVENT_LABELS.start, "work:started");

  const started = transitionWorkStatus("agent-ready", "start");
  assert.equal(started.ok, true);
  if (started.ok) {
    assert.equal(started.value.nextStatus, "in-progress");
    assert.equal(started.value.eventLabel, "work:started");
  }

  const hil = transitionWorkStatus("in-progress", "request-human");
  assert.equal(hil.ok, true);
  if (hil.ok) {
    assert.equal(hil.value.nextStatus, "needs-human");
    assert.equal(hil.value.eventLabel, "work:needs-human");
  }

  const invalid = transitionWorkStatus("done", "start");
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.equal(invalid.error.code, "INVALID_WORK_TRANSITION");
  }
});

test("parseHandoffCheckpoint extracts key-value and JSON handoff envelopes", () => {
  const kvBody =
    'Summary\n<!-- automation-handoff:v1 checkpoint_id="chk-42" phase="design-review" reason="Confirm schema change" requested_action="approve" branch="feat/issue-42" linked_pr=108 updated_at="2026-12-24T01:00:00Z" -->';
  const cp1 = parseHandoffCheckpoint(kvBody);
  assert.ok(cp1);
  assert.equal(cp1.version, "v1");
  assert.equal(cp1.kind, "automation-handoff");
  assert.equal(cp1.checkpointId, "chk-42");
  assert.equal(cp1.phase, "design-review");
  assert.equal(cp1.reason, "Confirm schema change");
  assert.equal(cp1.requestedAction, "approve");
  assert.equal(cp1.branch, "feat/issue-42");
  assert.equal(cp1.linkedPrNumber, 108);

  const jsonBody =
    '<!-- workflow-handoff:v1 {"id":"cp-9","phase":"verify","branch":"feat/issue-9","pr":19} -->';
  const cp2 = parseHandoffCheckpoint(jsonBody);
  assert.ok(cp2);
  assert.equal(cp2.kind, "workflow-handoff");
  assert.equal(cp2.checkpointId, "cp-9");
  assert.equal(cp2.branch, "feat/issue-9");
  assert.equal(cp2.linkedPrNumber, 19);

  assert.equal(parseHandoffCheckpoint("No checkpoint here"), null);
});
