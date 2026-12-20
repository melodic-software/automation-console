import assert from "node:assert/strict";
import { test } from "node:test";

import { parseBaseRef, parsePorcelainPaths, summarizeKnipFindings } from "../scripts/check-diff.ts";

test("parsePorcelainPaths preserves leading space on unstaged edits, handles renames and untracked files", () => {
  const sample = [
    " M example.ts",
    "M  staged.ts",
    "R  src/old.ts -> src/new.ts",
    "?? test/new-suite.test.ts",
    "",
  ].join("\n");
  assert.deepEqual(parsePorcelainPaths(sample), [
    "example.ts",
    "staged.ts",
    "src/new.ts",
    "test/new-suite.test.ts",
  ]);
});

test("parseBaseRef parses --base <ref> and --base=<ref> and returns null when absent", () => {
  assert.equal(parseBaseRef([]), null);
  assert.equal(parseBaseRef(["--base", "origin/main"]), "origin/main");
  assert.equal(parseBaseRef(["--base=HEAD"]), "HEAD");
  assert.equal(parseBaseRef(["--base="]), null);
});

test("summarizeKnipFindings counts total findings and filters diffHits to changed files", () => {
  const result = summarizeKnipFindings(
    {
      files: ["src/unused.ts", "src/other.ts"],
      issues: [
        { file: "src/changed.ts", exports: [{ name: "foo" }], types: [{ name: "Bar" }] },
        { file: "src/untouched.ts", exports: [{ name: "baz" }] },
      ],
    },
    new Set(["src/unused.ts", "src/changed.ts"]),
  );
  assert.equal(result.total, 5);
  assert.deepEqual(result.diffHits, ["src/unused.ts (unused file)", "src/changed.ts (2 unused)"]);
});
