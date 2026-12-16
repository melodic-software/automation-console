#!/usr/bin/env node
/**
 * Sync and parity-check vendored `schemas/v1/*.schema.json` against an upstream
 * `--source <dir>` (for example a `ci-workflows` checkout) or parent workspace.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const SCHEMA_MARKER_REL = path.join("schemas", "v1", "automation.schema.json");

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

/**
 * Walk parent directories from `startDir` to locate the monorepo root
 * containing `schemas/v1/automation.schema.json`.
 */
export function findMonorepoRoot(startDir: string): string | null {
  let current = path.resolve(startDir);
  while (true) {
    if (existsSync(path.join(current, SCHEMA_MARKER_REL))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function listSchemaFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".schema.json"))
    .map((entry) => entry.name)
    .sort();
}

/**
 * Compare or synchronize `*.schema.json` files between an upstream `schemas/v1` directory
 * (via explicit `sourceDir`/`repoRoot`, or parent checkout walk) and the local `schemas/v1/`.
 */
export function runSchemaSync(options: {
  readonly mode: "check" | "sync";
  readonly packageRoot?: string | undefined;
  readonly repoRoot?: string | undefined;
  readonly sourceDir?: string | undefined;
}): SyncSchemasResult {
  const pkgRoot = path.resolve(
    options.packageRoot ?? path.resolve(import.meta.dirname, ".."),
  );
  let sourceDir: string;
  if (options.sourceDir !== undefined) {
    const resolved = path.resolve(options.sourceDir);
    const nested = path.join(resolved, "schemas", "v1");
    sourceDir = existsSync(path.join(nested, "automation.schema.json"))
      ? nested
      : resolved;
  } else {
    const resolvedRepoRoot =
      options.repoRoot !== undefined
        ? path.resolve(options.repoRoot)
        : findMonorepoRoot(path.dirname(pkgRoot));
    if (resolvedRepoRoot === null) {
      throw new Error(
        "No --source <dir> provided and no parent checkout containing schemas/v1/automation.schema.json found",
      );
    }
    sourceDir = path.join(resolvedRepoRoot, "schemas", "v1");
  }
  const targetDir = path.join(pkgRoot, "schemas", "v1");
  const sourceFiles = listSchemaFiles(sourceDir);
  if (sourceFiles.length === 0) {
    throw new Error(`No *.schema.json files found in ${sourceDir}`);
  }

  const sourceSet = new Set(sourceFiles);
  const targetFiles = listSchemaFiles(targetDir);
  const synced: string[] = [];
  const removed: string[] = [];
  const drifted: string[] = [];
  const unchanged: string[] = [];

  if (options.mode === "sync") {
    mkdirSync(targetDir, { recursive: true });
  }

  for (const name of sourceFiles) {
    const srcContent = readFileSync(path.join(sourceDir, name), "utf8");
    const dstPath = path.join(targetDir, name);
    const dstContent = existsSync(dstPath)
      ? readFileSync(dstPath, "utf8")
      : null;
    if (dstContent === srcContent) {
      unchanged.push(name);
      continue;
    }
    if (options.mode === "sync") {
      writeFileSync(dstPath, srcContent, "utf8");
      synced.push(name);
    } else {
      drifted.push(name);
    }
  }

  for (const name of targetFiles) {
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

function parseCliOptions(argv: readonly string[]): {
  readonly mode: "check" | "sync" | "help";
  readonly sourceDir?: string | undefined;
} {
  let hasCheck = false;
  let hasSync = false;
  let sourceDir: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return { mode: "help" };
    if (arg === "--check") {
      hasCheck = true;
    } else if (arg === "--sync") {
      hasSync = true;
    } else if (arg === "--source") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new RangeError("--source requires a directory path");
      }
      sourceDir = next;
      i += 1;
    } else if (arg?.startsWith("--source=")) {
      sourceDir = arg.slice("--source=".length);
      if (!sourceDir)
        throw new RangeError("--source requires a directory path");
    } else {
      throw new RangeError(`Unknown option: ${arg}`);
    }
  }
  if (hasCheck && hasSync) {
    throw new RangeError("Pass either --check or --sync, not both");
  }
  if (!hasCheck && !hasSync) {
    throw new RangeError("Expected --check or --sync");
  }
  return { mode: hasSync ? "sync" : "check", sourceDir };
}

const HELP_TEXT =
  "Usage: node scripts/sync-schemas.ts (--check | --sync) [--source <dir>]\n";

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  let parsed: {
    readonly mode: "check" | "sync" | "help";
    readonly sourceDir?: string | undefined;
  };
  try {
    parsed = parseCliOptions(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n${HELP_TEXT}`);
    process.exitCode = 2;
    parsed = { mode: "help" };
  }

  if (parsed.mode === "help") {
    if (process.exitCode === undefined) {
      process.stdout.write(HELP_TEXT);
    }
  } else {
    try {
      const result = runSchemaSync({
        mode: parsed.mode,
        sourceDir: parsed.sourceDir,
      });
      if (parsed.mode === "check") {
        if (result.ok) {
          process.stdout.write(
            `schemas/v1 in sync (${result.unchanged.length} file(s))\n`,
          );
        } else {
          process.stderr.write(
            `schemas/v1 out of sync: ${result.drifted.join(", ")}\n`,
          );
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
}
