import assert from "node:assert/strict";
import { test } from "node:test";

import { matchRepoLocationPath } from "./client/terminal-fs-picker.js";

test("matchRepoLocationPath prefers exact org/repo match and rejects ambiguous basename fallback", () => {
  const locs = {
    repos: [
      { name: "automation-console", path: "/workspace/other/automation-console" },
      { name: "automation-console", path: "/workspace/acme/automation-console" },
      { name: "standards", path: "/workspace/acme/standards" },
    ],
    common: [{ label: "Workspace", path: "/workspace" }],
    recent: [],
  };
  assert.equal(
    matchRepoLocationPath(locs, "acme/automation-console"),
    "/workspace/acme/automation-console",
  );
  assert.equal(matchRepoLocationPath(locs, "automation-console"), "");
  assert.equal(matchRepoLocationPath(locs, "standards"), "/workspace/acme/standards");
  assert.equal(matchRepoLocationPath(locs, "unknown/repo"), "");
});
