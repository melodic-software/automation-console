import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { checkBareJsonParse } from "../scripts/check-diff.ts";
import { PACKAGE_VERSION } from "../src/shared/version.ts";

const SRC_ROOT = path.resolve(import.meta.dirname, "..", "src");
const PKG_ROOT = path.resolve(import.meta.dirname, "..");
const SLICES_ROOT = path.join(SRC_ROOT, "slices");
const FORBIDDEN_CORE_PACKAGE = ["@melodic-software", "automation-core"].join("/");
const FORBIDDEN_LOADER_HOOK_RE = new RegExp(`\\b${["register", "Hooks"].join("")}\\b`, "u");
const MAX_MODULE_LINES = 400;
const MAX_README_BYTES = 5120;
const RUNTIME_DEP_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"] as const;
const VERIFICATION_ARTIFACT_RE =
  /(?:(?:^|\/)stateful-report\.json|\.(?:png|jpe?g|gif|webp|mp4|webm|mov|avi))$/iu;
const HOST_PATH_RE =
  /(?:\/(?:home|Users)\/[a-zA-Z0-9._-]+|[A-Za-z]:(?:\\+|\/)Users(?:\\+|\/)[a-zA-Z0-9._-]+)/u;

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

function walkFiles(dir: string): string[] {
  return [...filesUnder(dir)]
    .filter((file) => /\.(?:mjs|ts|js)$/u.test(file))
    .filter((file) => !/\.test\.(?:mjs|ts|js)$/u.test(file))
    .sort((a, b) => a.localeCompare(b));
}

const IGNORED_WALK_DIRS = new Set([
  "node_modules",
  ".git",
  ".shared-files",
  ".claude",
  ".worktrees",
]);
const ALLOWED_SYNCED_MJS = new Set(["shared-files.mjs"]);

function listMjsFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return [...filesUnder(dir, IGNORED_WALK_DIRS)]
    .filter((file) => file.endsWith(".mjs"))
    .map((file) => posixRelative(PKG_ROOT, file))
    .sort((a, b) => a.localeCompare(b));
}

function countLines(text: string): number {
  return text.replace(/\n$/u, "").split("\n").length;
}

test("Rule 1: pure slices never call fetch()", () => {
  for (const pureSlice of ["watch-pr", "status", "bottlenecks", "dashboard", "trace"]) {
    for (const file of walkFiles(path.join(SLICES_ROOT, pureSlice))) {
      const relFile = path.relative(SRC_ROOT, file);
      assert.doesNotMatch(
        readFileSync(file, "utf8"),
        /\bfetch\s*\(/u,
        `${relFile} must not call fetch()`,
      );
    }
  }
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
      /\bmelodic-software\b/u,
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

function findPackageDepViolations(pkgJson: Readonly<Record<string, unknown>>): string[] {
  const violations: string[] = [];
  for (const field of RUNTIME_DEP_FIELDS) {
    const deps = pkgJson[field];
    if (!deps || typeof deps !== "object") continue;
    for (const name of Object.keys(deps)) {
      violations.push(
        `package.json ${field} must stay empty (found ${name}); use Node.js 24 built-ins or shared-files.json`,
      );
    }
  }
  return violations;
}

function findTrackedVerificationArtifacts(trackedFiles: readonly string[]): string[] {
  return trackedFiles
    .filter((file) => VERIFICATION_ARTIFACT_RE.test(file))
    .map(
      (file) =>
        `${file} must not be committed to git; keep verification reports and media with the PR or workflow artifacts, outside git`,
    );
}

function findHostPathViolations(
  files: readonly { readonly path: string; readonly text: string }[],
): string[] {
  const violations: string[] = [];
  for (const file of files) {
    const match = HOST_PATH_RE.exec(file.text);
    if (match) {
      violations.push(
        `${file.path} contains machine-specific host path "${match[0]}"; replace with a neutral fixture path`,
      );
    }
  }
  return violations;
}

function listTrackedFiles(paths: readonly string[] = []): string[] {
  const args = paths.length > 0 ? ["ls-files", "--", ...paths] : ["ls-files"];
  const raw = execFileSync("git", args, { cwd: PKG_ROOT, encoding: "utf8" });
  return raw.split("\n").filter((file) => file.length > 0);
}

test("Rule 6: zero runtime dependencies, automation-core deps, or loader hooks", () => {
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

  assert.deepEqual(findPackageDepViolations(pkgJson), []);

  const binPath = path.join(PKG_ROOT, "bin", "automation-console.mjs");
  assert.doesNotMatch(
    readFileSync(binPath, "utf8"),
    FORBIDDEN_LOADER_HOOK_RE,
    "bin/automation-console.mjs must not install module loader hooks",
  );
});

test("Rule 6a: zero-runtime-dependency guard catches package.json dependencies", () => {
  const violations = findPackageDepViolations({
    dependencies: { chalk: "^5.0.0" },
    devDependencies: { typescript: "7.1.2" },
  });
  assert.equal(violations.length, 1);
  assert.match(violations[0] ?? "", /package\.json dependencies must stay empty \(found chalk\)/u);
});

test("Rule 7: zero .mjs files exist under src/, scripts/, or test/ (only the CLI and standards tools are permitted)", () => {
  for (const dirName of ["src", "scripts", "test"]) {
    const mjsFiles = listMjsFiles(path.join(PKG_ROOT, dirName));
    assert.deepEqual(
      mjsFiles,
      [],
      `found forbidden .mjs files under ${dirName}/: ${mjsFiles.join(", ")}`,
    );
  }
  const repoMjs = listMjsFiles(PKG_ROOT).filter((file) => !ALLOWED_SYNCED_MJS.has(file));
  assert.deepEqual(repoMjs, ["bin/automation-console.mjs"]);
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

test("Rule 10: strict loopback CSP includes media-src 'self' without frame-src or unsafe-inline, and HTML responses send Cache-Control: no-cache", () => {
  const serverSource = readFileSync(
    path.join(SLICES_ROOT, "web-ui", "dashboard-server.ts"),
    "utf8",
  );
  assert.doesNotMatch(serverSource, /frame-src/u, "CSP must not allow external frame-src");
  const cspMatches = [
    ...serverSource.matchAll(/const (?:BASE|TERMINAL)_CSP_HEADER\s*=\s*"([^"]+)"/gu),
  ];
  assert.equal(cspMatches.length, 2, "expected BASE_CSP_HEADER and TERMINAL_CSP_HEADER");
  for (const match of cspMatches) {
    const rawCsp: string = match[1] ?? "";
    const directives: string[] = rawCsp.split(";").map((d: string) => d.trim());
    assert.ok(directives.includes("default-src 'none'"));
    assert.ok(directives.includes("script-src 'self'"));
    assert.ok(directives.includes("style-src 'self'"));
    assert.ok(directives.includes("img-src 'self'"));
    assert.ok(directives.includes("media-src 'self'"));
    assert.ok(directives.includes("connect-src 'self'"));
    assert.ok(directives.includes("frame-ancestors 'none'"));
    for (const directive of directives) {
      assert.doesNotMatch(directive, /unsafe-inline|unsafe-eval/u);
      assert.doesNotMatch(directive, /https?:\/\/|\*/u);
    }
  }
  const routesSource = readFileSync(
    path.join(SLICES_ROOT, "web-ui", "dashboard-routes.ts"),
    "utf8",
  );
  assert.match(routesSource, /"cache-control":\s*"no-cache"/u);
});

test("Rule 11: verification reports and media stay outside git", () => {
  assert.deepEqual(findTrackedVerificationArtifacts(listTrackedFiles()), []);
  const sampleViolations = findTrackedVerificationArtifacts([
    "README.md",
    "stateful-report.json",
    "evidence/inbox-dark-1440.png",
    "evidence/walkthrough.mp4",
  ]);
  assert.equal(sampleViolations.length, 3);
  assert.match(sampleViolations[0] ?? "", /outside git/u);
});

test("Rule 12: fixtures, source, scripts, and tests contain no machine-specific host paths", () => {
  const tracked = listTrackedFiles(["fixtures", "src", "scripts", "test"]).map((rel) => ({
    path: rel,
    text: readFileSync(path.join(PKG_ROOT, rel), "utf8"),
  }));
  assert.deepEqual(findHostPathViolations(tracked), []);

  const linuxHome = ["", "home", "alice", "repo"].join("/");
  const macHome = ["", "Users", "alice", "repo"].join("/");
  const winHome = ["C:", "Users", "alice", "repo"].join("\\");
  const winSlashHome = ["C:", "Users", "alice", "repo"].join("/");
  const sampleViolations = findHostPathViolations([
    { path: "fixtures/bad.json", text: JSON.stringify({ cwd: linuxHome }) },
    { path: "test/bad.test.ts", text: `const p = "${macHome}";` },
    { path: "test/win-raw.test.ts", text: `const p = "${winHome}";` },
    { path: "fixtures/win-escaped.json", text: JSON.stringify({ cwd: winHome }) },
    { path: "fixtures/win-slash.json", text: JSON.stringify({ cwd: winSlashHome }) },
  ]);
  assert.equal(sampleViolations.length, 5);
});

test("Rule 13: web-ui github/ and terminal/ never import from each other", () => {
  const webUiRoot = path.join(SLICES_ROOT, "web-ui");
  for (const [folder, forbidden] of [
    ["github", "terminal"],
    ["terminal", "github"],
  ] as const) {
    const forbiddenDir = `${path.join(webUiRoot, forbidden)}${path.sep}`;
    for (const file of filesUnder(path.join(webUiRoot, folder))) {
      const specifiers = readFileSync(file, "utf8").matchAll(
        /\b(?:from|import)\s*\(?\s*["'](\.[^"']*)["']/gu,
      );
      for (const [, specifier = ""] of specifiers) {
        assert.ok(
          !path.resolve(path.dirname(file), specifier).startsWith(forbiddenDir),
          `${posixRelative(SRC_ROOT, file)} must not import from web-ui/${forbidden}/ (${specifier})`,
        );
      }
    }
  }
});
