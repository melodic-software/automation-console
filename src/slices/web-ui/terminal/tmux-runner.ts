import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { scrubSecretText } from "../secret-scrub.ts";
import type { LocalCapacitySnapshot } from "../terminal-shared.ts";
import { isPlainObject } from "../terminal-shared.ts";
import { expandHomePath, readJsonRecord } from "./local-files.ts";

const MAX_SNAPSHOT_LINES = 200;
const MAX_ERROR_LINES = 60;
const MAX_SNAPSHOT_CHARS = 32_768;
const TMUX_COMMAND_TIMEOUT_MS = 5000;

const STRIPPED_CHILD_ENV_KEYS = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "GITHUB_PAT",
  "AUTOMATION_CONSOLE_TOKEN",
  "AUTOMATION_CONSOLE_CSRF_TOKEN",
  "AUTOMATION_CONSOLE_OTLP_TOKEN",
  "AUTOMATION_CONSOLE_EVENT_TOKEN",
]);

export function sanitizeChildEnv(
  sourceEnv: Readonly<Record<string, string | undefined>> = process.env,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(sourceEnv)) {
    if (v !== undefined && !STRIPPED_CHILD_ENV_KEYS.has(k.toUpperCase())) {
      out[k] = v;
    }
  }
  return out;
}

export type TmuxExecImpl = (
  socketName: string,
  args: readonly string[],
  options?: { readonly allowFail?: boolean | undefined; readonly cwd?: string | undefined },
) => string | null;

export function defaultRunTmux(
  socketName: string,
  args: readonly string[],
  options: { readonly allowFail?: boolean | undefined; readonly cwd?: string | undefined } = {},
): string | null {
  try {
    return execFileSync("tmux", ["-u", "-L", socketName, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: TMUX_COMMAND_TIMEOUT_MS,
      shell: false,
      env: sanitizeChildEnv(process.env),
      ...(options.cwd ? { cwd: options.cwd } : {}),
    });
  } catch (error) {
    if (options.allowFail) return null;
    const errObj = error as { readonly stderr?: unknown; readonly message?: string };
    const stderr = errObj?.stderr ? String(errObj.stderr).trim() : "";
    const msg = stderr || errObj?.message || "unknown error";
    throw new Error(`tmux -L ${socketName} ${args[0] ?? ""} failed: ${msg}`);
  }
}

/** Escape trailing semicolons so tmux does not split an argument as a command separator. */
export function escapeTmuxCommandArg(arg: string): string {
  return arg.endsWith(";") ? `${arg.slice(0, -1)}\\;` : arg;
}

/** Ensure tmux receives >= 2 exec argv elements (no `/bin/sh` splitting) with safe `;` escaping. */
export function normalizeTmuxExecArgv(argv: readonly string[]): readonly string[] {
  const safe = argv.map(escapeTmuxCommandArg);
  return safe.length === 1 ? ["/usr/bin/env", safe[0] ?? "/bin/sh"] : safe;
}

export function startTmuxSessionWithOptions(params: {
  readonly runTmux: TmuxExecImpl;
  readonly socketName: string;
  readonly tmuxName: string;
  readonly cwd: string;
  readonly argv: readonly string[];
}): void {
  const { runTmux, socketName, tmuxName, cwd, argv } = params;
  const execArgv = normalizeTmuxExecArgv(argv);
  runTmux(
    socketName,
    [
      "start-server",
      ";",
      "set-window-option",
      "-g",
      "remain-on-exit",
      "on",
      ";",
      "set-option",
      "-g",
      "history-limit",
      "50000",
      ";",
      "set-option",
      "-g",
      "default-terminal",
      "tmux-256color",
      ";",
      "set-option",
      "-as",
      "terminal-overrides",
      ",xterm-256color:Tc",
      ";",
      "set-option",
      "-sg",
      "escape-time",
      "10",
      ";",
      "set-option",
      "-g",
      "focus-events",
      "on",
      ";",
      "set-option",
      "-g",
      "window-size",
      "latest",
      ";",
      "set-window-option",
      "-g",
      "aggressive-resize",
      "on",
      ";",
      "set-option",
      "-g",
      "status",
      "off",
      ";",
      "new-session",
      "-d",
      "-s",
      tmuxName,
      "-x",
      "120",
      "-y",
      "36",
      "--",
      ...execArgv,
    ],
    { cwd },
  );
  runTmux(socketName, ["set-option", "-t", tmuxName, "mouse", "on"], { allowFail: true });
}

export function capturePaneText(
  runTmux: TmuxExecImpl,
  socketName: string,
  target: string,
  lines = MAX_SNAPSHOT_LINES,
): string | null {
  const captured = runTmux(
    socketName,
    ["capture-pane", "-p", "-J", "-S", `-${lines}`, "-t", target],
    { allowFail: true },
  );
  if (captured === null) return null;
  const trimmed = scrubSecretText(captured.trimEnd());
  return trimmed.length > MAX_SNAPSHOT_CHARS ? trimmed.slice(-MAX_SNAPSHOT_CHARS) : trimmed;
}

export function capturePaneErrorTail(
  runTmux: TmuxExecImpl,
  socketName: string,
  target: string,
): string | null {
  return capturePaneText(runTmux, socketName, target, MAX_ERROR_LINES);
}

export function writeAtomicLedgerJson(filePath: string, payload: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  renameSync(tmpPath, filePath);
  try {
    chmodSync(filePath, 0o600);
  } catch {
    void 0;
  }
}

export function readRawLedgerSessions(filePath: string): Record<string, unknown>[] {
  const { sessions } = readJsonRecord(filePath);
  return Array.isArray(sessions) ? sessions.filter(isPlainObject) : [];
}

export function sanitizeSessionCwd(rawCwd: unknown, fallbackCwd: string): string {
  const raw = typeof rawCwd === "string" ? rawCwd.trim() : "";
  const candidate = raw ? path.resolve(expandHomePath(raw, os.homedir())) : fallbackCwd;
  if (candidate.includes("#")) {
    throw new RangeError("Working directory must not contain '#' characters");
  }
  if (!existsSync(candidate) || !statSync(candidate).isDirectory()) {
    throw new RangeError(`Working directory does not exist or is not a directory: ${candidate}`);
  }
  return candidate;
}

function readFreeDiskBytes(targetPath: string): number | null {
  try {
    const stats = statfsSync(targetPath);
    return Math.floor(Number(stats.bavail) * Number(stats.bsize));
  } catch {
    return null;
  }
}

function readLinuxAvailableMemBytes(): {
  readonly total: number;
  readonly available: number;
  readonly source: "linux-proc" | "os-fallback";
} {
  try {
    const text = readFileSync("/proc/meminfo", "utf8");
    const totalMatch = /^MemTotal:\s*(\d+)\s*kB$/mu.exec(text);
    const availMatch = /^MemAvailable:\s*(\d+)\s*kB$/mu.exec(text);
    if (totalMatch?.[1] && availMatch?.[1]) {
      return {
        total: Number.parseInt(totalMatch[1], 10) * 1024,
        available: Number.parseInt(availMatch[1], 10) * 1024,
        source: "linux-proc",
      };
    }
  } catch {
    void 0;
  }
  return { total: os.totalmem(), available: os.freemem(), source: "os-fallback" };
}

export function probeHostCapacitySnapshot(
  worktreesPath: string,
  activeLocalAgents: number,
  nowIso = new Date().toISOString(),
): LocalCapacitySnapshot {
  const cpuCount = Math.max(1, os.cpus().length);
  const loadAvg1m = Math.max(0, os.loadavg()[0] ?? 0);
  const mem = readLinuxAvailableMemBytes();
  return Object.freeze({
    observedAt: nowIso,
    cpuCount,
    loadAvg1m: Math.round(loadAvg1m * 100) / 100,
    cpuUtilizationRatio: Math.min(1, loadAvg1m / cpuCount),
    memTotalBytes: mem.total,
    memAvailableBytes: mem.available,
    memAvailableRatio: mem.total > 0 ? mem.available / mem.total : 0,
    worktreesPath,
    worktreesFreeBytes: readFreeDiskBytes(worktreesPath),
    tmpFreeBytes: readFreeDiskBytes(os.tmpdir()),
    activeLocalAgents,
    source: mem.source,
  });
}
