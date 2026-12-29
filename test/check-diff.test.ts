import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { type TestContext, test } from "node:test";

import {
  checkBareJsonParse,
  checkBooleanLiteralComparisons,
  collectChangedFiles,
  evaluateKnipRun,
  parseBaseRef,
  parsePorcelainPaths,
  resolveToolBinary,
  runBiomeCi,
  runProcess,
  summarizeKnipFindings,
} from "../scripts/check-diff.ts";
import { findSharedBiome } from "../scripts/shared-biome.ts";

test("parsePorcelainPaths reads unstaged, staged, renamed, untracked and specially named files", () => {
  const sample = [
    " M example.ts",
    "M  staged.ts",
    "R  src/new.ts",
    "src/old.ts",
    "?? test/new-suite.test.ts",
    "?? docs/caf\u00e9 notes -> draft.md",
    "",
  ].join("\0");
  assert.deepEqual(parsePorcelainPaths(sample), [
    "example.ts",
    "staged.ts",
    "src/new.ts",
    "test/new-suite.test.ts",
    "docs/caf\u00e9 notes -> draft.md",
  ]);
});

test("collectChangedFiles stops when git cannot compare with the base ref", () => {
  assert.throws(() => collectChangedFiles("no-such-ref"), /^Error: git diff .* failed: /u);
});

test("runProcess keeps an oversized report apart from a missing command", () => {
  const oversized = runProcess(process.execPath, [
    "-e",
    "process.stdout.write('x'.repeat(11 * 1024 * 1024))",
  ]);
  assert.equal(oversized.status, 1);
  assert.match(oversized.output, /ENOBUFS/u);
  assert.equal(runProcess("no-such-command-for-check-diff", []).status, 127);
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

function checkSource(
  t: TestContext,
  name: string,
  source: string,
  check = checkBooleanLiteralComparisons,
  config = JSON.stringify({ root: true }),
) {
  const root = mkdtempSync(path.join(tmpdir(), "check-diff-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, "biome.json"), config);
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), source);
  return check([name], root);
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

test("a Biome run without a report shows its output and how to repair it", (t) => {
  const result = checkSource(
    t,
    "example.ts",
    "export {};\n",
    checkBooleanLiteralComparisons,
    '{ "zq": 1 }',
  );
  assert.equal(result.status, "FAIL");
  assert.match(result.detail, /zq[\s\S]+\nRule: .+ Fix: .+ Not a fix: /u);
});

const JSON_PARSE_SOURCE = [
  "const text = process.argv[2] ?? '';",
  "JSON.parse(text);",
  "try { JSON.parse(text); } catch {}",
  "try { JSON.parse(text); } finally { text.trim(); }",
  "try { JSON.parse(text); } catch {} finally { text.trim(); }",
  "try { text.trim(); } catch { JSON.parse(text); }",
  "JSON.parse(text, (_key, value) => value);",
  "[text].map(JSON.parse);",
  "export function later() { try { return () => JSON.parse(text); } catch { return null; } }",
  "export const now = () => { try { return JSON.parse(text); } catch { return null; } };",
  "",
].join("\n");

test("checkBareJsonParse reports each JSON.parse whose error nothing catches in place", (t) => {
  const file = "src/example.ts";
  const result = checkSource(t, file, JSON_PARSE_SOURCE, checkBareJsonParse);
  assert.equal(result.status, "FAIL");
  const lines = result.detail.split("\n");
  assert.match(lines.pop() ?? "", /^Rule: .+ Fix: .+ Not a fix: /u);
  assert.deepEqual(
    lines,
    [2, 4, 6, 7, 8, 9].map(
      (line) => `${file}:${line} JSON.parse without a try and catch around it in the same function`,
    ),
  );
});

for (const file of ["src/slices/web-ui/client/example.ts", "src/example.test.ts"]) {
  test(`checkBareJsonParse leaves ${file} alone`, (t) => {
    assert.equal(checkSource(t, file, JSON_PARSE_SOURCE, checkBareJsonParse).status, "PASS");
  });
}

const KNIP_REPORT = JSON.stringify({
  issues: [{ file: "src/a.ts", exports: [{ name: "foo" }] }],
});
const KNIP_RUN = { status: 1, stdout: KNIP_REPORT, output: KNIP_REPORT };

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
  const steps = evaluateKnipRun(
    { status: 127, stdout: "", output: "knip not installed" },
    [],
    5,
    false,
  );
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

test("evaluateKnipRun reads the report beside a warning and fails without a report", () => {
  const warned = { status: 0, stdout: KNIP_REPORT, output: `${KNIP_REPORT}\nwarning: old cache` };
  assert.deepEqual(
    evaluateKnipRun(warned, ["src/a.ts"], 0, true).map((step) => step.status),
    ["FAIL", "FAIL"],
  );
  assert.deepEqual(evaluateKnipRun({ status: 0, stdout: "", output: "" }, [], 5, true), [
    { name: "knip", status: "FAIL", detail: "knip parse failed" },
  ]);
});

test("the Biome step passes when a change touches only schemas that Biome does not cover", () => {
  assert.equal(runBiomeCi(["schemas/console-profile.schema.json"]).status, "PASS");
});

test("STANDARDS_DIR names the checkout of the shared Biome where no commit hooks are installed", (t) => {
  const checkout = mkdtempSync(path.join(tmpdir(), "standards-"));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));
  const script = path.join(checkout, "components/biome/biome.sh");
  mkdirSync(path.dirname(script), { recursive: true });
  writeFileSync(script, "");
  assert.equal(findSharedBiome(tmpdir(), checkout), script);
});

test("the shared Biome comes from the checkout of the commit hooks, and its absence names the fix", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "shared-biome-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(runProcess("git", ["init", "--quiet"], root).status, 0);
  assert.throws(() => findSharedBiome(root, ""), /Fix: run `lefthook install`.*Not a fix: /u);

  const script = ".git/info/lefthook-remotes/standards-main/components/biome/biome.sh";
  mkdirSync(path.dirname(path.join(root, script)), { recursive: true });
  writeFileSync(path.join(root, script), "");
  assert.equal(findSharedBiome(root, ""), path.join(root, script));
});
