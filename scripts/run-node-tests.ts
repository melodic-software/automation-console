import { spawnSync } from "node:child_process";
import os from "node:os";
import process from "node:process";
import { pathToFileURL } from "node:url";

export const DEFAULT_MAX_CONCURRENCY = 4;

const POSITIVE_INTEGER_RE = /^[1-9]\d*$/u;

export function resolveTestConcurrency(
  env: NodeJS.ProcessEnv = process.env,
  availableParallelism: number = os.availableParallelism(),
): number {
  const raw = env.NODE_TEST_CONCURRENCY;
  if (raw === undefined || raw.trim() === "") {
    const cpuCount =
      Number.isFinite(availableParallelism) && availableParallelism >= 1
        ? Math.floor(availableParallelism)
        : 1;
    return Math.max(1, Math.min(DEFAULT_MAX_CONCURRENCY, cpuCount));
  }
  const trimmed = raw.trim();
  if (!POSITIVE_INTEGER_RE.test(trimmed)) {
    throw new RangeError(
      `NODE_TEST_CONCURRENCY must be a positive integer, got ${JSON.stringify(raw)}. Fix: set NODE_TEST_CONCURRENCY to a positive integer (for example 4) or unset it to use the default cap of ${String(DEFAULT_MAX_CONCURRENCY)}.`,
    );
  }
  return Number.parseInt(trimmed, 10);
}

function hasExplicitConcurrencyFlag(argv: readonly string[]): boolean {
  return argv.some((arg) => arg === "--test-concurrency" || arg.startsWith("--test-concurrency="));
}

export function buildNodeTestArgs(argv: readonly string[], concurrency: number): string[] {
  if (hasExplicitConcurrencyFlag(argv)) {
    return ["--test", ...argv];
  }
  return ["--test", `--test-concurrency=${String(concurrency)}`, ...argv];
}

function main(): void {
  const concurrency = resolveTestConcurrency();
  const args = buildNodeTestArgs(process.argv.slice(2), concurrency);
  const result = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (result.error) {
    process.stderr.write(`run-node-tests: ${result.error.message}\n`);
    process.exitCode = 1;
    return;
  }
  if (result.signal) {
    process.kill(process.pid, result.signal);
    return;
  }
  process.exitCode = result.status ?? 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
