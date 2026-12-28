#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import manifest from "../shared-files.json" with { type: "json" };

const ROOT = path.resolve(import.meta.dirname, "..");
const FETCH = "shared-files.mjs";
const RECORD = ".fetched.json";

const missing = manifest.homes.some(({ to, paths }) => {
  const folder = path.join(ROOT, to);
  const record = path.join(folder, RECORD);
  try {
    const files = existsSync(record)
      ? Object.keys(JSON.parse(readFileSync(record, "utf8")).files)
      : [];
    return [...paths, ...files].some((file) => !existsSync(path.join(folder, file)));
  } catch {
    return true;
  }
});
if (missing) {
  const { status } = spawnSync(process.execPath, [FETCH], { cwd: ROOT, stdio: "ignore" });
  if (status !== 0) {
    console.error(`Could not fetch shared files. Run "node ${FETCH}" from the repository root.`);
    process.exit(1);
  }
}

const { runConsoleCliProcess } = await import("../src/cli-process.ts");
await runConsoleCliProcess(process.argv.slice(2));
