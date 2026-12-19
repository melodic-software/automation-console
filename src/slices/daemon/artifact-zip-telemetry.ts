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
  const runId = typeof wfRun?.id === "number" ? String(wfRun.id) : (nameMatch?.[1] ?? null);
  const attempt =
    parsePositiveIntAttempt(wfRun?.run_attempt) ?? parsePositiveIntAttempt(nameMatch?.[2]) ?? 1;
  return { runId, attempt };
}

function parseJsonEntryRecords(text: string): Record<string, unknown>[] {
  try {
    const parsed = JSON.parse(text) as unknown;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.filter((item): item is Record<string, unknown> => asObj(item) !== null);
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
              if (attr?.key === "cicd.pipeline.run.id" || attr?.key === "automation.run_id") {
                if (rawVal !== undefined && String(rawVal).trim() !== "") {
                  spanRunId = String(rawVal).trim();
                }
              } else if (
                attr?.key === "cicd.pipeline.run.attempt" ||
                attr?.key === "automation.run.attempt" ||
                attr?.key === "automation.run_attempt"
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

function readPositiveUsd(...values: unknown[]): number | null {
  for (const val of values) {
    if (typeof val === "number" && Number.isFinite(val) && val > 0) return val;
    if (typeof val === "string" && val.trim() !== "") {
      const parsed = Number(val.trim());
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return null;
}

function readKpiRollupCostUsd(rec: Record<string, unknown>): number | null {
  const rollupObj = asObj(rec.rollup);
  const nestedTokenUsage = asObj(rollupObj?.tokenUsage);
  const tokenUsage = asObj(rec.tokenUsage);
  return readPositiveUsd(
    nestedTokenUsage?.totalCostUsd,
    tokenUsage?.totalCostUsd,
    rollupObj?.totalCostUsd,
    rec.totalCostUsd,
  );
}

function resourceSpansHasPositiveCost(rec: Record<string, unknown>): boolean {
  if (!Array.isArray(rec.resourceSpans)) return false;
  for (const rs of rec.resourceSpans) {
    const scopes = asObj(rs)?.scopeSpans;
    if (!Array.isArray(scopes)) continue;
    for (const ss of scopes) {
      const spans = asObj(ss)?.spans;
      if (!Array.isArray(spans)) continue;
      for (const sp of spans) {
        const attrs = asObj(sp)?.attributes;
        if (!Array.isArray(attrs)) continue;
        for (const attrEntry of attrs) {
          const attr = asObj(attrEntry);
          if (attr?.key !== "automation.cost_usd" && attr?.key !== "gen_ai.usage.cost_usd") {
            continue;
          }
          const val = asObj(attr.value);
          if (readPositiveUsd(val?.doubleValue, val?.intValue, val?.stringValue) !== null) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

function backfillSingleSpanCost(records: Record<string, unknown>[], costUsd: number): void {
  const spanLocations: { rsIdx: number; rIdx: number; sIdx: number; spIdx: number }[] = [];
  for (let rsIdx = 0; rsIdx < records.length; rsIdx += 1) {
    const rec = records[rsIdx];
    if (!rec || !Array.isArray(rec.resourceSpans)) continue;
    for (let rIdx = 0; rIdx < rec.resourceSpans.length; rIdx += 1) {
      const scopes = asObj(rec.resourceSpans[rIdx])?.scopeSpans;
      if (!Array.isArray(scopes)) continue;
      for (let sIdx = 0; sIdx < scopes.length; sIdx += 1) {
        const spans = asObj(scopes[sIdx])?.spans;
        if (!Array.isArray(spans)) continue;
        for (let spIdx = 0; spIdx < spans.length; spIdx += 1) {
          if (asObj(spans[spIdx])) spanLocations.push({ rsIdx, rIdx, sIdx, spIdx });
        }
      }
    }
  }
  if (spanLocations.length !== 1) return;
  const loc = spanLocations[0];
  if (!loc) return;
  const rec = records[loc.rsIdx];
  if (!rec || !Array.isArray(rec.resourceSpans)) return;
  const nextResourceSpans = rec.resourceSpans.map((rsEntry, rIdx) => {
    const rs = asObj(rsEntry);
    if (rIdx !== loc.rIdx || !rs || !Array.isArray(rs.scopeSpans)) return rsEntry;
    const nextScopeSpans = rs.scopeSpans.map((ssEntry, sIdx) => {
      const ss = asObj(ssEntry);
      if (sIdx !== loc.sIdx || !ss || !Array.isArray(ss.spans)) return ssEntry;
      const nextSpans = ss.spans.map((spEntry, spIdx) => {
        const sp = asObj(spEntry);
        if (spIdx !== loc.spIdx || !sp) return spEntry;
        const attrs = Array.isArray(sp.attributes) ? sp.attributes : [];
        return Object.freeze({
          ...sp,
          attributes: Object.freeze([
            ...attrs,
            Object.freeze({
              key: "automation.cost_usd",
              value: Object.freeze({ doubleValue: costUsd }),
            }),
          ]),
        });
      });
      return Object.freeze({ ...ss, spans: Object.freeze(nextSpans) });
    });
    return Object.freeze({ ...rs, scopeSpans: Object.freeze(nextScopeSpans) });
  });
  records[loc.rsIdx] = Object.freeze({ ...rec, resourceSpans: Object.freeze(nextResourceSpans) });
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
  let rollupCostUsd: number | null = null;
  for (const entry of extractZipEntries(zipBytes)) {
    const lowerName = entry.name.toLowerCase();
    const rawRecords = lowerName.endsWith(".jsonl")
      ? parseJsonlText(UTF8_DECODER.decode(entry.data))
      : lowerName.endsWith(".json")
        ? parseJsonEntryRecords(UTF8_DECODER.decode(entry.data))
        : null;
    if (!rawRecords) continue;
    for (const rec of rawRecords) {
      if (rec.kind === "kpi-rollup") {
        const cost = readKpiRollupCostUsd(rec);
        if (cost !== null && rollupCostUsd === null) rollupCostUsd = cost;
        continue;
      }
      const normalized = normalizeArtifactRecord(rec);
      if (
        lowerName.endsWith("rollup.jsonl") &&
        !Array.isArray(normalized.resourceSpans) &&
        normalized.kind !== "lane-outcome"
      ) {
        const cost = readKpiRollupCostUsd(rec);
        if (cost !== null && rollupCostUsd === null) rollupCostUsd = cost;
        continue;
      }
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
  if (rollupCostUsd !== null) {
    const outcomeIndices: number[] = [];
    let hasExistingCost = false;
    for (let i = 0; i < parsedRecords.length; i += 1) {
      const rec = parsedRecords[i];
      if (!rec) continue;
      if (Array.isArray(rec.resourceSpans)) {
        if (resourceSpansHasPositiveCost(rec)) hasExistingCost = true;
      } else if (rec.kind === "lane-outcome") {
        outcomeIndices.push(i);
        if (readPositiveUsd(rec.costUsd) !== null) hasExistingCost = true;
      }
    }
    if (!hasExistingCost && outcomeIndices.length === 1) {
      const targetIdx = outcomeIndices[0];
      const target = targetIdx === undefined ? undefined : parsedRecords[targetIdx];
      if (targetIdx !== undefined && target) {
        parsedRecords[targetIdx] = Object.freeze({ ...target, costUsd: rollupCostUsd });
      }
    } else if (!hasExistingCost && outcomeIndices.length === 0) {
      backfillSingleSpanCost(parsedRecords, rollupCostUsd);
    }
  }
  const runIds = collectRunIdsFromRecords(parsedRecords, runId, attempt);
  return Object.freeze({
    records: Object.freeze(parsedRecords),
    spanRunIds: Object.freeze(runIds.spanRunIds),
    laneOutcomeRunIds: Object.freeze(runIds.laneOutcomeRunIds),
  });
}
