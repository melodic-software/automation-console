#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const PKG_ROOT = path.resolve(import.meta.dirname, "..");
const HOOK_CHECKOUT = "info/lefthook-remotes/standards-main";

export function findSharedBiome(root = PKG_ROOT, checkout = process.env["STANDARDS_DIR"]): string {
  const { stdout } = spawnSync("git", ["rev-parse", "--git-path", HOOK_CHECKOUT], {
    cwd: root,
    encoding: "utf8",
  });
  const script = path.resolve(root, checkout || (stdout ?? "").trim(), "components/biome/biome.sh");
  if (!existsSync(script)) {
    throw new Error(
      `${script} is missing, so Biome did not run. Rule: Biome reads the shared rules from STANDARDS_DIR, or else from the checkout of the commit hooks. Fix: run \`lefthook install\` in this repository. Not a fix: a copy of the rules here, or skipping this check.`,
    );
  }
  return script;
}

function requirePinnedBiome(): void {
  try {
    import.meta.resolve("@biomejs/biome/package.json");
  } catch {
    throw new Error(
      "@biomejs/biome is not installed here, so Biome did not run. Rule: this repository uses the Biome version that package.json pins. Fix: run `npm ci --ignore-scripts`. Not a fix: another Biome on PATH.",
    );
  }
}

function main(): void {
  try {
    requirePinnedBiome();
    const { status } = spawnSync("sh", [findSharedBiome(), ...process.argv.slice(2)], {
      cwd: PKG_ROOT,
      stdio: "inherit",
    });
    process.exitCode = status ?? 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
