#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { errorMessage } from "../src/shared/guards.ts";

type TextFiles = ReadonlyMap<string, string>;

interface Mirror {
  readonly target: string;
  readonly upstream: TextFiles;
}

const PACKAGE_ROOT = path.resolve(import.meta.dirname, "..");
const SCHEMAS_DIR = "schemas/v1";
const RESOLVER_DIR = "schemas/automation-config-resolver";
const RESOLVER_SOURCE_DIR = "packages/automation-core/src";
const RESOLVER_ENTRY = "shared/configuration/index.ts";
const TSC_ENTRY = path.join(PACKAGE_ROOT, "node_modules", "typescript", "bin", "tsc");
const SHARED_ALIAS_RE = /(["'])#shared\//gu;

const HELP_TEXT = `Usage: node scripts/sync-schemas.ts (--check | --sync) --source <ci-workflows checkout>

Compares or replaces ${SCHEMAS_DIR} and ${RESOLVER_DIR} with what the checkout holds.
`;

const SYNC_ADVICE = `Fix: run \`npm ci --ignore-scripts\` and \`npm run schemas:sync -- --source <ci-workflows checkout at main>\`, make \`npm run check\` pass, and commit the result.
Not a fix: editing the listed files here, or removing them from this check.
`;

const COMPILE_ADVICE = `${RESOLVER_DIR}: the ci-workflows resolver does not compile (errors above).
Rule: this folder holds ${RESOLVER_SOURCE_DIR}/${RESOLVER_ENTRY}, compiled with the options in scripts/sync-schemas.ts.
Fix: correct the source in ci-workflows, or adapt RESOLVER_ENTRY or the compiler options to a source that moved or needs other options.
Not a fix: editing ${RESOLVER_DIR} by hand, or removing this check.`;

export function readTextFiles(dir: string): TextFiles {
  if (!existsSync(dir)) return new Map();
  return new Map(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .map((file) => [path.relative(dir, file).replaceAll("\\", "/"), readFileSync(file, "utf8")]),
  );
}

export function findDrift(dir: string, upstream: TextFiles): readonly string[] {
  const local = readTextFiles(dir);
  const names = new Set([...local.keys(), ...upstream.keys()]);
  return [...names]
    .filter((name) => local.get(name) !== upstream.get(name))
    .sort((a, b) => a.localeCompare(b));
}

export function replaceFiles(dir: string, files: TextFiles): void {
  rmSync(dir, { recursive: true, force: true });
  for (const [name, text] of files) {
    const file = path.join(dir, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text, "utf8");
  }
}

function resolveSharedAlias(name: string, text: string): string {
  const toShared = path.posix.relative(path.posix.dirname(name), "shared");
  return text.replaceAll(SHARED_ALIAS_RE, `$1${toShared}/`);
}

function stageResolverSources(sourceDir: string, stageDir: string): void {
  cpSync(sourceDir, stageDir, { recursive: true });
  for (const [name, text] of readTextFiles(stageDir)) {
    if (name.endsWith(".ts")) {
      writeFileSync(path.join(stageDir, name), resolveSharedAlias(name, text), "utf8");
    }
  }
}

function runCompiler(projectDir: string): void {
  if (!existsSync(TSC_ENTRY)) {
    throw new Error("TypeScript is not installed here. Fix: run `npm ci --ignore-scripts`.");
  }
  try {
    execFileSync(process.execPath, [TSC_ENTRY, "-p", projectDir], {
      stdio: ["ignore", "inherit", "inherit"],
    });
  } catch (error) {
    throw new Error(COMPILE_ADVICE, { cause: error });
  }
}

function compileResolver(checkout: string): TextFiles {
  const workDir = mkdtempSync(path.join(tmpdir(), "automation-config-resolver-"));
  try {
    stageResolverSources(path.join(checkout, RESOLVER_SOURCE_DIR), path.join(workDir, "src"));
    const tsconfig = {
      compilerOptions: {
        target: "ES2024",
        module: "NodeNext",
        rewriteRelativeImportExtensions: true,
        verbatimModuleSyntax: true,
        resolveJsonModule: true,
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
        declaration: true,
        removeComments: true,
        newLine: "lf",
        rootDir: "src",
        outDir: "out",
        types: [],
      },
      files: [`src/${RESOLVER_ENTRY}`],
    };
    writeFileSync(path.join(workDir, "package.json"), '{"type":"module"}\n', "utf8");
    writeFileSync(path.join(workDir, "tsconfig.json"), JSON.stringify(tsconfig), "utf8");
    runCompiler(workDir);
    return readTextFiles(path.join(workDir, "out"));
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function readMirrors(checkout: string): readonly Mirror[] {
  for (const required of [SCHEMAS_DIR, RESOLVER_SOURCE_DIR]) {
    if (!existsSync(path.join(checkout, required))) {
      throw new Error(
        `${checkout} has no ${required}. Pass --source a checkout of the ci-workflows repository.`,
      );
    }
  }
  return [
    { target: SCHEMAS_DIR, upstream: readTextFiles(path.join(checkout, SCHEMAS_DIR)) },
    { target: RESOLVER_DIR, upstream: compileResolver(checkout) },
  ];
}

export function checkMirrors(packageRoot: string, mirrors: readonly Mirror[]): 0 | 1 {
  const drifted = mirrors.flatMap(({ target, upstream }) =>
    findDrift(path.join(packageRoot, target), upstream).map((name) => `${target}/${name}`),
  );
  if (drifted.length === 0) {
    process.stdout.write("Vendored contracts match the ci-workflows checkout.\n");
    return 0;
  }
  const lines = drifted.map((file) => `${file}: differs from the ci-workflows checkout\n`);
  process.stderr.write(`${lines.join("")}${SYNC_ADVICE}`);
  return 1;
}

function syncMirrors(mirrors: readonly Mirror[]): void {
  for (const { target, upstream } of mirrors) {
    replaceFiles(path.join(PACKAGE_ROOT, target), upstream);
    process.stdout.write(`${target}: wrote ${upstream.size} files\n`);
  }
}

function parseOptions(argv: readonly string[]) {
  try {
    const { values } = parseArgs({
      args: [...argv],
      options: {
        check: { type: "boolean", default: false },
        sync: { type: "boolean", default: false },
        source: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
    return values;
  } catch (error) {
    throw new RangeError(`${errorMessage(error)}\n${HELP_TEXT}`);
  }
}

export function main(argv: readonly string[]): 0 | 1 | 2 {
  try {
    const { check, sync, source, help } = parseOptions(argv);
    if (help) {
      process.stdout.write(HELP_TEXT);
      return 0;
    }
    if (check === sync || !source) {
      throw new RangeError(`Pass --source and either --check or --sync.\n${HELP_TEXT}`);
    }
    const mirrors = readMirrors(path.resolve(source));
    if (check) return checkMirrors(PACKAGE_ROOT, mirrors);
    syncMirrors(mirrors);
    return 0;
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
