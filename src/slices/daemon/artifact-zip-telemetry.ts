/**
 * Unpack telemetry artifact ZIP archives into normalized JSONL/JSON records
 * and attempt-scoped workflow coverage keys (`<runId>:<attempt>`).
 */

import { normalizeArtifactRecord } from "./artifact-normalizer.ts";
import { isDevExArtifactRecord } from "./devex-event-mappers.ts";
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

const SPAN_RUN_ID_KEYS = new Set(["cicd.pipeline.run.id", "automation.run_id"]);
const SPAN_ATTEMPT_KEYS = new Set([
  "cicd.pipeline.run.attempt",
  "automation.run.attempt",
  "automation.run_attempt",
]);

interface SpanLocation {
  readonly rsIdx: number;
  readonly rIdx: number;
  readonly sIdx: number;
  readonly spIdx: number;
}

function collectScopeSpans(scopeEntry: unknown, out: Record<string, unknown>[]): void {
  const spans = asObj(scopeEntry)?.spans;
  if (!Array.isArray(spans)) return;
  for (const sp of spans) {
    const obj = asObj(sp);
    if (obj) out.push(obj);
  }
}

function collectResourceSpansList(resourceSpans: readonly unknown[]): Record<string, unknown>[] {
  const spans: Record<string, unknown>[] = [];
  for (const rs of resourceSpans) {
    const scopes = asObj(rs)?.scopeSpans;
    if (!Array.isArray(scopes)) continue;
    for (const ss of scopes) {
      collectScopeSpans(ss, spans);
    }
  }
  return spans;
}

function extractSpanRunKey(sp: Record<string, unknown>, defaultAttempt: number): string | null {
  if (!Array.isArray(sp.attributes)) return null;
  let spanRunId: string | null = null;
  let spanAttempt: number | null = null;
  for (const attrEntry of sp.attributes) {
    const attr = asObj(attrEntry);
    const key = typeof attr?.key === "string" ? attr.key : "";
    const val = asObj(attr?.value);
    const rawVal = val?.stringValue ?? val?.intValue;
    if (SPAN_RUN_ID_KEYS.has(key) && rawVal !== undefined && String(rawVal).trim() !== "") {
      spanRunId = String(rawVal).trim();
    } else if (SPAN_ATTEMPT_KEYS.has(key)) {
      const parsed = parsePositiveIntAttempt(rawVal);
      if (parsed !== null) spanAttempt = parsed;
    }
  }
  return spanRunId === null ? null : `${spanRunId}:${spanAttempt ?? defaultAttempt}`;
}

function collectOutcomeRunKey(
  rec: Record<string, unknown>,
  defaultAttempt: number,
  outcomeIds: Set<string>,
  spanIds: Set<string>,
): boolean {
  if (rec.kind !== "lane-outcome" || rec.runId == null) return false;
  const idStr = String(rec.runId).trim();
  if (!idStr) return false;
  const key = `${idStr}:${parsePositiveIntAttempt(rec.runAttempt) ?? defaultAttempt}`;
  outcomeIds.add(key);
  if (typeof rec.traceId === "string" && typeof rec.spanId === "string") {
    spanIds.add(key);
    return true;
  }
  return false;
}

/**
 * Extract attempt-scoped coverage keys (`<runId>:<attempt>`) covered by real OTel spans
 * or `lane-outcome` artifact records so a prior attempt never masks a rerun attempt.
 */
function collectRunIdsFromRecords(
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
      for (const sp of collectResourceSpansList(rec.resourceSpans)) {
        const key = extractSpanRunKey(sp, defaultAttempt);
        if (key !== null) spanIds.add(key);
      }
      continue;
    }
    if (collectOutcomeRunKey(rec, defaultAttempt, outcomeIds, spanIds)) {
      hasAnySpan = true;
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

function isPositiveCostAttr(attrEntry: unknown): boolean {
  const attr = asObj(attrEntry);
  if (attr?.key !== "automation.cost_usd" && attr?.key !== "gen_ai.usage.cost_usd") {
    return false;
  }
  const val = asObj(attr.value);
  return readPositiveUsd(val?.doubleValue, val?.intValue, val?.stringValue) !== null;
}

function resourceSpansHasPositiveCost(rec: Record<string, unknown>): boolean {
  if (!Array.isArray(rec.resourceSpans)) return false;
  return collectResourceSpansList(rec.resourceSpans).some(
    (sp) => Array.isArray(sp.attributes) && sp.attributes.some(isPositiveCostAttr),
  );
}

function collectScopeSpanLocations(
  spans: readonly unknown[],
  rsIdx: number,
  rIdx: number,
  sIdx: number,
  out: SpanLocation[],
): void {
  for (let spIdx = 0; spIdx < spans.length; spIdx += 1) {
    if (asObj(spans[spIdx])) out.push({ rsIdx, rIdx, sIdx, spIdx });
  }
}

function collectRecordSpanLocations(
  resourceSpans: readonly unknown[],
  rsIdx: number,
  out: SpanLocation[],
): void {
  for (let rIdx = 0; rIdx < resourceSpans.length; rIdx += 1) {
    const scopes = asObj(resourceSpans[rIdx])?.scopeSpans;
    if (!Array.isArray(scopes)) continue;
    for (let sIdx = 0; sIdx < scopes.length; sIdx += 1) {
      const spans = asObj(scopes[sIdx])?.spans;
      if (Array.isArray(spans)) collectScopeSpanLocations(spans, rsIdx, rIdx, sIdx, out);
    }
  }
}

function findSingleSpanLocation(records: readonly Record<string, unknown>[]): SpanLocation | null {
  const spanLocations: SpanLocation[] = [];
  for (let rsIdx = 0; rsIdx < records.length; rsIdx += 1) {
    const rec = records[rsIdx];
    if (rec && Array.isArray(rec.resourceSpans)) {
      collectRecordSpanLocations(rec.resourceSpans, rsIdx, spanLocations);
    }
  }
  return spanLocations.length === 1 ? (spanLocations[0] ?? null) : null;
}

function appendCostAttrToSpan(
  sp: Record<string, unknown>,
  costUsd: number,
): Record<string, unknown> {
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
}

function replaceScopeSpan(ssEntry: unknown, targetSpIdx: number, costUsd: number): unknown {
  const ss = asObj(ssEntry);
  if (!ss || !Array.isArray(ss.spans)) return ssEntry;
  const nextSpans = ss.spans.map((spEntry, spIdx) => {
    const sp = asObj(spEntry);
    return spIdx === targetSpIdx && sp ? appendCostAttrToSpan(sp, costUsd) : spEntry;
  });
  return Object.freeze({ ...ss, spans: Object.freeze(nextSpans) });
}

function replaceResourceSpan(rsEntry: unknown, loc: SpanLocation, costUsd: number): unknown {
  const rs = asObj(rsEntry);
  if (!rs || !Array.isArray(rs.scopeSpans)) return rsEntry;
  const nextScopeSpans = rs.scopeSpans.map((ssEntry, sIdx) =>
    sIdx === loc.sIdx ? replaceScopeSpan(ssEntry, loc.spIdx, costUsd) : ssEntry,
  );
  return Object.freeze({ ...rs, scopeSpans: Object.freeze(nextScopeSpans) });
}

function backfillSingleSpanCost(records: Record<string, unknown>[], costUsd: number): void {
  const loc = findSingleSpanLocation(records);
  if (!loc) return;
  const rec = records[loc.rsIdx];
  if (!rec || !Array.isArray(rec.resourceSpans)) return;
  const nextResourceSpans = rec.resourceSpans.map((rsEntry, rIdx) =>
    rIdx === loc.rIdx ? replaceResourceSpan(rsEntry, loc, costUsd) : rsEntry,
  );
  records[loc.rsIdx] = Object.freeze({ ...rec, resourceSpans: Object.freeze(nextResourceSpans) });
}

function decodeZipEntryRecords(
  lowerName: string,
  data: Uint8Array,
): Record<string, unknown>[] | null {
  if (lowerName.endsWith(".jsonl")) return parseJsonlText(UTF8_DECODER.decode(data));
  if (lowerName.endsWith(".json")) return parseJsonEntryRecords(UTF8_DECODER.decode(data));
  return null;
}

function enrichNormalizedRecord(
  normalized: Record<string, unknown>,
  repoKey: string,
  attempt: number,
): Record<string, unknown> {
  const needsRepo =
    typeof normalized.repository !== "string" ||
    normalized.repository.trim() === "" ||
    normalized.repository.trim().toLowerCase() === "unknown";
  const needsAttempt =
    normalized.kind === "lane-outcome" && parsePositiveIntAttempt(normalized.runAttempt) === null;
  if (!needsRepo && !needsAttempt) return normalized;
  return Object.freeze({
    ...normalized,
    ...(needsRepo ? { repository: repoKey } : {}),
    ...(needsAttempt ? { runAttempt: attempt } : {}),
  });
}

function processZipRecord(
  rec: Record<string, unknown>,
  lowerName: string,
  repoKey: string,
  attempt: number,
  parsedRecords: Record<string, unknown>[],
): number | null {
  if (rec.kind === "kpi-rollup") return readKpiRollupCostUsd(rec);
  const normalized = normalizeArtifactRecord(rec);
  const isSpanOrOutcome =
    Array.isArray(normalized.resourceSpans) ||
    normalized.kind === "lane-outcome" ||
    isDevExArtifactRecord(normalized);
  if (lowerName.endsWith("rollup.jsonl") && !isSpanOrOutcome) {
    return readKpiRollupCostUsd(rec);
  }
  if (lowerName.endsWith(".json") && !isSpanOrOutcome) return null;
  parsedRecords.push(
    Array.isArray(normalized.resourceSpans)
      ? normalized
      : enrichNormalizedRecord(normalized, repoKey, attempt),
  );
  return null;
}

function recordHasPositiveCost(rec: Record<string, unknown>): boolean {
  if (Array.isArray(rec.resourceSpans)) return resourceSpansHasPositiveCost(rec);
  return rec.kind === "lane-outcome" && readPositiveUsd(rec.costUsd) !== null;
}

function applyRollupCostBackfill(
  parsedRecords: Record<string, unknown>[],
  rollupCostUsd: number,
): void {
  if (parsedRecords.some(recordHasPositiveCost)) return;
  const outcomeIndices: number[] = [];
  for (let i = 0; i < parsedRecords.length; i += 1) {
    const rec = parsedRecords[i];
    if (rec && !Array.isArray(rec.resourceSpans) && rec.kind === "lane-outcome") {
      outcomeIndices.push(i);
    }
  }
  if (outcomeIndices.length === 0) {
    backfillSingleSpanCost(parsedRecords, rollupCostUsd);
    return;
  }
  if (outcomeIndices.length !== 1) return;
  const targetIdx = outcomeIndices[0];
  const target = targetIdx === undefined ? undefined : parsedRecords[targetIdx];
  if (targetIdx !== undefined && target) {
    parsedRecords[targetIdx] = Object.freeze({ ...target, costUsd: rollupCostUsd });
  }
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
    const rawRecords = decodeZipEntryRecords(lowerName, entry.data);
    if (!rawRecords) continue;
    for (const rec of rawRecords) {
      const cost = processZipRecord(rec, lowerName, repoKey, attempt, parsedRecords);
      if (cost !== null && rollupCostUsd === null) rollupCostUsd = cost;
    }
  }
  if (rollupCostUsd !== null) applyRollupCostBackfill(parsedRecords, rollupCostUsd);

  const runIds = collectRunIdsFromRecords(parsedRecords, runId, attempt);
  return Object.freeze({
    records: Object.freeze(parsedRecords),
    spanRunIds: Object.freeze(runIds.spanRunIds),
    laneOutcomeRunIds: Object.freeze(runIds.laneOutcomeRunIds),
  });
}
