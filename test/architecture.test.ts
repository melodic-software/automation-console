import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { test } from "node:test";

import { checkBareJsonParse } from "../scripts/check-diff.ts";
import { PACKAGE_VERSION } from "../src/shared/version.ts";

const SRC_ROOT = path.resolve(import.meta.dirname, "..", "src");
const PKG_ROOT = path.resolve(import.meta.dirname, "..");
const SLICES_ROOT = path.join(SRC_ROOT, "slices");
const SHARED_ROOT = path.join(SRC_ROOT, "shared");
const SYNCED_ROOT = path.join(PKG_ROOT, "schemas");
const TEST_ROOT = path.join(PKG_ROOT, "test");
const FORBIDDEN_CORE_PACKAGE = ["@melodic-software", "automation-core"].join("/");
const FORBIDDEN_LOADER_HOOK_RE = new RegExp(`\\b${["register", "Hooks"].join("")}\\b`, "u");
const MAX_MODULE_LINES = 400;
const MAX_README_BYTES = 5120;
const BUILTIN_SET = new Set(builtinModules.map((name) => name.replace(/^node:/u, "")));
const IO_SLICES = new Set(["daemon", "web-ui", "worktree-audit"]);

const EXPECTED_SLICES = [
  "bottlenecks",
  "daemon",
  "dashboard",
  "status",
  "trace",
  "watch-pr",
  "web-ui",
  "worktree-audit",
];

function posixRelative(root: string, file: string): string {
  return path.relative(root, file).replaceAll("\\", "/");
}

function* filesUnder(dir: string, ignoredNames?: ReadonlySet<string>): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (ignoredNames?.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* filesUnder(full, ignoredNames);
    else yield full;
  }
}

function walkFiles(
  dir: string,
  { includeTests = false }: { readonly includeTests?: boolean } = {},
): string[] {
  return [...filesUnder(dir)]
    .filter((file) => /\.(?:mjs|ts|js)$/u.test(file))
    .filter((file) => includeTests || !/\.test\.(?:mjs|ts|js)$/u.test(file))
    .sort((a, b) => a.localeCompare(b));
}

const IGNORED_WALK_DIRS = new Set(["node_modules", ".git", ".claude", ".worktrees"]);

function listMjsFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return [...filesUnder(dir, IGNORED_WALK_DIRS)]
    .filter((file) => file.endsWith(".mjs"))
    .map((file) => posixRelative(PKG_ROOT, file))
    .sort((a, b) => a.localeCompare(b));
}

function extractImports(source: string): string[] {
  const staticMatches = [
    ...source.matchAll(/\b(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/gu),
  ]
    .map((m) => m[1])
    .filter((spec): spec is string => typeof spec === "string");
  const dynamicMatches = [...source.matchAll(/\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/gu)]
    .map((m) => m[1])
    .filter((spec): spec is string => typeof spec === "string");
  return [...staticMatches, ...dynamicMatches];
}

const importsByFile = new Map<string, readonly string[]>();

function importsOf(file: string): readonly string[] {
  const cached = importsByFile.get(file);
  if (cached) return cached;
  const imports = extractImports(readFileSync(file, "utf8"));
  importsByFile.set(file, imports);
  return imports;
}

function isNodeBuiltin(spec: string): boolean {
  return spec.startsWith("node:") || BUILTIN_SET.has(spec.split("/")[0] ?? "");
}

function resolveRelativeImport(fromFile: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const candidate = path.resolve(path.dirname(fromFile), spec);
  if (existsSync(candidate)) return candidate;
  if (candidate.endsWith(".js")) {
    const tsFile = `${candidate.slice(0, -3)}.ts`;
    if (existsSync(tsFile)) return tsFile;
    const dtsFile = `${candidate.slice(0, -3)}.d.ts`;
    if (existsSync(dtsFile)) return dtsFile;
  }
  return candidate;
}

function countLines(text: string): number {
  return text.replace(/\n$/u, "").split("\n").length;
}

function checkPureSliceFile(file: string): void {
  const text = readFileSync(file, "utf8");
  const relFile = path.relative(SRC_ROOT, file);
  assert.doesNotMatch(text, /\bfetch\s*\(/u, `${relFile} must not call fetch()`);
  for (const spec of importsOf(file)) {
    assert.equal(isNodeBuiltin(spec), false, `${relFile} must remain zero-I/O (imported ${spec})`);
    const resolved = resolveRelativeImport(file, spec);
    if (resolved === null) continue;
    const rel = posixRelative(SRC_ROOT, resolved);
    if (!rel.startsWith("slices/")) continue;
    const targetSlice = rel.split("/")[1] ?? "";
    assert.equal(
      IO_SLICES.has(targetSlice),
      false,
      `${relFile} must not import I/O slice ${targetSlice} (${spec})`,
    );
  }
}

function checkOneSliceImport(
  sliceName: string,
  file: string,
  spec: string,
  violations: string[],
): void {
  if (isNodeBuiltin(spec)) return;
  const relFile = path.relative(SRC_ROOT, file);
  if (spec === FORBIDDEN_CORE_PACKAGE || spec.startsWith(`${FORBIDDEN_CORE_PACKAGE}/`)) {
    violations.push(`${relFile} imported forbidden package ${spec}`);
    return;
  }
  const reportForeignImport = () =>
    violations.push(`${relFile} may only import shared/ or slice barrels (got ${spec})`);
  if (spec.startsWith("#")) {
    reportForeignImport();
    return;
  }
  const resolved = resolveRelativeImport(file, spec);
  if (resolved === null) return;
  const rel = posixRelative(SRC_ROOT, resolved);
  if (!rel.startsWith("slices/")) {
    if (!rel.startsWith("shared/")) reportForeignImport();
    return;
  }
  const parts = rel.split("/");
  const targetSlice = parts[1];
  if (targetSlice !== sliceName && parts.slice(2).join("/") !== "index.ts") {
    violations.push(
      `${relFile} imported internal file ${rel}; cross-slice imports must target slices/${targetSlice}/index.ts`,
    );
  }
}

function collectSliceImportViolations(sliceName: string, file: string, violations: string[]): void {
  for (const spec of importsOf(file)) {
    checkOneSliceImport(sliceName, file, spec, violations);
  }
}

function checkTestBarrelImport(file: string, spec: string, violations: string[]): void {
  if (isNodeBuiltin(spec)) return;
  const resolved = resolveRelativeImport(file, spec);
  if (resolved === null) return;
  const relPkg = posixRelative(PKG_ROOT, resolved);
  if (!relPkg.startsWith("src/slices/")) return;
  const parts = relPkg.split("/");
  const leaf = parts.slice(3).join("/");
  if (leaf !== "index.ts" && !/^test-[a-z0-9-]+\.ts$/u.test(leaf)) {
    const relTest = posixRelative(PKG_ROOT, file);
    violations.push(
      `${relTest} imported internal slice file ${relPkg}; test/ suites must target src/slices/${parts[2]}/index.ts`,
    );
  }
}

function checkCrossPackageImports(dir: string): void {
  for (const file of walkFiles(dir, { includeTests: true })) {
    const rel = posixRelative(PKG_ROOT, file);
    for (const spec of importsOf(file)) {
      assert.equal(
        spec === FORBIDDEN_CORE_PACKAGE || spec.startsWith(`${FORBIDDEN_CORE_PACKAGE}/`),
        false,
        `${rel} must not import ${FORBIDDEN_CORE_PACKAGE} (${spec})`,
      );
      assert.doesNotMatch(
        spec,
        /(?:\.\.\/)+automation-core(?:\/|$)/u,
        `${rel} must not use relative automation-core path "${spec}"`,
      );
      const resolved = resolveRelativeImport(file, spec);
      if (resolved !== null) {
        assert.ok(
          resolved === PKG_ROOT || resolved.startsWith(`${PKG_ROOT}${path.sep}`),
          `${rel} must not use relative import "${spec}" escaping automation-console package root`,
        );
      }
    }
  }
}

test("Rule 1: shared/ and schemas/ never import from slices/, and pure slices stay zero-I/O", () => {
  for (const file of [...walkFiles(SHARED_ROOT), ...walkFiles(SYNCED_ROOT)]) {
    const relFile = path.relative(SRC_ROOT, file);
    for (const spec of importsOf(file)) {
      const resolved = resolveRelativeImport(file, spec);
      if (resolved !== null) {
        assert.equal(
          resolved.startsWith(`${SLICES_ROOT}${path.sep}`),
          false,
          `${relFile} violated shared->slices rule by importing ${spec}`,
        );
      }
      assert.equal(
        isNodeBuiltin(spec),
        false,
        `${relFile} must remain zero-I/O (imported ${spec})`,
      );
    }
  }

  for (const pureSlice of ["watch-pr", "status", "bottlenecks", "dashboard", "trace"]) {
    for (const file of walkFiles(path.join(SLICES_ROOT, pureSlice))) {
      checkPureSliceFile(file);
    }
  }
});

test("Rule 2: vertical slice isolation - slices/<A> may only import shared/ or slices/<B>/index.ts", () => {
  const violations: string[] = [];
  for (const sliceName of EXPECTED_SLICES) {
    for (const file of walkFiles(path.join(SLICES_ROOT, sliceName), { includeTests: true })) {
      collectSliceImportViolations(sliceName, file, violations);
    }
  }
  assert.deepEqual(violations, []);
});

test("Rule 2a: a slice reaches the synced contracts only through shared/, not through a package alias", () => {
  const violations: string[] = [];
  const file = path.join(SLICES_ROOT, "status", "status-projection.ts");
  checkOneSliceImport("status", file, "#automation-config/configuration", violations);
  checkOneSliceImport("status", file, "../../shared/contracts/index.ts", violations);
  assert.deepEqual(violations, [
    `${path.join("slices", "status", "status-projection.ts")} may only import shared/ or slice barrels (got #automation-config/configuration)`,
  ]);
});

test("Rule 2b: top-level test/*.test.ts files import slices only via index.ts barrels", () => {
  const violations: string[] = [];
  for (const file of walkFiles(TEST_ROOT, { includeTests: true })) {
    for (const spec of importsOf(file)) {
      checkTestBarrelImport(file, spec, violations);
    }
  }
  assert.deepEqual(violations, []);
});

test("Rule 3: zero circular imports across all automation-console modules", () => {
  const files = walkFiles(SRC_ROOT);
  const graph = new Map<string, string[]>();
  for (const file of files) {
    const deps: string[] = [];
    for (const spec of importsOf(file)) {
      const resolved = resolveRelativeImport(file, spec);
      if (resolved && existsSync(resolved) && !resolved.endsWith(".d.ts")) {
        deps.push(resolved);
      }
    }
    graph.set(file, deps);
  }

  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles: string[] = [];

  function visit(node: string): void {
    state.set(node, 1);
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      const nextState = state.get(next) ?? 0;
      if (nextState === 1) {
        const start = stack.indexOf(next);
        cycles.push(
          [...stack.slice(start), next].map((p) => path.relative(SRC_ROOT, p)).join(" -> "),
        );
      } else if (nextState === 0) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  }

  for (const file of files) {
    if ((state.get(file) ?? 0) === 0) visit(file);
  }
  assert.deepEqual(cycles, [], `circular imports found:\n${cycles.join("\n")}`);
});

test("Rule 4: every module <400 LOC, zero MediatR hops, zero v1/v2 paths, zero factory naming, zero hardcoded org names/IDs", () => {
  for (const file of walkFiles(SRC_ROOT)) {
    const rel = path.relative(SRC_ROOT, file);
    const text = readFileSync(file, "utf8");
    const lineCount = countLines(text);
    assert.ok(
      lineCount < MAX_MODULE_LINES,
      `${rel} is ${lineCount} lines, must stay strictly < ${MAX_MODULE_LINES} LOC`,
    );
    assert.doesNotMatch(
      rel,
      /(?:^|[-_./])v[12](?:\.|$)/iu,
      `${rel} must not introduce internal v1/v2 parallel paths`,
    );
    assert.doesNotMatch(
      text,
      /\b(?:MediatR|IMediator|IRequestHandler|sendCommand)\b/u,
      `${rel} must not embed MediatR single-handler indirection`,
    );
    assert.doesNotMatch(text, /\bfactory\b/iu, `${rel} must not use factory naming`);
    assert.doesNotMatch(
      text,
      /\b(?:melodic-software|claude-code-plugins)\b/u,
      `${rel} must not hardcode consumer org/repository names`,
    );
    assert.doesNotMatch(
      text,
      /@automation\/core\b/u,
      `${rel} must not reference stale @automation/core alias`,
    );
    assert.doesNotMatch(
      text,
      /\b\d{8,12}\b/u,
      `${rel} must not embed bare magic GitHub numeric IDs`,
    );
  }
});

test("Rule 5: every vertical slice provides index.ts, unit tests, and keeps any optional README.md <5KB", () => {
  const actualSlices = readdirSync(SLICES_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  assert.deepEqual(actualSlices, EXPECTED_SLICES);

  for (const sliceName of actualSlices) {
    const sliceDir = path.join(SLICES_ROOT, sliceName);
    assert.ok(
      existsSync(path.join(sliceDir, "index.ts")),
      `slices/${sliceName} missing index.ts barrel`,
    );
    assert.equal(
      existsSync(path.join(sliceDir, "index.mjs")),
      false,
      `slices/${sliceName} must not retain legacy index.mjs barrel`,
    );
    const readmePath = path.join(sliceDir, "README.md");
    if (existsSync(readmePath)) {
      assert.ok(
        statSync(readmePath).size < MAX_README_BYTES,
        `slices/${sliceName}/README.md exceeds 5KB budget`,
      );
    }
    const tests = readdirSync(sliceDir).filter((f) => /\.test\.ts$/u.test(f));
    assert.ok(tests.length > 0, `slices/${sliceName} must co-locate at least one *.test.ts file`);
  }
});

test("Rule 6: zero automation-core deps, loader hooks, or relative cross-package imports anywhere in automation-console", () => {
  const pkgJson = JSON.parse(readFileSync(path.join(PKG_ROOT, "package.json"), "utf8")) as Record<
    string,
    unknown
  >;
  for (const depField of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const deps = pkgJson[depField];
    if (deps && typeof deps === "object") {
      assert.equal(
        FORBIDDEN_CORE_PACKAGE in deps,
        false,
        `package.json ${depField} must not depend on ${FORBIDDEN_CORE_PACKAGE}`,
      );
    }
  }

  const binPath = path.join(PKG_ROOT, "bin", "automation-console.mjs");
  assert.doesNotMatch(
    readFileSync(binPath, "utf8"),
    FORBIDDEN_LOADER_HOOK_RE,
    "bin/automation-console.mjs must not install module loader hooks",
  );

  for (const dirName of ["src", "bin", "scripts", "test"]) {
    checkCrossPackageImports(path.join(PKG_ROOT, dirName));
  }
});

test("Rule 7: zero .mjs files exist under src/, scripts/, or test/ (only bin/automation-console.mjs is permitted)", () => {
  for (const dirName of ["src", "scripts", "test"]) {
    const mjsFiles = listMjsFiles(path.join(PKG_ROOT, dirName));
    assert.deepEqual(
      mjsFiles,
      [],
      `found forbidden .mjs files under ${dirName}/: ${mjsFiles.join(", ")}`,
    );
  }
  assert.deepEqual(listMjsFiles(PKG_ROOT), ["bin/automation-console.mjs"]);
});

test("Rule 8: src/shared/version.ts PACKAGE_VERSION matches package.json version", () => {
  const pkgJson = JSON.parse(readFileSync(path.join(PKG_ROOT, "package.json"), "utf8")) as {
    readonly version?: string;
  };
  assert.equal(PACKAGE_VERSION, pkgJson.version);
});

test("Rule 9: a JSON.parse outside the browser client catches its error, which can quote the text", () => {
  const files = [SRC_ROOT, path.join(PKG_ROOT, "scripts")]
    .flatMap((dir) => walkFiles(dir))
    .map((file) => posixRelative(PKG_ROOT, file));
  assert.equal(checkBareJsonParse(files).detail, "0 violations");
});

test("Rule 10: strict loopback CSP includes media-src 'self' and allowlisted preview frame-src without unsafe-inline, and HTML responses send Cache-Control: no-cache", () => {
  const serverSource = readFileSync(
    path.join(SLICES_ROOT, "web-ui", "dashboard-server.ts"),
    "utf8",
  );
  const frameSrcMatch = /const PREVIEW_FRAME_SRC\s*=\s*"([^"]+)"/u.exec(serverSource);
  assert.ok(frameSrcMatch?.[1], "expected PREVIEW_FRAME_SRC allowlist constant");
  assert.equal(
    frameSrcMatch[1],
    "https://*.workers.dev https://*.melodicsoftware.com http://127.0.0.1:*",
  );
  const cspMatches = [
    ...serverSource.matchAll(/const (?:BASE|TERMINAL)_CSP_HEADER\s*=\s*`([^`]+)`/gu),
  ];
  assert.equal(cspMatches.length, 2, "expected BASE_CSP_HEADER and TERMINAL_CSP_HEADER");
  const framePlaceholder = ["$", "{PREVIEW_FRAME_SRC}"].join("");
  for (const match of cspMatches) {
    const rawCsp: string = (match[1] ?? "").replaceAll(framePlaceholder, frameSrcMatch[1]);
    const directives: string[] = rawCsp.split(";").map((d: string) => d.trim());
    assert.ok(directives.includes("default-src 'none'"));
    assert.ok(directives.includes("script-src 'self'"));
    assert.ok(directives.includes("style-src 'self'"));
    assert.ok(directives.includes("img-src 'self'"));
    assert.ok(directives.includes("media-src 'self'"));
    assert.ok(directives.includes("connect-src 'self'"));
    assert.ok(directives.includes(`frame-src ${frameSrcMatch[1]}`));
    assert.ok(directives.includes("frame-ancestors 'none'"));
    for (const directive of directives) {
      assert.doesNotMatch(directive, /unsafe-inline|unsafe-eval/u);
      if (!directive.startsWith("frame-src ")) {
        assert.doesNotMatch(directive, /https?:\/\/|\*/u);
      }
    }
  }
  const routesSource = readFileSync(
    path.join(SLICES_ROOT, "web-ui", "dashboard-routes.ts"),
    "utf8",
  );
  assert.match(routesSource, /"cache-control":\s*"no-cache"/u);
});
