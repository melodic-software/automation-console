import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";

import { compactObject, errorMessage, isPlainObject, tryParseJson } from "../../shared/guards.ts";
import {
  extractHarnessProblems,
  formatStructuredHarnessProblem,
  normalizeStructuredHarnessProblem,
  type StructuredHarnessProblem,
} from "../../shared/harness-problems.ts";
import { scrubSecretText } from "../../shared/secret-text.ts";
import { readTrimmedStr } from "../../shared/telemetry-usage.ts";
import { resolveSiblingStatePath } from "./artifact-disk-cache.ts";
import { filterRecordsSince } from "./telemetry-since.ts";

export const DEFAULT_PROBLEM_LEDGER_FILENAME = "harness-problems-ledger.jsonl";
export const LOCAL_SIDECAR_REPOSITORY = "local-sidecar";
const MAX_LEDGER_READ_BYTES = 16 * 1024 * 1024;

export interface DurableProblemRecord {
  readonly schemaVersion: 1;
  readonly source: "cloud" | "local-sidecar";
  readonly repository: string;
  readonly stage: string;
  readonly runId?: string | undefined;
  readonly recordedAt?: string | undefined;
  readonly count: number;
  readonly problems: readonly string[];
  readonly structuredProblems?: readonly StructuredHarnessProblem[] | undefined;
}

export interface DurableProblemLedgerOptions {
  readonly ledgerPath: string | null;
  readonly onWarning?: ((repository: string, message: string) => void) | undefined;
}

export interface DurableProblemLedger {
  readonly recordFromTelemetry: (records: readonly Record<string, unknown>[]) => number;
  readonly toTelemetryEvents: () => readonly Record<string, unknown>[];
  readonly size: () => number;
}

export function resolveDefaultProblemLedgerPath(
  cacheFilePath: string | null | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  if (cacheFilePath === null) return null;
  if (typeof cacheFilePath === "string" && cacheFilePath.trim() !== "") {
    return resolveSiblingStatePath(cacheFilePath, undefined, DEFAULT_PROBLEM_LEDGER_FILENAME);
  }
  const stateBase = env.XDG_STATE_HOME?.trim() || path.join(homedir(), ".local", "state");
  return path.join(stateBase, "automation-console", DEFAULT_PROBLEM_LEDGER_FILENAME);
}

export function resolveDefaultLocalSidecarProblemsPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const stateBase = env.XDG_STATE_HOME?.trim() || path.join(homedir(), ".local", "state");
  return path.join(stateBase, "harness-problems", "problems.jsonl");
}

function scrubStructuredProblem(problem: StructuredHarnessProblem): StructuredHarnessProblem {
  return Object.freeze({
    ...problem,
    summary: scrubSecretText(problem.summary),
    ...(problem.tool ? { tool: scrubSecretText(problem.tool) } : {}),
  });
}

function readRunIdToken(raw: unknown): string | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return String(Math.trunc(raw));
  return readTrimmedStr(raw);
}

function ledgerEntryKey(entry: DurableProblemRecord): string {
  return [
    entry.source,
    entry.repository,
    entry.stage,
    entry.runId ?? "",
    entry.recordedAt ?? "",
    entry.count,
    entry.problems.join("\u001f"),
  ].join("\0");
}

function resolveDurableSource(
  raw: Record<string, unknown>,
  firstStructured: StructuredHarnessProblem | undefined,
  defaultSource: "cloud" | "local-sidecar",
): "cloud" | "local-sidecar" {
  const rawSource = readTrimmedStr(raw.source) ?? firstStructured?.source;
  return rawSource === "local-sidecar" ? "local-sidecar" : defaultSource;
}

function toDurableProblemRecord(
  raw: Record<string, unknown>,
  defaultSource: "cloud" | "local-sidecar",
): DurableProblemRecord | null {
  const extracted = extractHarnessProblems(raw);
  const rawProblems = extracted.entries ?? [];
  const rawStructured = extracted.structuredProblems;
  const count = Math.max(rawProblems.length, rawStructured?.length ?? 0, extracted.count ?? 0);
  if (count <= 0) return null;

  const firstStructured = rawStructured?.[0];
  const source = resolveDurableSource(raw, firstStructured, defaultSource);
  const defaultRepo = source === "local-sidecar" ? LOCAL_SIDECAR_REPOSITORY : "unknown";
  const defaultStage = source === "local-sidecar" ? "sidecar" : "unknown";
  const repository =
    readTrimmedStr(raw.repository, raw.repo) ?? firstStructured?.repository ?? defaultRepo;
  const stage = readTrimmedStr(raw.stage, raw.lane) ?? firstStructured?.stage ?? defaultStage;
  const structuredProblems = rawStructured
    ? Object.freeze(rawStructured.map(scrubStructuredProblem))
    : undefined;

  return Object.freeze({
    schemaVersion: 1 as const,
    source,
    repository,
    stage,
    count,
    problems: Object.freeze(rawProblems.map((p) => scrubSecretText(p))),
    ...compactObject({
      runId: readRunIdToken(raw.runId ?? raw.run_id) ?? firstStructured?.runId,
      recordedAt:
        readTrimmedStr(raw.recordedAt, raw.recorded_at, raw.timestamp) ??
        firstStructured?.recordedAt,
      structuredProblems,
    }),
  });
}

function toTelemetryProblemEvent(entry: DurableProblemRecord): Record<string, unknown> {
  return Object.freeze({
    schemaVersion: 1 as const,
    kind: "harness-problem" as const,
    source: entry.source,
    repository: entry.repository,
    stage: entry.stage,
    lane: entry.stage,
    ...(entry.runId ? { runId: entry.runId } : {}),
    ...(entry.recordedAt ? { recordedAt: entry.recordedAt } : {}),
    harnessProblems: entry.problems,
    harnessProblemsCount: entry.count,
    ...(entry.structuredProblems ? { structuredProblems: entry.structuredProblems } : {}),
  });
}

function readJsonlLinesBounded(
  filePath: string,
  label: string,
  onWarning?: (repository: string, message: string) => void,
): readonly Record<string, unknown>[] {
  if (!existsSync(filePath)) return Object.freeze([]);
  try {
    const text = readFileSync(filePath, "utf8");
    const bounded = text.length > MAX_LEDGER_READ_BYTES ? text.slice(-MAX_LEDGER_READ_BYTES) : text;
    const out: Record<string, unknown>[] = [];
    for (const line of bounded.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parsed = tryParseJson(trimmed);
      if (parsed.ok && isPlainObject(parsed.value)) out.push(parsed.value);
    }
    return Object.freeze(out);
  } catch (error) {
    onWarning?.("*", `${label} read failed: ${errorMessage(error)}`);
    return Object.freeze([]);
  }
}

function parseLedgerLine(rec: Record<string, unknown>): DurableProblemRecord | null {
  if (Array.isArray(rec.problems)) {
    const hydrated: Record<string, unknown> = {
      ...rec,
      harnessProblems: rec.problems,
      harnessProblemsCount: rec.count,
    };
    return toDurableProblemRecord(
      hydrated,
      rec.source === "local-sidecar" ? "local-sidecar" : "cloud",
    );
  }
  return toDurableProblemRecord(rec, rec.source === "local-sidecar" ? "local-sidecar" : "cloud");
}

export function readLocalSidecarProblems(options: {
  readonly filePath: string | null;
  readonly onWarning?: ((repository: string, message: string) => void) | undefined;
}): readonly Record<string, unknown>[] {
  if (!options.filePath) return Object.freeze([]);
  const lines = readJsonlLinesBounded(
    options.filePath,
    "local sidecar harness problems",
    options.onWarning,
  );
  const out: Record<string, unknown>[] = [];
  for (const line of lines) {
    const structured = normalizeStructuredHarnessProblem(line);
    const enriched = structured
      ? {
          ...line,
          source: "local-sidecar",
          harnessProblems: [formatStructuredHarnessProblem(structured)],
          structuredProblems: [structured],
          harnessProblemsCount: 1,
        }
      : { ...line, source: "local-sidecar" };
    const entry = toDurableProblemRecord(enriched, "local-sidecar");
    if (entry) out.push(toTelemetryProblemEvent(entry));
  }
  return Object.freeze(out);
}

export function createDurableProblemLedger(
  options: DurableProblemLedgerOptions,
): DurableProblemLedger {
  const entries: DurableProblemRecord[] = [];
  const seenKeys = new Set<string>();

  if (options.ledgerPath) {
    for (const raw of readJsonlLinesBounded(
      options.ledgerPath,
      "durable harness problem ledger",
      options.onWarning,
    )) {
      const parsed = parseLedgerLine(raw);
      if (!parsed) continue;
      const key = ledgerEntryKey(parsed);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      entries.push(parsed);
    }
  }

  function appendLines(newEntries: readonly DurableProblemRecord[]): void {
    if (!options.ledgerPath || newEntries.length === 0) return;
    const body = `${newEntries.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
    try {
      mkdirSync(path.dirname(options.ledgerPath), { recursive: true, mode: 0o700 });
      appendFileSync(options.ledgerPath, body, { encoding: "utf8", mode: 0o600 });
    } catch (error) {
      options.onWarning?.(
        "*",
        `durable harness problem ledger append failed: ${errorMessage(error)}`,
      );
    }
  }

  function recordFromTelemetry(records: readonly Record<string, unknown>[]): number {
    const appended: DurableProblemRecord[] = [];
    for (const rec of records) {
      const entry = toDurableProblemRecord(rec, "cloud");
      if (!entry) continue;
      const key = ledgerEntryKey(entry);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      entries.push(entry);
      appended.push(entry);
    }
    appendLines(appended);
    return appended.length;
  }

  return Object.freeze({
    recordFromTelemetry,
    toTelemetryEvents: () => Object.freeze(entries.map(toTelemetryProblemEvent)),
    size: () => entries.length,
  });
}

export function collectDurableAndLocalProblemEvents(params: {
  readonly combined: readonly Record<string, unknown>[];
  readonly ledger: DurableProblemLedger;
  readonly localProblemsPath: string | null;
  readonly cutoffMs: number | null;
  readonly onWarning?: ((repository: string, message: string) => void) | undefined;
}): readonly Record<string, unknown>[] {
  const localEvents = readLocalSidecarProblems({
    filePath: params.localProblemsPath,
    onWarning: params.onWarning,
  });
  params.ledger.recordFromTelemetry(params.combined);
  params.ledger.recordFromTelemetry(localEvents);

  const presentRunKeys = new Set<string>();
  for (const rec of params.combined) {
    const runId = readRunIdToken(rec.runId);
    const repo = readTrimmedStr(rec.repository, rec.repo);
    const stage = readTrimmedStr(rec.stage, rec.lane);
    if (runId && repo && stage) presentRunKeys.add(`${repo}\0${runId}\0${stage}`);
  }
  const ledgerEvents = params.ledger.toTelemetryEvents().filter((ev) => {
    const runId = readRunIdToken(ev.runId);
    const repo = readTrimmedStr(ev.repository);
    const stage = readTrimmedStr(ev.stage);
    return !(runId && repo && stage && presentRunKeys.has(`${repo}\0${runId}\0${stage}`));
  });
  return filterRecordsSince(ledgerEvents, params.cutoffMs);
}
