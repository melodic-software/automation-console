#!/usr/bin/env node
/**
 * Sync and parity-check vendored `schemas/v1/*.schema.json` against an explicit
 * upstream `--source <dir>` (for example a `ci-workflows` checkout).
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

export interface SyncSchemasResult {
  readonly ok: boolean;
  readonly mode: "check" | "sync";
  readonly sourceDir: string;
  readonly targetDir: string;
  readonly synced: readonly string[];
  readonly removed: readonly string[];
  readonly drifted: readonly string[];
  readonly unchanged: readonly string[];
}

interface ParsedCliOptions {
  readonly mode: "check" | "sync" | "help";
  readonly sourceDir?: string | undefined;
}

const HELP_TEXT =
  "Usage: node scripts/sync-schemas.ts (--check | --sync) --source <dir>\n\n" +
  "Pass --source pointing to an upstream ci-workflows checkout or its schemas/v1 directory.\n";

function listSchemaFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".schema.json"))
    .map((entry) => entry.name)
    .sort();
}

function resolveSchemaSourceDir(sourceInput: string | undefined): string {
  if (!sourceInput) {
    throw new Error(
      "Missing required --source <dir>. Point --source to a ci-workflows checkout or its schemas/v1 directory.",
    );
  }
  const resolved = path.resolve(sourceInput);
  const nested = path.join(resolved, "schemas", "v1");
  return existsSync(path.join(nested, "automation.schema.json")) ? nested : resolved;
}

function syncSourceSchemaFiles(
  sourceFiles: readonly string[],
  sourceDir: string,
  targetDir: string,
  mode: "check" | "sync",
): { synced: string[]; drifted: string[]; unchanged: string[] } {
  const synced: string[] = [];
  const drifted: string[] = [];
  const unchanged: string[] = [];
  for (const name of sourceFiles) {
    const srcContent = readFileSync(path.join(sourceDir, name), "utf8");
    const dstPath = path.join(targetDir, name);
    const dstContent = existsSync(dstPath) ? readFileSync(dstPath, "utf8") : null;
    if (dstContent === srcContent) {
      unchanged.push(name);
    } else if (mode === "sync") {
      writeFileSync(dstPath, srcContent, "utf8");
      synced.push(name);
    } else {
      drifted.push(name);
    }
  }
  return { synced, drifted, unchanged };
}

/**
 * Compare or synchronize `*.schema.json` files between an explicit upstream
 * `sourceDir` and this package's vendored `schemas/v1/`.
 */
export function runSchemaSync(options: {
  readonly mode: "check" | "sync";
  readonly packageRoot?: string | undefined;
  readonly sourceDir?: string | undefined;
}): SyncSchemasResult {
  const pkgRoot = path.resolve(options.packageRoot ?? path.resolve(import.meta.dirname, ".."));
  const sourceDir = resolveSchemaSourceDir(options.sourceDir);
  const targetDir = path.join(pkgRoot, "schemas", "v1");
  const sourceFiles = listSchemaFiles(sourceDir);
  if (sourceFiles.length === 0) {
    throw new Error(`No *.schema.json files found in ${sourceDir}`);
  }

  if (options.mode === "sync") mkdirSync(targetDir, { recursive: true });
  const { synced, drifted, unchanged } = syncSourceSchemaFiles(
    sourceFiles,
    sourceDir,
    targetDir,
    options.mode,
  );
  const sourceSet = new Set(sourceFiles);
  const removed: string[] = [];
  for (const name of listSchemaFiles(targetDir)) {
    if (sourceSet.has(name)) continue;
    if (options.mode === "sync") {
      rmSync(path.join(targetDir, name));
      removed.push(name);
    } else {
      drifted.push(`extra:${name}`);
    }
  }

  return Object.freeze({
    ok: drifted.length === 0,
    mode: options.mode,
    sourceDir,
    targetDir,
    synced: Object.freeze(synced),
    removed: Object.freeze(removed),
    drifted: Object.freeze(drifted),
    unchanged: Object.freeze(unchanged),
  });
}

function readSourceArg(argv: readonly string[], index: number): { value: string; nextIdx: number } {
  const arg = argv[index] ?? "";
  if (arg === "--source") {
    const next = argv[index + 1];
    if (!next || next.startsWith("-")) throw new RangeError("--source requires a directory path");
    return { value: next, nextIdx: index + 1 };
  }
  const value = arg.slice("--source=".length);
  if (!value) throw new RangeError("--source requires a directory path");
  return { value, nextIdx: index };
}

function parseCliOptions(argv: readonly string[]): ParsedCliOptions {
  const state = { hasCheck: false, hasSync: false, sourceDir: undefined as string | undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") return { mode: "help" };
    i = applyCliOption(argv, i, arg, state);
  }
  if (state.hasCheck && state.hasSync) {
    throw new RangeError("Pass either --check or --sync, not both");
  }
  if (!state.hasCheck && !state.hasSync) throw new RangeError("Expected --check or --sync");
  return { mode: state.hasSync ? "sync" : "check", sourceDir: state.sourceDir };
}

function applyCliOption(
  argv: readonly string[],
  index: number,
  arg: string,
  state: { hasCheck: boolean; hasSync: boolean; sourceDir: string | undefined },
): number {
  if (arg === "--check") {
    state.hasCheck = true;
    return index;
  }
  if (arg === "--sync") {
    state.hasSync = true;
    return index;
  }
  if (arg === "--source" || arg.startsWith("--source=")) {
    const parsed = readSourceArg(argv, index);
    state.sourceDir = parsed.value;
    return parsed.nextIdx;
  }
  throw new RangeError(`Unknown option: ${arg}`);
}

function runCliEntry(argv: readonly string[]): void {
  let parsed: ParsedCliOptions;
  try {
    parsed = parseCliOptions(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n${HELP_TEXT}`);
    process.exitCode = 2;
    return;
  }
  if (parsed.mode === "help") {
    process.stdout.write(HELP_TEXT);
    return;
  }
  try {
    const result = runSchemaSync({ mode: parsed.mode, sourceDir: parsed.sourceDir });
    if (parsed.mode === "check") {
      if (result.ok) {
        process.stdout.write(`schemas/v1 in sync (${result.unchanged.length} file(s))\n`);
      } else {
        process.stderr.write(`schemas/v1 out of sync: ${result.drifted.join(", ")}\n`);
        process.exitCode = 1;
      }
    } else {
      process.stdout.write(
        `schemas/v1 synced: ${result.synced.length} updated, ${result.removed.length} removed, ${result.unchanged.length} unchanged\n`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sync-schemas: ${message}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCliEntry(process.argv.slice(2));
}
