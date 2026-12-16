/**
 * Unpack telemetry artifact ZIP archives into normalized JSONL/JSON records
 * and attempt-scoped workflow coverage keys (`<runId>:<attempt>`).
 */

import { normalizeArtifactRecord } from "./artifact-normalizer.ts";
import { extractZipEntries, parseJsonlText } from "./zip-extractor.ts";

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });
const ARTIFACT_NAME_RUN_ATTEMPT_RE = /-(\d+)-(\d+)$/u;

function asObj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parsePositiveIntAttempt(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 1) {
    return Math.floor(raw);
  }
  if (typeof raw === "string" && /^\d+$/u.test(raw.trim())) {
    const parsed = Number(raw.trim());
    if (Number.isSafeInteger(parsed) && parsed >= 1) return parsed;
  }
  return null;
}

function extractRunRefFromArtifactMeta(art: Record<string, unknown>): {
  readonly runId: string | null;
  readonly attempt: number;
} {
  const wfRun = asObj(art.workflow_run);
  const name = typeof art.name === "string" ? art.name.trim() : "";
  const nameMatch = name ? ARTIFACT_NAME_RUN_ATTEMPT_RE.exec(name) : null;
  const runId =
    typeof wfRun?.id === "number" ? String(wfRun.id) : (nameMatch?.[1] ?? null);
  const attempt =
    parsePositiveIntAttempt(wfRun?.run_attempt) ??
    parsePositiveIntAttempt(nameMatch?.[2]) ??
    1;
  return { runId, attempt };
}

function parseJsonEntryRecords(text: string): Record<string, unknown>[] {
  try {
    const parsed = JSON.parse(text) as unknown;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.filter(
      (item): item is Record<string, unknown> => asObj(item) !== null,
    );
  } catch {
    return [];
  }
}

/**
 * Extract attempt-scoped coverage keys (`<runId>:<attempt>`) covered by real OTel spans
 * or `lane-outcome` artifact records so a prior attempt never masks a rerun attempt.
 */
export function collectRunIdsFromRecords(
  records: readonly Record<string, unknown>[],
  fallbackWorkflowRunId: string | null,
  fallbackAttempt = 1,
): { readonly spanRunIds: string[]; readonly laneOutcomeRunIds: string[] } {
  const defaultAttempt = parsePositiveIntAttempt(fallbackAttempt) ?? 1;
  const spanIds = new Set<string>();
  const outcomeIds = new Set<string>();
  let hasAnySpan = false;

  for (const rec of records) {
    if (Array.isArray(rec.resourceSpans)) {
      hasAnySpan = true;
      for (const rs of rec.resourceSpans) {
        const scopes = asObj(rs)?.scopeSpans;
        if (!Array.isArray(scopes)) continue;
        for (const ss of scopes) {
          const spans = asObj(ss)?.spans;
          if (!Array.isArray(spans)) continue;
          for (const sp of spans) {
            const attrs = asObj(sp)?.attributes;
            if (!Array.isArray(attrs)) continue;
            let spanRunId: string | null = null;
            let spanAttempt: number | null = null;
            for (const attrEntry of attrs) {
              const attr = asObj(attrEntry);
              const val = asObj(attr?.value);
              const rawVal = val?.stringValue ?? val?.intValue;
              if (attr?.key === "cicd.pipeline.run.id") {
                if (rawVal !== undefined && String(rawVal).trim() !== "") {
                  spanRunId = String(rawVal).trim();
                }
              } else if (
                attr?.key === "cicd.pipeline.run.attempt" ||
                attr?.key === "automation.run.attempt"
              ) {
                const parsed = parsePositiveIntAttempt(rawVal);
                if (parsed !== null) spanAttempt = parsed;
              }
            }
            if (spanRunId !== null) {
              spanIds.add(`${spanRunId}:${spanAttempt ?? defaultAttempt}`);
            }
          }
        }
      }
      continue;
    }
    if (rec.kind === "lane-outcome" && rec.runId != null) {
      const idStr = String(rec.runId).trim();
      if (!idStr) continue;
      const attempt = parsePositiveIntAttempt(rec.runAttempt) ?? defaultAttempt;
      const key = `${idStr}:${attempt}`;
      outcomeIds.add(key);
      if (typeof rec.traceId === "string" && typeof rec.spanId === "string") {
        spanIds.add(key);
        hasAnySpan = true;
      }
    }
  }

  if (fallbackWorkflowRunId && hasAnySpan && spanIds.size === 0) {
    spanIds.add(`${fallbackWorkflowRunId}:${defaultAttempt}`);
  }
  return { spanRunIds: [...spanIds], laneOutcomeRunIds: [...outcomeIds] };
}

/**
 * Unpack a downloaded telemetry artifact ZIP into normalized JSONL/JSON records and covered run keys.
 */
export function parseTelemetryArtifactZip(
  zipBytes: Uint8Array,
  art: Record<string, unknown>,
  repoKey: string,
): {
  readonly records: readonly Record<string, unknown>[];
  readonly spanRunIds: readonly string[];
  readonly laneOutcomeRunIds: readonly string[];
} {
  const { runId, attempt } = extractRunRefFromArtifactMeta(art);
  const parsedRecords: Record<string, unknown>[] = [];
  for (const entry of extractZipEntries(zipBytes)) {
    const lowerName = entry.name.toLowerCase();
    const rawRecords = lowerName.endsWith(".jsonl")
      ? parseJsonlText(UTF8_DECODER.decode(entry.data))
      : lowerName.endsWith(".json")
        ? parseJsonEntryRecords(UTF8_DECODER.decode(entry.data))
        : null;
    if (!rawRecords) continue;
    for (const rec of rawRecords) {
      if (rec.kind === "kpi-rollup") continue;
      const normalized = normalizeArtifactRecord(rec);
      if (
        lowerName.endsWith(".json") &&
        !Array.isArray(normalized.resourceSpans) &&
        normalized.kind !== "lane-outcome"
      ) {
        continue;
      }
      if (Array.isArray(normalized.resourceSpans)) {
        parsedRecords.push(normalized);
        continue;
      }
      const needsRepo =
        typeof normalized.repository !== "string" ||
        normalized.repository.trim() === "" ||
        normalized.repository.trim().toLowerCase() === "unknown";
      const needsAttempt =
        normalized.kind === "lane-outcome" &&
        parsePositiveIntAttempt(normalized.runAttempt) === null;
      if (needsRepo || needsAttempt) {
        parsedRecords.push(
          Object.freeze({
            ...normalized,
            ...(needsRepo ? { repository: repoKey } : {}),
            ...(needsAttempt ? { runAttempt: attempt } : {}),
          }),
        );
      } else {
        parsedRecords.push(normalized);
      }
    }
  }
  const runIds = collectRunIdsFromRecords(parsedRecords, runId, attempt);
  return Object.freeze({
    records: Object.freeze(parsedRecords),
    spanRunIds: Object.freeze(runIds.spanRunIds),
    laneOutcomeRunIds: Object.freeze(runIds.laneOutcomeRunIds),
  });
}
