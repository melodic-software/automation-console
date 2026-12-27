import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";

const PKG_ROOT = path.resolve(import.meta.dirname, "..");
const VENDOR_DIR = path.join(PKG_ROOT, "schemas", "automation-config-resolver");
const PURITY_ENGINE_PATH = path.join(
  PKG_ROOT,
  ".github",
  "scripts",
  "standards-engines",
  "vendor-module-purity",
  "vendor-module-purity.mjs",
);

interface VendorPurityEngine {
  readonly assertPureVendorModule: (relPath: string, source: string) => void;
}

const { assertPureVendorModule } = (await import(
  pathToFileURL(PURITY_ENGINE_PATH).href
)) as VendorPurityEngine;

const SHA40_RE = /^[0-9a-f]{40}$/u;
const SHA64_RE = /^[0-9a-f]{64}$/u;

function walkRelativeFiles(dir: string, base: string = dir): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkRelativeFiles(full, base));
    } else if (entry.isFile()) {
      results.push(path.relative(base, full).replaceAll("\\", "/"));
    }
  }
  return results.sort((a, b) => a.localeCompare(b));
}

interface VendorManifest {
  readonly package?: unknown;
  readonly sourceRepository?: unknown;
  readonly sourceCommit?: unknown;
  readonly compiler?: { readonly package?: unknown } | undefined;
  readonly files?: Readonly<Record<string, string>> | undefined;
}

describe("vendored automation-config-resolver manifest integrity", () => {
  test("manifest.json SHA-256 digests and file set match disk with pure modules only", () => {
    const manifest = JSON.parse(
      readFileSync(path.join(VENDOR_DIR, "manifest.json"), "utf8"),
    ) as VendorManifest;
    assert.equal(manifest.package, "@melodic-software/automation-core");
    assert.equal(manifest.sourceRepository, "melodic-software/ci-workflows");
    assert.match(String(manifest.sourceCommit ?? ""), SHA40_RE);
    assert.equal(manifest.compiler?.package, "typescript");
    const files = manifest.files;
    if (!files || typeof files !== "object") {
      assert.fail("manifest.json must contain a files object");
    }

    const diskFiles = walkRelativeFiles(VENDOR_DIR).filter((name) => name !== "manifest.json");
    const manifestFiles = Object.keys(files).sort((a, b) => a.localeCompare(b));
    assert.deepEqual(diskFiles, manifestFiles);

    for (const relPath of manifestFiles) {
      const expected: string = files[relPath] ?? "";
      assert.match(expected, SHA64_RE, `invalid SHA-256 digest in manifest for ${relPath}`);
      const content = readFileSync(path.join(VENDOR_DIR, relPath), "utf8");
      const actual = createHash("sha256").update(content).digest("hex");
      assert.equal(actual, expected, `SHA-256 mismatch for vendored file ${relPath}`);
      if (relPath.endsWith(".js") || relPath.endsWith(".mjs")) {
        assertPureVendorModule(relPath, content);
      }
    }
  });

  test("synced vendor-module-purity rejects host globals, node builtins, and dynamic imports", () => {
    assert.throws(
      () => assertPureVendorModule("shared/bad.js", 'import fs from "node:fs";\n'),
      /forbidden node:\* builtin import/u,
    );
    assert.throws(
      () => assertPureVendorModule("shared/bad.js", "export const x = process.env.SECRET;\n"),
      /forbidden host global/u,
    );
    assert.throws(
      () =>
        assertPureVendorModule("shared/bad.js", 'export const load = () => import("./x.js");\n'),
      /forbidden dynamic import/u,
    );
  });
});
