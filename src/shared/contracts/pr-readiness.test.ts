import assert from "node:assert/strict";
import { test } from "node:test";

import { parseGitHubPrSnapshot } from "./pr-readiness.ts";

function refsOf(payload: Record<string, unknown>) {
  const { headSha, baseRef } = parseGitHubPrSnapshot({ number: 1, ...payload });
  return { headSha, baseRef };
}

test("parseGitHubPrSnapshot takes the first string among flat, GraphQL and REST ref fields", () => {
  const rest = { head: { sha: " rest " }, base: { ref: "rest-base" } };
  const graphql = { ...rest, headRefOid: "graphql", baseRefName: "graphql-base" };

  assert.deepEqual(refsOf({ ...graphql, headSha: "flat", baseRef: "" }), {
    headSha: "flat",
    baseRef: "",
  });
  assert.deepEqual(refsOf({ ...graphql, headSha: 1, baseRef: null }), {
    headSha: "graphql",
    baseRef: "graphql-base",
  });
  assert.deepEqual(refsOf(rest), { headSha: "rest", baseRef: "rest-base" });
  assert.deepEqual(refsOf({ headSha: "flat", base: "x" }), { headSha: "flat", baseRef: "main" });
  assert.throws(() => refsOf({ ...rest, headSha: "" }), /requires headSha/u);
  assert.throws(() => refsOf({ head: { sha: 1 } }), /requires headSha/u);
});
