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
import { extractOtlpSpanOutcomes } from "../../shared/otlp-span-outcomes.ts";
import { scrubSecretText } from "../../shared/secret-text.ts";
import { readTrimmedStr } from "../../shared/telemetry-usage.ts";
import { resolveSiblingStatePath } from "./artifact-disk-cache.ts";
import { filterRecordsSince } from "./telemetry-since.ts";

export const DEFAULT_PROBLEM_LEDGER_FILENAME = "harness-problems-ledger.jsonl";
export const LOCAL_SIDECAR_REPOSITORY = "local-sidecar";
const MAX_LEDGER_READ_BYTES = 16 * 1024 * 1024;

type ProblemSource = "cloud" | "local-sidecar";

export interface DurableProblemRecord {
  readonly schemaVersion: 1;
  readonly source: ProblemSource;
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
  readonly recordFromTelemetry: (
    records: readonly Record<string, unknown>[],
    source?: ProblemSource,
  ) => number;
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

function scrubOptional(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const clean = scrubSecretText(value).trim();
  return clean || undefined;
}

function scrubStructuredProblem(problem: StructuredHarnessProblem): StructuredHarnessProblem {
  return Object.freeze({
    category: problem.category,
    summary: scrubSecretText(problem.summary),
    ...compactObject({
      schemaVersion: problem.schemaVersion,
      tool: scrubOptional(problem.tool),
      silentFailure: problem.silentFailure,
      runId: scrubOptional(problem.runId),
      stage: scrubOptional(problem.stage),
      recordedAt: scrubOptional(problem.recordedAt),
      repository: scrubOptional(problem.repository),
    }),
  });
}

function readRunIdToken(raw: unknown): string | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return String(Math.trunc(raw));
  return scrubOptional(readTrimmedStr(raw));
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

function expandProblemCandidates(
  records: readonly Record<string, unknown>[],
): readonly Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const rec of records) {
    if (Array.isArray(rec.resourceSpans)) {
      for (const candidate of extractOtlpSpanOutcomes(rec)) out.push(candidate.record);
    } else {
      out.push(rec);
    }
  }
  return out;
}

function toDurableProblemRecord(
  raw: Record<string, unknown>,
  trustedSource: ProblemSource,
): DurableProblemRecord | null {
  const extracted = extractHarnessProblems(raw);
  const rawProblems = extracted.entries ?? [];
  const rawStructured = extracted.structuredProblems;
  const count = Math.max(rawProblems.length, rawStructured?.length ?? 0, extracted.count ?? 0);
  if (count <= 0) return null;

  const firstStructured = rawStructured?.[0];
  const defaultRepo = trustedSource === "local-sidecar" ? LOCAL_SIDECAR_REPOSITORY : "unknown";
  const defaultStage = trustedSource === "local-sidecar" ? "sidecar" : "unknown";
  const repository =
    scrubOptional(readTrimmedStr(raw.repository, raw.repo) ?? firstStructured?.repository) ??
    defaultRepo;
  const stage =
    scrubOptional(readTrimmedStr(raw.stage, raw.lane) ?? firstStructured?.stage) ?? defaultStage;
  const structuredProblems = rawStructured
    ? Object.freeze(rawStructured.map(scrubStructuredProblem))
    : undefined;

  return Object.freeze({
    schemaVersion: 1 as const,
    source: trustedSource,
    repository,
    stage,
    count,
    problems: Object.freeze(rawProblems.map((p) => scrubSecretText(p))),
    ...compactObject({
      runId: readRunIdToken(raw.runId ?? raw.run_id) ?? scrubOptional(firstStructured?.runId),
      recordedAt: scrubOptional(
        readTrimmedStr(raw.recordedAt, raw.recorded_at, raw.timestamp) ??
          firstStructured?.recordedAt,
      ),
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
  const persistedSource: ProblemSource = rec.source === "local-sidecar" ? "local-sidecar" : "cloud";
  if (Array.isArray(rec.problems)) {
    const hydrated: Record<string, unknown> = {
      ...rec,
      harnessProblems: rec.problems,
      harnessProblemsCount: rec.count,
    };
    return toDurableProblemRecord(hydrated, persistedSource);
  }
  return toDurableProblemRecord(rec, persistedSource);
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
          harnessProblems: [formatStructuredHarnessProblem(structured)],
          structuredProblems: [structured],
          harnessProblemsCount: 1,
        }
      : line;
    const entry = toDurableProblemRecord(enriched, "local-sidecar");
    if (entry) out.push(toTelemetryProblemEvent(entry));
  }
  return Object.freeze(out);
}

function tryAppendLedgerLines(
  ledgerPath: string,
  entries: readonly DurableProblemRecord[],
  onWarning?: (repository: string, message: string) => void,
): boolean {
  const body = `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
  try {
    mkdirSync(path.dirname(ledgerPath), { recursive: true, mode: 0o700 });
    appendFileSync(ledgerPath, body, { encoding: "utf8", mode: 0o600 });
    return true;
  } catch (error) {
    onWarning?.("*", `durable harness problem ledger append failed: ${errorMessage(error)}`);
    return false;
  }
}

export function createDurableProblemLedger(
  options: DurableProblemLedgerOptions,
): DurableProblemLedger {
  const entries: DurableProblemRecord[] = [];
  const seenKeys = new Set<string>();
  let pendingDisk: DurableProblemRecord[] = [];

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

  function flushPending(): number {
    if (pendingDisk.length === 0) return 0;
    if (!options.ledgerPath) {
      const count = pendingDisk.length;
      pendingDisk = [];
      return count;
    }
    if (!tryAppendLedgerLines(options.ledgerPath, pendingDisk, options.onWarning)) return 0;
    const count = pendingDisk.length;
    pendingDisk = [];
    return count;
  }

  function recordFromTelemetry(
    records: readonly Record<string, unknown>[],
    source: ProblemSource = "cloud",
  ): number {
    for (const rec of expandProblemCandidates(records)) {
      const entry = toDurableProblemRecord(rec, source);
      if (!entry) continue;
      const key = ledgerEntryKey(entry);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      entries.push(entry);
      pendingDisk.push(entry);
    }
    return flushPending();
  }

  return Object.freeze({
    recordFromTelemetry,
    toTelemetryEvents: () => Object.freeze(entries.map(toTelemetryProblemEvent)),
    size: () => entries.length,
  });
}

function collectPresentCloudLedgerKeys(
  combined: readonly Record<string, unknown>[],
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const rec of expandProblemCandidates(combined)) {
    const entry = toDurableProblemRecord(rec, "cloud");
    if (entry) keys.add(ledgerEntryKey(entry));
  }
  return keys;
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
  params.ledger.recordFromTelemetry(params.combined, "cloud");
  params.ledger.recordFromTelemetry(localEvents, "local-sidecar");

  const presentCloudKeys = collectPresentCloudLedgerKeys(params.combined);
  const ledgerEvents = params.ledger.toTelemetryEvents().filter((ev) => {
    const src: ProblemSource = ev.source === "local-sidecar" ? "local-sidecar" : "cloud";
    if (src !== "cloud") return true;
    const entry = toDurableProblemRecord(ev, "cloud");
    return !entry || !presentCloudKeys.has(ledgerEntryKey(entry));
  });
  return filterRecordsSince(ledgerEvents, params.cutoffMs);
}
