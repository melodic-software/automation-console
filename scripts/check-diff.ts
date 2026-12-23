#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const PKG_ROOT = path.resolve(import.meta.dirname, "..");
const RATCHETS_PATH = path.join(PKG_ROOT, ".github", "static-analysis-ratchets.json");

function readGitCommonDir(cwd: string): string | null {
  const res = spawnSync("git", ["rev-parse", "--git-common-dir"], {
    cwd,
    encoding: "utf8",
  });
  if (res.error || res.status !== 0) return null;
  const trimmed = (res.stdout ?? "").trim();
  return trimmed || null;
}

/**
 * Resolve a local dev binary across the active package root, the primary checkout behind
 * a linked git worktree (`--git-common-dir`), and finally `PATH`.
 */
export function resolveToolBinary(
  binName: string,
  options: {
    readonly pkgRoot?: string;
    readonly gitCommonDir?: string | null;
    readonly exists?: (candidate: string) => boolean;
  } = {},
): string {
  const pkgRoot = options.pkgRoot ?? PKG_ROOT;
  const exists = options.exists ?? existsSync;
  const localBin = path.join(pkgRoot, "node_modules", ".bin", binName);
  if (exists(localBin)) return localBin;
  const commonDir =
    options.gitCommonDir === undefined ? readGitCommonDir(pkgRoot) : options.gitCommonDir;
  if (commonDir) {
    const resolvedCommon = path.resolve(pkgRoot, commonDir);
    if (path.basename(resolvedCommon) === ".git") {
      const sharedBin = path.join(path.dirname(resolvedCommon), "node_modules", ".bin", binName);
      if (exists(sharedBin)) return sharedBin;
    }
  }
  return binName;
}

const SOURCE_ROOTS = ["bin", "scripts", "src", "test"];
const BIOME_BIN = resolveToolBinary("biome");
const LOCAL_KNIP_BIN = resolveToolBinary("knip");
const BOOLEAN_LITERAL_PATTERN =
  "or { `$left === true`, `$left === false`, `$left !== true`, `$left !== false`, `true === $right`, `false === $right`, `true !== $right`, `false !== $right` }";
const BOOLEAN_LITERAL_REMEDY =
  "Fix: use the value or its negation as the condition, and narrow it to a boolean first if it can be anything else. Not a fix: an ignore comment, or Boolean(value) compared with a literal.";
const BIOME_RATCHET_REMEDY =
  "Rule: the whole repository stays at or under tools.biome.maxFindings in .github/static-analysis-ratchets.json. Fix: run `npm run lint:complexity` to list the findings, then split or simplify the functions this change made too complex. Not a fix: raising maxFindings, or an ignore comment.";
const KNIP_DIFF_REMEDY =
  "Rule: a changed file has no unused file, export or type. Fix: run `npm run deadcode` to list the names, then delete the unused code, or only its `export` when the same file still uses it. Not a fix: an ignore in knip.json, or an import that only a test needs.";
const KNIP_RATCHET_REMEDY =
  "Rule: the whole repository stays at or under tools.knip.maxFindings in .github/static-analysis-ratchets.json. Fix: run `npm run deadcode` to list the findings, then delete the unused code or package this change added. Not a fix: raising maxFindings, or an ignore in knip.json.";
const KNIP_NEEDS_PACKAGES =
  "node_modules is missing, so knip reports used packages as unused. Rule: knip runs with the locked packages installed. Fix: run `npm ci --ignore-scripts`, then repeat the check. Not a fix: raising maxFindings, or an ignore in knip.json.";
const KNIP_KEYS = [
  "exports",
  "types",
  "dependencies",
  "devDependencies",
  "binaries",
  "unresolved",
] as const;

interface CheckStepResult {
  readonly name: string;
  readonly status: "PASS" | "FAIL" | "SKIP";
  readonly detail: string;
}

interface StaticAnalysisRatchets {
  readonly tools?: {
    readonly biome?: { readonly maxFindings?: number };
    readonly knip?: { readonly maxFindings?: number };
  };
}

interface ProcessResult {
  readonly status: number;
  readonly output: string;
}

interface BiomeReport {
  readonly summary?: { readonly errors?: number };
  readonly diagnostics?: ReadonlyArray<{
    readonly location?: { readonly path?: string; readonly start?: { readonly line?: number } };
  }>;
}

interface KnipPayload {
  readonly files?: readonly string[];
  readonly issues?: ReadonlyArray<Record<string, unknown>>;
}

function runProcess(cmd: string, args: readonly string[], cwd = PKG_ROOT): ProcessResult {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  if (res.error) return { status: 127, output: res.error.message };
  return { status: res.status ?? 1, output: `${res.stdout ?? ""}${res.stderr ?? ""}`.trimEnd() };
}

/** Parse optional `--base <ref>` or `--base=<ref>` CLI flag. */
export function parseBaseRef(argv: readonly string[]): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--base" && argv[i + 1]) return argv[i + 1] ?? null;
    if (arg.startsWith("--base=")) return arg.slice("--base=".length) || null;
  }
  return null;
}

/** Parse `git status --porcelain` lines preserving leading status-column spaces. */
export function parsePorcelainPaths(raw: string): string[] {
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/u)) {
    if (line.length < 4) continue;
    const entry = line.slice(3).trim();
    const target = entry.includes(" -> ") ? (entry.split(" -> ").pop() ?? "") : entry;
    if (target) out.push(target);
  }
  return out;
}

function readRatchets(): StaticAnalysisRatchets {
  if (!existsSync(RATCHETS_PATH)) return {};
  return JSON.parse(readFileSync(RATCHETS_PATH, "utf8")) as StaticAnalysisRatchets;
}

function isRegularFile(rel: string): boolean {
  const full = path.join(PKG_ROOT, rel);
  try {
    return existsSync(full) && statSync(full).isFile();
  } catch {
    return false;
  }
}

function collectChangedFiles(explicitBase: string | null): string[] {
  const files = new Set<string>();
  const baseRef =
    explicitBase ??
    (runProcess("git", ["rev-parse", "--verify", "origin/main"]).status === 0
      ? "origin/main"
      : "HEAD");
  const diffRange = baseRef === "HEAD" ? "HEAD" : `${baseRef}...HEAD`;
  const diffOut = runProcess("git", ["diff", "--name-only", "--diff-filter=ACMRTUXB", diffRange]);
  for (const line of diffOut.output.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed) files.add(trimmed);
  }
  for (const target of parsePorcelainPaths(
    runProcess("git", ["status", "--porcelain", "-uall"]).output,
  )) {
    files.add(target);
  }
  return [...files]
    .filter((f) => !f.startsWith("node_modules/") && !f.startsWith(".tmp") && isRegularFile(f))
    .sort((a, b) => a.localeCompare(b));
}

function parseBiomeReport(output: string): BiomeReport | null {
  const match = /\{[\s\S]*\}/u.exec(output);
  return match ? (JSON.parse(match[0]) as BiomeReport) : null;
}

function isCodeFile(file: string): boolean {
  return /\.(?:ts|mjs|js)$/u.test(file);
}

export function runBiomeCi(files: readonly string[]): CheckStepResult {
  const targets = files.filter((f) => /\.(?:ts|mjs|js|json)$/u.test(f));
  if (targets.length === 0) {
    return { name: "biome-ci", status: "PASS", detail: "no changed code/json" };
  }
  const res = runProcess(BIOME_BIN, [
    "ci",
    "--config-path=biome.json",
    "--error-on-warnings",
    "--no-errors-on-unmatched",
    ...targets,
  ]);
  return {
    name: "biome-ci",
    status: res.status === 0 ? "PASS" : "FAIL",
    detail: res.status === 0 ? `${targets.length} file(s) clean` : res.output.trim(),
  };
}

export function selectComplexityTargets(files: readonly string[]): readonly string[] {
  return files.filter(
    (file) => isCodeFile(file) && SOURCE_ROOTS.some((root) => file.startsWith(`${root}/`)),
  );
}

function runBiomeComplexityDiff(files: readonly string[]): CheckStepResult {
  const targets = selectComplexityTargets(files);
  if (targets.length === 0) {
    return { name: "biome-complexity-diff", status: "PASS", detail: "no changed code files" };
  }
  const res = runProcess(BIOME_BIN, [
    "lint",
    "--config-path=.github/standards/biome/biome-complexity.json",
    ...targets,
  ]);
  return {
    name: "biome-complexity-diff",
    status: res.status === 0 ? "PASS" : "FAIL",
    detail: res.status === 0 ? `${targets.length} changed file(s) clean` : res.output.trim(),
  };
}

function ratchetStep(name: string, count: number, limit: number, remedy: string): CheckStepResult {
  const summary = `${count} findings (ratchet <= ${limit})`;
  return count <= limit
    ? { name, status: "PASS", detail: summary }
    : { name, status: "FAIL", detail: `${summary}\n${remedy}` };
}

function runBiomeComplexityRatchet(maxFindings: number | undefined): CheckStepResult {
  const res = runProcess(BIOME_BIN, [
    "lint",
    "--config-path=.github/standards/biome/biome-complexity.json",
    "--reporter=json",
    "--max-diagnostics=500",
    ...SOURCE_ROOTS,
  ]);
  const parsed = parseBiomeReport(res.output);
  if (!parsed) {
    return { name: "biome-complexity-ratchet", status: "FAIL", detail: res.output.trim() };
  }
  return ratchetStep(
    "biome-complexity-ratchet",
    parsed.summary?.errors ?? 0,
    maxFindings ?? 0,
    BIOME_RATCHET_REMEDY,
  );
}

export function checkBooleanLiteralComparisons(
  files: readonly string[],
  root = PKG_ROOT,
): CheckStepResult {
  const name = "style-rules";
  const targets = files.filter(isCodeFile);
  if (targets.length === 0) return { name, status: "PASS", detail: "no changed code files" };
  const res = runProcess(
    BIOME_BIN,
    [
      "search",
      "--config-path=biome.json",
      "--reporter=json",
      "--max-diagnostics=none",
      "--no-errors-on-unmatched",
      BOOLEAN_LITERAL_PATTERN,
      ...targets,
    ],
    root,
  );
  const report = parseBiomeReport(res.output);
  if (res.status !== 0 || !report) return { name, status: "FAIL", detail: res.output.trim() };
  const findings = (report.diagnostics ?? []).map(
    ({ location }) =>
      `${location?.path}:${location?.start?.line} comparison with a boolean literal`,
  );
  return findings.length === 0
    ? { name, status: "PASS", detail: "0 violations" }
    : { name, status: "FAIL", detail: [...findings, BOOLEAN_LITERAL_REMEDY].join("\n") };
}

function countIssueEntries(issue: Record<string, unknown>): number {
  let count = 0;
  for (const key of KNIP_KEYS) {
    const list = issue[key];
    if (Array.isArray(list)) count += list.length;
  }
  return count;
}

/** Count total Knip findings and report any unused files/exports inside `changedSet`. */
export function summarizeKnipFindings(
  parsed: KnipPayload,
  changedSet: ReadonlySet<string>,
): { readonly total: number; readonly diffHits: readonly string[] } {
  const diffHits: string[] = [];
  for (const unusedFile of parsed.files ?? []) {
    if (changedSet.has(unusedFile)) diffHits.push(`${unusedFile} (unused file)`);
  }
  let total = parsed.files?.length ?? 0;
  for (const issue of parsed.issues ?? []) {
    const count = countIssueEntries(issue);
    total += count;
    const file = typeof issue.file === "string" ? issue.file : "";
    if (count > 0 && changedSet.has(file)) diffHits.push(`${file} (${count} unused)`);
  }
  return { total, diffHits };
}

function runKnipCommand(): ProcessResult {
  if (LOCAL_KNIP_BIN !== "knip") {
    return runProcess(LOCAL_KNIP_BIN, ["--reporter", "json"]);
  }
  const pathRes = runProcess("knip", ["--reporter", "json"]);
  if (pathRes.status !== 127) return pathRes;
  const npxRes = runProcess("npx", ["--no-install", "knip", "--reporter", "json"]);
  if (npxRes.status === 0 || /^\s*\{/u.test(npxRes.output)) return npxRes;
  return { status: 127, output: "knip not installed locally or in PATH" };
}

export function evaluateKnipRun(
  res: ProcessResult,
  files: readonly string[],
  maxFindings: number | undefined,
  packagesInstalled: boolean,
): readonly CheckStepResult[] {
  if (res.status === 127) {
    return [{ name: "knip", status: "SKIP", detail: res.output }];
  }
  if (!packagesInstalled) {
    return [{ name: "knip", status: "FAIL", detail: KNIP_NEEDS_PACKAGES }];
  }
  let parsed: KnipPayload;
  try {
    parsed = JSON.parse(res.output) as KnipPayload;
  } catch {
    return [
      {
        name: "knip",
        status: res.status === 0 ? "PASS" : "FAIL",
        detail: res.output.trim() || "knip parse failed",
      },
    ];
  }
  const changedSet = new Set(files.filter(isCodeFile));
  const { total, diffHits } = summarizeKnipFindings(parsed, changedSet);
  return [
    {
      name: "knip-diff",
      status: diffHits.length === 0 ? "PASS" : "FAIL",
      detail:
        diffHits.length === 0
          ? "0 unused in changed files"
          : `${diffHits.join(", ")}\n${KNIP_DIFF_REMEDY}`,
    },
    ratchetStep("knip-ratchet", total, maxFindings ?? 0, KNIP_RATCHET_REMEDY),
  ];
}

function main(): void {
  const changed = collectChangedFiles(parseBaseRef(process.argv.slice(2)));
  const ratchets = readRatchets();
  const results: CheckStepResult[] = [
    runBiomeCi(changed),
    runBiomeComplexityDiff(changed),
    runBiomeComplexityRatchet(ratchets.tools?.biome?.maxFindings),
    checkBooleanLiteralComparisons(changed),
    ...evaluateKnipRun(
      runKnipCommand(),
      changed,
      ratchets.tools?.knip?.maxFindings,
      existsSync(path.join(PKG_ROOT, "node_modules")),
    ),
  ];
  let allOk = true;
  for (const step of results) {
    process.stdout.write(`[${step.status}] ${step.name}: ${step.detail}\n`);
    if (step.status === "FAIL") allOk = false;
  }
  process.exitCode = allOk ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
