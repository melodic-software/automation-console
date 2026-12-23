import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import {
  findBooleanLiteralComparisons,
  parseBaseRef,
  parsePorcelainPaths,
  resolveToolBinary,
  summarizeKnipFindings,
} from "../scripts/check-diff.ts";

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

test("resolveToolBinary checks local node_modules, falls back to linked worktree primary checkout, then PATH", () => {
  const mainRoot = path.resolve("/repo");
  const worktreeRoot = path.join(mainRoot, ".worktrees", "feature");
  const localBin = path.join(worktreeRoot, "node_modules", ".bin", "biome");
  const sharedBin = path.join(mainRoot, "node_modules", ".bin", "biome");

  assert.equal(
    resolveToolBinary("biome", {
      pkgRoot: worktreeRoot,
      gitCommonDir: path.join(mainRoot, ".git"),
      exists: (p) => p === localBin || p === sharedBin,
    }),
    localBin,
  );
  assert.equal(
    resolveToolBinary("biome", {
      pkgRoot: worktreeRoot,
      gitCommonDir: "../../.git",
      exists: (p) => p === sharedBin,
    }),
    sharedBin,
  );
  assert.equal(
    resolveToolBinary("biome", {
      pkgRoot: worktreeRoot,
      gitCommonDir: null,
      exists: () => false,
    }),
    "biome",
  );
});

test("findBooleanLiteralComparisons reports comparisons with a boolean literal and accepts comments", () => {
  const comparison = ["enabled", "true"].join(" === ");
  const source = [
    "// biome-ignore lint/style/noNonNullAssertion: the caller checked it",
    "const first = items[0]!;",
    `if (${comparison}) run();`,
    "",
  ].join("\n");
  assert.deepEqual(findBooleanLiteralComparisons("src/example.ts", source), [
    "src/example.ts:3 comparison with a boolean literal",
  ]);
});
