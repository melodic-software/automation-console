import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

import {
  checkBooleanLiteralComparisons,
  evaluateKnipRun,
  parseBaseRef,
  parsePorcelainPaths,
  resolveToolBinary,
  runBiomeCi,
  selectComplexityTargets,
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

function checkSource(t: TestContext, name: string, source: string) {
  const root = mkdtempSync(path.join(tmpdir(), "check-diff-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, "biome.json"), JSON.stringify({ root: true }));
  writeFileSync(path.join(root, name), source);
  return checkBooleanLiteralComparisons([name], root);
}

for (const name of ["example.ts", "example.js"]) {
  test(`checkBooleanLiteralComparisons reports each comparison in ${name} with its remedy`, (t) => {
    const source = [
      "export const a = enabled === true;",
      "export const b = false !== enabled;",
      "export const c = !(enabled !== true);",
      "",
    ].join("\n");
    const result = checkSource(t, name, source);
    assert.equal(result.status, "FAIL");
    const [first, second, third, remedy, ...rest] = result.detail.split("\n");
    assert.deepEqual(
      [first, second, third],
      [1, 2, 3].map((line) => `${name}:${line} comparison with a boolean literal`),
    );
    assert.match(remedy ?? "", /Fix: .*Not a fix: /u);
    assert.deepEqual(rest, []);
  });
}

test("checkBooleanLiteralComparisons ignores comments, strings and regular expressions", (t) => {
  const source = [
    "// biome-ignore lint/style/noNonNullAssertion: the caller checked it",
    "export const first = items[0]!;",
    "/** Passes when `ready === true`. */",
    'export const text = "a === true";',
    "export const template = `b !== false`;",
    "export const pattern = /=== true/u;",
    "",
  ].join("\n");
  assert.equal(checkSource(t, "example.ts", source).status, "PASS");
});

const KNIP_RUN = {
  status: 1,
  output: JSON.stringify({ issues: [{ file: "src/a.ts", exports: [{ name: "foo" }] }] }),
};

test("evaluateKnipRun asks for the installed packages instead of counting false findings", () => {
  const [step, ...rest] = evaluateKnipRun(KNIP_RUN, [], 5, false);
  assert.equal(step?.status, "FAIL");
  assert.match(
    step?.detail ?? "",
    /node_modules is missing.*npm ci --ignore-scripts.*Not a fix: /u,
  );
  assert.deepEqual(rest, []);
});

test("evaluateKnipRun skips when knip is not available", () => {
  const steps = evaluateKnipRun({ status: 127, output: "knip not installed" }, [], 5, false);
  assert.deepEqual(steps, [{ name: "knip", status: "SKIP", detail: "knip not installed" }]);
});

test("evaluateKnipRun holds the ceiling and explains each failure", () => {
  assert.deepEqual(
    evaluateKnipRun(KNIP_RUN, [], 1, true).map((step) => step.status),
    ["PASS", "PASS"],
  );
  const failed = evaluateKnipRun(KNIP_RUN, ["src/a.ts"], undefined, true);
  assert.deepEqual(
    failed.map((step) => step.status),
    ["FAIL", "FAIL"],
  );
  for (const step of failed) assert.match(step.detail, /Rule: .*Fix: .*Not a fix: /u);
});

test("the changed-file complexity check covers every source root and no generated copy", () => {
  assert.deepEqual(
    selectComplexityTargets([
      "bin/cli.mjs",
      "docs/notes.md",
      "scripts/tool.ts",
      "src/main.ts",
      "test/main.test.ts",
      "schemas/automation-config-resolver/shared/kernel/index.js",
    ]),
    ["bin/cli.mjs", "scripts/tool.ts", "src/main.ts", "test/main.test.ts"],
  );
});

test("the Biome step passes when a contract sync changed only files that Biome does not cover", () => {
  assert.equal(runBiomeCi(["schemas/v1/automation.schema.json"]).status, "PASS");
});
