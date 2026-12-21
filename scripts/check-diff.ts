#!/usr/bin/env node
/**
 * Fast local CI parity gate: checks changed/untracked files with Biome CI,
 * diff-scoped Biome complexity, diff-scoped Knip unused exports, strict boolean/comment
 * hygiene, workflow comment rules, and repo-wide static-analysis ratchets.
 */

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

const BIOME_BIN = resolveToolBinary("biome");
const LOCAL_KNIP_BIN = resolveToolBinary("knip");
const BOOL_LITERAL_RE = /[!=]==\s*(?:true|false)\b|\b(?:true|false)\s*[!=]==/u;
const NARRATIVE_COMMENT_RE = /^\s*\/\/(?!\/)/u;
const WORKFLOW_COMMENT_RE = /^\s*#/u;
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

interface KnipPayload {
  readonly files?: readonly string[];
  readonly issues?: ReadonlyArray<Record<string, unknown>>;
}

function runProcess(cmd: string, args: readonly string[]): { status: number; output: string } {
  const res = spawnSync(cmd, args, {
    cwd: PKG_ROOT,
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

function runBiomeCi(files: readonly string[]): CheckStepResult {
  const targets = files.filter((f) => /\.(?:ts|mjs|js|json)$/u.test(f));
  if (targets.length === 0) {
    return { name: "biome-ci", status: "PASS", detail: "no changed code/json" };
  }
  const res = runProcess(BIOME_BIN, [
    "ci",
    "--config-path=biome.json",
    "--error-on-warnings",
    ...targets,
  ]);
  return {
    name: "biome-ci",
    status: res.status === 0 ? "PASS" : "FAIL",
    detail: res.status === 0 ? `${targets.length} file(s) clean` : res.output.trim(),
  };
}

function runBiomeComplexityDiff(files: readonly string[]): CheckStepResult {
  const targets = files.filter((f) => /\.(?:ts|mjs|js)$/u.test(f));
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

function runBiomeComplexityRatchet(maxFindings: number | undefined): CheckStepResult {
  const res = runProcess(BIOME_BIN, [
    "lint",
    "--config-path=.github/standards/biome/biome-complexity.json",
    "--reporter=json",
    "--max-diagnostics=500",
    "bin",
    "scripts",
    "src",
    "test",
  ]);
  const match = /\{[\s\S]*\}/u.exec(res.output);
  if (!match) {
    return { name: "biome-complexity-ratchet", status: "FAIL", detail: res.output.trim() };
  }
  const parsed = JSON.parse(match[0]) as { readonly summary?: { readonly errors?: number } };
  const count = parsed.summary?.errors ?? 0;
  const limit = maxFindings ?? 0;
  const ok = maxFindings === undefined ? count === 0 : count <= limit;
  return {
    name: "biome-complexity-ratchet",
    status: ok ? "PASS" : "FAIL",
    detail: `${count} findings (ratchet <= ${limit})`,
  };
}

function scanJsTsLines(rel: string, lines: readonly string[], findings: string[]): void {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (BOOL_LITERAL_RE.test(line)) findings.push(`${rel}:${i + 1} strict boolean comparison`);
    if (NARRATIVE_COMMENT_RE.test(line)) findings.push(`${rel}:${i + 1} narrative // comment`);
  }
}

function scanWorkflowLines(rel: string, lines: readonly string[], findings: string[]): void {
  for (let i = 0; i < lines.length; i += 1) {
    if (WORKFLOW_COMMENT_RE.test(lines[i] ?? "")) {
      findings.push(`${rel}:${i + 1} workflow # comment`);
    }
  }
}

function scanCodeStylePatterns(files: readonly string[]): CheckStepResult {
  const findings: string[] = [];
  for (const rel of files) {
    if (!isRegularFile(rel)) continue;
    const lines = readFileSync(path.join(PKG_ROOT, rel), "utf8").split("\n");
    if (/\.(?:ts|mjs|js)$/u.test(rel)) scanJsTsLines(rel, lines, findings);
    else if (/^\.github\/workflows\/.*\.ya?ml$/u.test(rel)) scanWorkflowLines(rel, lines, findings);
  }
  return {
    name: "style-rules",
    status: findings.length === 0 ? "PASS" : "FAIL",
    detail: findings.length === 0 ? "0 violations" : findings.join("\n"),
  };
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

function runKnipCommand(): { status: number; output: string } {
  if (LOCAL_KNIP_BIN !== "knip" && existsSync(LOCAL_KNIP_BIN)) {
    return runProcess(LOCAL_KNIP_BIN, ["--reporter", "json"]);
  }
  const pathRes = runProcess("knip", ["--reporter", "json"]);
  if (pathRes.status !== 127) return pathRes;
  const npxRes = runProcess("npx", ["--no-install", "knip", "--reporter", "json"]);
  if (npxRes.status === 0 || /^\s*\{/u.test(npxRes.output)) return npxRes;
  return { status: 127, output: "knip not installed locally or in PATH" };
}

function runKnipChecks(
  files: readonly string[],
  maxFindings: number | undefined,
): readonly CheckStepResult[] {
  const res = runKnipCommand();
  if (res.status === 127) {
    return [{ name: "knip", status: "SKIP", detail: res.output }];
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
  const changedSet = new Set(files.filter((f) => /\.(?:ts|mjs|js)$/u.test(f)));
  const { total, diffHits } = summarizeKnipFindings(parsed, changedSet);
  const limit = maxFindings ?? 0;
  const ratchetOk = maxFindings === undefined ? total === 0 : total <= limit;
  return [
    {
      name: "knip-diff",
      status: diffHits.length === 0 ? "PASS" : "FAIL",
      detail: diffHits.length === 0 ? "0 unused in changed files" : diffHits.join(", "),
    },
    {
      name: "knip-ratchet",
      status: ratchetOk ? "PASS" : "FAIL",
      detail: `${total} findings (ratchet <= ${limit})`,
    },
  ];
}

function main(): void {
  const changed = collectChangedFiles(parseBaseRef(process.argv.slice(2)));
  const ratchets = readRatchets();
  const results: CheckStepResult[] = [
    runBiomeCi(changed),
    runBiomeComplexityDiff(changed),
    runBiomeComplexityRatchet(ratchets.tools?.biome?.maxFindings),
    scanCodeStylePatterns(changed),
    ...runKnipChecks(changed, ratchets.tools?.knip?.maxFindings),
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
