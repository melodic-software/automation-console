import assert from "node:assert/strict";
import { test } from "node:test";

import { extractDossierBranch, parseHandoffCheckpoint } from "./dossier-lifecycle.ts";

test("parseHandoffCheckpoint reads key=value tokens from a payload that is broken JSON", () => {
  const body = "<!-- handoff:v1 {\"phase\": phase=review id='cp 1' -->";
  assert.deepEqual(parseHandoffCheckpoint(body), {
    version: "v1",
    kind: "handoff",
    checkpointId: "cp 1",
    phase: "review",
  });
  assert.deepEqual(parseHandoffCheckpoint(body), parseHandoffCheckpoint(body));
});

test("extractDossierBranch treats regex characters in the prefix as plain text", () => {
  assert.equal(extractDossierBranch("see a.b/one", "a.b/"), "a.b/one");
  assert.equal(extractDossierBranch("see axb/one", "a.b/"), null);
  assert.equal(extractDossierBranch("dossier/", "dossier/"), null);
  assert.equal(extractDossierBranch("(dossier/task-1.)"), "dossier/task-1");
});
