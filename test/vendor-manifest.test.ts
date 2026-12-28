import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import pkg from "../package.json" with { type: "json" };
import manifest from "../shared-files.json" with { type: "json" };

const ROOT = path.resolve(import.meta.dirname, "..");
const ENGINE = "../.github/scripts/standards-engines/vendor-module-purity/vendor-module-purity.mjs";
const CONFIG = "#automation-config/";
const SCHEMAS = "schemas";
const SHARED = ".shared-files";
const SHARED_ROOT = path.join(ROOT, SHARED, path.sep);
const BAD_MODULE = "shared/bad.ts";

interface VendorPurityEngine {
  readonly assertPureVendorModule: (relPath: string, source: string) => void;
  readonly scanJsModule: (source: string) => { skeleton: string; literals: string[] };
}

const { assertPureVendorModule, scanJsModule } = (await import(ENGINE)) as VendorPurityEngine;

test("Git tracks only console schemas and no fetched files", () => {
  const tracked = execFileSync("git", ["ls-files", "--", SCHEMAS, SHARED], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.deepEqual(tracked.trim().split("\n"), [
    `${SCHEMAS}/console-profile.schema.json`,
    `${SCHEMAS}/v1/ratchet-overrides.schema.json`,
  ]);
});

test("the shared files manifest names exactly the upstream schemas imported by the console and tests", () => {
  const imports = new Set<string>();
  const sources = execFileSync("git", ["ls-files", "--", "*.ts"], { cwd: ROOT, encoding: "utf8" });
  for (const file of sources.trim().split("\n")) {
    const source = readFileSync(path.join(ROOT, file), "utf8");
    for (const [, alias] of source.matchAll(/from "(#schemas\/[^"]+)"/gu)) {
      assert.ok(alias);
      const schema = fileURLToPath(import.meta.resolve(alias));
      if (schema.startsWith(SHARED_ROOT)) imports.add(schema);
    }
  }
  const fetched = manifest.homes.flatMap(({ to, paths }) =>
    paths.filter((file) => file.startsWith(`${SCHEMAS}/`)).map((file) => path.join(ROOT, to, file)),
  );
  assert.ok(imports.size > 0);
  assert.deepEqual(new Set(fetched), imports);
});

test("the console imports pure TypeScript throughout the fetched automation modules", () => {
  const entries = Object.keys(pkg.imports).filter((name) => name.startsWith(CONFIG));
  const modules = new Set(entries.map((name) => fileURLToPath(import.meta.resolve(name))));
  const root = path.resolve(fileURLToPath(import.meta.resolve(`${CONFIG}kernel`)), "../..");
  assert.ok(root.startsWith(SHARED_ROOT));
  for (const file of modules) {
    const name = path.relative(root, file).replaceAll("\\", "/");
    assert.ok(!name.startsWith("../") && name.endsWith(".ts"), name);
    const resolve = createRequire(file).resolve;
    const source = readFileSync(file, "utf8").replace(
      /(["'])(#shared\/[^"']+)\1/gu,
      (_, quote, specifier) => {
        const target = path.relative(path.dirname(file), resolve(specifier)).replaceAll("\\", "/");
        return `${quote}./${target}${quote}`;
      },
    );
    assertPureVendorModule(name, source);
    const { skeleton, literals } = scanJsModule(source);
    for (const [, index] of skeleton.matchAll(/\b(?:from|import)\s*@S(\d+)@/gu)) {
      const specifier = literals[Number(index)];
      assert.ok(specifier);
      modules.add(resolve(specifier));
    }
  }
});

test("synced vendor-module-purity rejects host globals, node builtins, and dynamic imports", () => {
  assert.throws(
    () => assertPureVendorModule(BAD_MODULE, 'import fs from "node:fs";\n'),
    /forbidden node:\* builtin import/u,
  );
  assert.throws(
    () => assertPureVendorModule(BAD_MODULE, "export const x = process.env.SECRET;\n"),
    /forbidden host global/u,
  );
  assert.throws(
    () => assertPureVendorModule(BAD_MODULE, 'export const load = () => import("./x.js");\n'),
    /forbidden dynamic import/u,
  );
});
