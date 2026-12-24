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

const MAX_SNAPSHOT_LINES = 200;
const MAX_ERROR_LINES = 60;
const MAX_SNAPSHOT_CHARS = 32_768;

const STRIPPED_CHILD_ENV_KEYS = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "GITHUB_PAT",
  "AUTOMATION_CONSOLE_TOKEN",
  "AUTOMATION_CONSOLE_CSRF_TOKEN",
  "AUTOMATION_CONSOLE_OTLP_TOKEN",
]);

/** Build a child process environment with console GitHub and auth tokens stripped. */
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

/** Live pane metadata queried from `tmux list-panes`. */
export interface LiveTmuxPaneInfo {
  readonly tmuxName: string;
  readonly paneDead: boolean;
  readonly exitCode: number | null;
  readonly currentPath: string | null;
  readonly panePid: number | null;
  readonly attachedClients: number;
}

/** Injectable tmux command executor using literal argv arrays (`shell: false`). */
export type TmuxExecImpl = (
  socketName: string,
  args: readonly string[],
  options?: { readonly allowFail?: boolean | undefined; readonly cwd?: string | undefined },
) => string | null;

/** Default tmux command runner executing literal argv arrays with shell disabled. */
export function defaultRunTmux(
  socketName: string,
  args: readonly string[],
  options: { readonly allowFail?: boolean | undefined; readonly cwd?: string | undefined } = {},
): string | null {
  try {
    return execFileSync("tmux", ["-u", "-L", socketName, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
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

/** Atomically configure global tmux fidelity options before creating the session pane. */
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

function parseDeadExitCode(
  deadStatus: string | undefined,
  deadSignal: string | undefined,
): number | null {
  if (deadStatus && Number.isFinite(Number(deadStatus))) return Number(deadStatus);
  if (deadSignal && Number.isFinite(Number(deadSignal))) return 128 + Number(deadSignal);
  return null;
}

// tmux before 3.6 can lose the SIGCHLD of a dead pane and then never reports its status; the end of
// any other child makes it reap both: https://github.com/tmux/tmux/issues/4559
function reapAndReadDeadExitCode(
  runTmux: TmuxExecImpl,
  socketName: string,
  paneId: string,
): number | null {
  const out = runTmux(
    socketName,
    [
      "run-shell",
      "true",
      ";",
      "display-message",
      "-p",
      "-t",
      paneId,
      "#{pane_dead_status}\t#{pane_dead_signal}",
    ],
    { allowFail: true },
  );
  const [deadStatus, deadSignal] = (out ?? "").split("\n", 1)[0]?.split("\t") ?? [];
  return parseDeadExitCode(deadStatus, deadSignal);
}

function readPrintedExitCode(
  runTmux: TmuxExecImpl,
  socketName: string,
  paneId: string,
): number | null {
  const snap = capturePaneText(runTmux, socketName, paneId, 10);
  const match = snap ? /Pane is dead \(status (\d+)/u.exec(snap) : null;
  return match?.[1] ? Number(match[1]) : null;
}

function resolveDeadExitCode(
  runTmux: TmuxExecImpl,
  socketName: string,
  pane: {
    readonly paneId: string | undefined;
    readonly deadStatus: string | undefined;
    readonly deadSignal: string | undefined;
  },
): number | null {
  const reported = parseDeadExitCode(pane.deadStatus, pane.deadSignal);
  if (reported !== null || !pane.paneId) return reported;
  return (
    reapAndReadDeadExitCode(runTmux, socketName, pane.paneId) ??
    readPrintedExitCode(runTmux, socketName, pane.paneId)
  );
}

/** Query live tmux panes across the isolated socket. */
export function queryLiveTmuxPanes(
  runTmux: TmuxExecImpl,
  socketName: string,
): Map<string, LiveTmuxPaneInfo> {
  const format = [
    "#{session_name}",
    "#{pane_dead}",
    "#{pane_dead_status}",
    "#{pane_dead_signal}",
    "#{pane_current_path}",
    "#{pane_pid}",
    "#{session_attached}",
    "#{pane_id}",
  ].join("\t");
  const out = runTmux(socketName, ["list-panes", "-a", "-F", format], { allowFail: true });
  const byName = new Map<string, LiveTmuxPaneInfo>();
  if (!out) return byName;
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    const [name, dead, deadStatus, deadSignal, currentPath, pid, attached, paneId] =
      line.split("\t");
    if (!name || byName.has(name)) continue;
    const paneDead = dead === "1";
    byName.set(name, {
      tmuxName: name,
      paneDead,
      exitCode: paneDead
        ? resolveDeadExitCode(runTmux, socketName, { paneId, deadStatus, deadSignal })
        : null,
      currentPath: currentPath || null,
      panePid: pid ? Number(pid) : null,
      attachedClients: Number(attached) || 0,
    });
  }
  return byName;
}

/** Capture bounded tail text from a tmux pane. */
export function capturePaneText(
  runTmux: TmuxExecImpl,
  socketName: string,
  target: string,
  lines = MAX_SNAPSHOT_LINES,
): string | null {
  const captured = runTmux(
    socketName,
    ["capture-pane", "-p", "-J", "-S", `-${lines}`, "-t", target],
    {
      allowFail: true,
    },
  );
  if (captured === null) return null;
  const trimmed = scrubSecretText(captured.trimEnd());
  return trimmed.length > MAX_SNAPSHOT_CHARS ? trimmed.slice(-MAX_SNAPSHOT_CHARS) : trimmed;
}

/** Capture bounded diagnostic tail lines for exited sessions. */
export function capturePaneErrorTail(
  runTmux: TmuxExecImpl,
  socketName: string,
  tmuxName: string,
): string | null {
  return capturePaneText(runTmux, socketName, tmuxName, MAX_ERROR_LINES);
}

/** Atomically persist a JSON file with 0o600 permissions inside a 0o700 directory. */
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

/** Read raw session ledger entries from disk, tolerating missing or corrupt files. */
export function readRawLedgerSessions(filePath: string): Record<string, unknown>[] {
  if (!existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (isPlainObject(raw) && Array.isArray(raw.sessions)) {
      return raw.sessions.filter(isPlainObject);
    }
  } catch {
    void 0;
  }
  return [];
}

/** Validate and normalize a session working directory, expanding `~`. */
export function sanitizeSessionCwd(rawCwd: unknown, fallbackCwd: string): string {
  const raw = typeof rawCwd === "string" ? rawCwd.trim() : "";
  const expanded =
    raw === "~" ? os.homedir() : raw.startsWith("~/") ? path.join(os.homedir(), raw.slice(2)) : raw;
  const candidate = expanded ? path.resolve(expanded) : fallbackCwd;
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

/** Capture a point-in-time LocalCapacitySnapshot for CapacityGuardPort pre-flight checks. */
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
