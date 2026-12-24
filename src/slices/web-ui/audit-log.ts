import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { scrubSecrets } from "./secret-scrub.ts";

const DEFAULT_MAX_AUDIT_BYTES = 16 * 1024 * 1024;
const AUDIT_FILE_NAME = "audit.v1.jsonl";

type AuditActionKind =
  | "terminal.spawn"
  | "terminal.update"
  | "terminal.park"
  | "terminal.unpark"
  | "terminal.stop"
  | "terminal.resume"
  | "terminal.interrupt"
  | "terminal.delete"
  | "terminal.cleanup"
  | "hil.rerun-job"
  | "hil.async-resume"
  | "hil.dispatch"
  | "hil.signal";

interface AuditLogEntry {
  readonly schemaVersion: 1;
  readonly timestamp: string;
  readonly action: AuditActionKind;
  readonly outcome: "allowed" | "denied" | "failed";
  readonly repository?: string | undefined;
  readonly target?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly reason?: string | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}

interface AuditRecordInput {
  readonly action: AuditActionKind;
  readonly outcome: "allowed" | "denied" | "failed";
  readonly repository?: string | undefined;
  readonly target?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly reason?: string | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}

/** Options configuring the append-only secret-scrubbed audit logger. */
export interface AuditLoggerOptions {
  readonly filePath?: string | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly maxBytes?: number | undefined;
}

/** Append-only secret-scrubbed audit log writer and reader. */
export interface AuditLogger {
  readonly filePath: string;
  readonly record: (input: AuditRecordInput) => AuditLogEntry;
  readonly readRecent: (limit?: number) => readonly AuditLogEntry[];
}

function resolveDefaultAuditLogPath(homeDir = os.homedir()): string {
  return path.join(homeDir, ".cache", "automation-console", AUDIT_FILE_NAME);
}

function rotateIfNeeded(filePath: string, incomingBytes: number, maxBytes: number): void {
  if (!existsSync(filePath)) return;
  try {
    const size = statSync(filePath).size;
    if (size + incomingBytes > maxBytes) {
      renameSync(filePath, `${filePath}.1`);
    }
  } catch {
    void 0;
  }
}

function buildEntry(input: AuditRecordInput, timestamp: string): AuditLogEntry {
  const raw: AuditLogEntry = {
    schemaVersion: 1,
    timestamp,
    action: input.action,
    outcome: input.outcome,
    ...(input.repository ? { repository: input.repository } : {}),
    ...(input.target ? { target: input.target } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.reason ? { reason: input.reason } : {}),
    ...(input.details ? { details: input.details } : {}),
  };
  return Object.freeze(scrubSecrets(raw));
}

/** Create an append-only 0o600 secret-scrubbed JSONL audit logger. */
export function createAuditLogger(options: AuditLoggerOptions = {}): AuditLogger {
  const filePath = options.filePath?.trim() || resolveDefaultAuditLogPath();
  const nowIso = options.nowIso ?? (() => new Date().toISOString());
  const maxBytes = Math.max(4096, options.maxBytes ?? DEFAULT_MAX_AUDIT_BYTES);

  function record(input: AuditRecordInput): AuditLogEntry {
    const entry = buildEntry(input, nowIso());
    const line = `${JSON.stringify(entry)}\n`;
    const dir = path.dirname(filePath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    rotateIfNeeded(filePath, Buffer.byteLength(line, "utf8"), maxBytes);
    appendFileSync(filePath, line, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(filePath, 0o600);
    } catch {
      void 0;
    }
    return entry;
  }

  function readRecent(limit = 100): readonly AuditLogEntry[] {
    if (!existsSync(filePath)) return Object.freeze([]);
    try {
      const lines = readFileSync(filePath, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      const bounded = limit > 0 ? lines.slice(-limit) : lines;
      const entries: AuditLogEntry[] = [];
      for (const line of bounded) {
        try {
          const parsed = JSON.parse(line) as AuditLogEntry;
          if (parsed && parsed.schemaVersion === 1) entries.push(parsed);
        } catch {
          void 0;
        }
      }
      return Object.freeze(entries);
    } catch {
      return Object.freeze([]);
    }
  }

  return Object.freeze({ filePath, record, readRecent });
}
