#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import manifest from "../shared-files.json" with { type: "json" };

const ROOT = path.resolve(import.meta.dirname, "..");
const FETCH = "shared-files.mjs";
const RECORD = ".fetched.json";

/** @param {(typeof manifest.homes)[number]} home */
const isOutdated = ({ to, commit, paths }) => {
  const folder = path.join(ROOT, to);
  try {
    const fetched = JSON.parse(readFileSync(path.join(folder, RECORD), "utf8"));
    return (
      fetched.commit !== commit ||
      [...paths, ...Object.keys(fetched.files)].some((file) => !existsSync(path.join(folder, file)))
    );
  } catch {
    return true;
  }
};
if (manifest.homes.some(isOutdated)) {
  const { status } = spawnSync(process.execPath, [FETCH], {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (status !== 0) {
    console.error(`Could not fetch shared files. Run "node ${FETCH}" from the repository root.`);
    process.exit(1);
  }
}

const { runConsoleCliProcess } = await import("../src/cli-process.ts");
await runConsoleCliProcess(process.argv.slice(2));
