import { asObj } from "../../shared/telemetry-usage.ts";
import { normalizeArtifactRecord } from "./artifact-normalizer.ts";
import { isDevExArtifactRecord } from "./devex-event-mappers.ts";
import {
  collectRecordSpans,
  mapRecordSpans,
  parsePositiveRunAttempt,
  readSpanRunRef,
} from "./otlp-record-spans.ts";
import { dedupeAndMergeOutcomeRecords } from "./outcome-dedupe.ts";
import { extractZipEntries, parseJsonlText } from "./zip-extractor.ts";

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });
const ARTIFACT_NAME_RUN_ATTEMPT_RE = /-(\d+)-(\d+)$/u;

function extractRunRefFromArtifactMeta(art: Record<string, unknown>): {
  readonly runId: string | null;
  readonly attempt: number;
} {
  const wfRun = asObj(art.workflow_run);
  const name = typeof art.name === "string" ? art.name.trim() : "";
  const nameMatch = name ? ARTIFACT_NAME_RUN_ATTEMPT_RE.exec(name) : null;
  const runId = typeof wfRun?.id === "number" ? String(wfRun.id) : (nameMatch?.[1] ?? null);
  const attempt =
    parsePositiveRunAttempt(wfRun?.run_attempt) ?? parsePositiveRunAttempt(nameMatch?.[2]) ?? 1;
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

function collectSpanRunKeys(
  rec: Record<string, unknown>,
  defaultAttempt: number,
  spanIds: Set<string>,
): void {
  for (const sp of collectRecordSpans(rec)) {
    const ref = readSpanRunRef(sp.attributes);
    if (ref) spanIds.add(`${ref.runId}:${ref.attempt ?? defaultAttempt}`);
  }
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
  const key = `${idStr}:${parsePositiveRunAttempt(rec.runAttempt) ?? defaultAttempt}`;
  outcomeIds.add(key);
  if (typeof rec.traceId === "string" && typeof rec.spanId === "string") {
    spanIds.add(key);
    return true;
  }
  return false;
}

function collectRunIdsFromRecords(
  records: readonly Record<string, unknown>[],
  fallbackWorkflowRunId: string | null,
  fallbackAttempt = 1,
): { readonly spanRunIds: string[]; readonly laneOutcomeRunIds: string[] } {
  const defaultAttempt = parsePositiveRunAttempt(fallbackAttempt) ?? 1;
  const spanIds = new Set<string>();
  const outcomeIds = new Set<string>();
  let hasAnySpan = false;

  for (const rec of records) {
    if (Array.isArray(rec.resourceSpans)) {
      hasAnySpan = true;
      collectSpanRunKeys(rec, defaultAttempt, spanIds);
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
  return collectRecordSpans(rec).some(
    (sp) => Array.isArray(sp.attributes) && sp.attributes.some(isPositiveCostAttr),
  );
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
      Object.freeze({ key: "automation.cost_usd", value: Object.freeze({ doubleValue: costUsd }) }),
    ]),
  });
}

function backfillSingleSpanCost(records: Record<string, unknown>[], costUsd: number): void {
  const spanOwners = records.flatMap((rec, idx) => collectRecordSpans(rec).map(() => idx));
  const ownerIdx = spanOwners[0];
  const owner = ownerIdx === undefined ? undefined : records[ownerIdx];
  if (ownerIdx === undefined || !owner || spanOwners.length !== 1) return;
  records[ownerIdx] = mapRecordSpans(owner, (span) => appendCostAttrToSpan(span, costUsd));
}

function decodeZipEntryRecords(
  lowerName: string,
  data: Uint8Array,
  onBrokenLine: () => void,
): Record<string, unknown>[] | null {
  if (lowerName.endsWith(".jsonl")) {
    return parseJsonlText(UTF8_DECODER.decode(data), onBrokenLine);
  }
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
    normalized.kind === "lane-outcome" && parsePositiveRunAttempt(normalized.runAttempt) === null;
  if (!needsRepo && !needsAttempt) return normalized;
  return Object.freeze({
    ...normalized,
    ...(needsRepo ? { repository: repoKey } : {}),
    ...(needsAttempt ? { runAttempt: attempt } : {}),
  });
}

function hasValidRepoAttr(attrs: readonly unknown[]): boolean {
  for (const entry of attrs) {
    const attr = asObj(entry);
    if (attr?.key !== "automation.repository" && attr?.key !== "vcs.repository.name") continue;
    const raw = asObj(attr.value)?.stringValue;
    if (typeof raw === "string" && raw.trim() !== "" && raw.trim().toLowerCase() !== "unknown") {
      return true;
    }
  }
  return false;
}

export function enrichResourceSpansRepo(
  rec: Record<string, unknown>,
  repoKey: string,
): Record<string, unknown> {
  if (!Array.isArray(rec.resourceSpans) || !repoKey) return rec;
  let changed = false;
  const nextRs = rec.resourceSpans.map((entry) => {
    const rs = asObj(entry);
    const res = asObj(rs?.resource);
    if (!rs || !res || !Array.isArray(res.attributes)) return entry;
    if (hasValidRepoAttr(res.attributes)) return entry;
    changed = true;
    const nextAttrs = Object.freeze([
      ...res.attributes,
      Object.freeze({ key: "vcs.repository.name", value: Object.freeze({ stringValue: repoKey }) }),
    ]);
    return Object.freeze({ ...rs, resource: Object.freeze({ ...res, attributes: nextAttrs }) });
  });
  return changed ? Object.freeze({ ...rec, resourceSpans: Object.freeze(nextRs) }) : rec;
}

function readArtifactWorkflowRunId(art: Record<string, unknown>): number | null {
  const id = asObj(art.workflow_run)?.id;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
}

interface ZipRecordContext {
  readonly lowerName: string;
  readonly repoKey: string;
  readonly attempt: number;
  readonly producingRunId: number | null;
}

function processZipRecord(
  rec: Record<string, unknown>,
  ctx: ZipRecordContext,
  parsedRecords: Record<string, unknown>[],
): number | null {
  if (rec.kind === "kpi-rollup") return readKpiRollupCostUsd(rec);
  const normalized = normalizeArtifactRecord(rec);
  const isSpanOrOutcome =
    Array.isArray(normalized.resourceSpans) ||
    normalized.kind === "lane-outcome" ||
    isDevExArtifactRecord(normalized);
  if (ctx.lowerName.endsWith("rollup.jsonl") && !isSpanOrOutcome) {
    return readKpiRollupCostUsd(rec);
  }
  if (ctx.lowerName.endsWith(".json") && !isSpanOrOutcome) return null;
  if (Array.isArray(normalized.resourceSpans)) {
    const { artifactWorkflowRunId: _forged, ...sanitized } = normalized;
    const withRepo = enrichResourceSpansRepo(sanitized, ctx.repoKey);
    parsedRecords.push(
      ctx.producingRunId === null
        ? withRepo
        : Object.freeze({ ...withRepo, artifactWorkflowRunId: ctx.producingRunId }),
    );
  } else {
    parsedRecords.push(enrichNormalizedRecord(normalized, ctx.repoKey, ctx.attempt));
  }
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

export function parseTelemetryArtifactZip(
  zipBytes: Uint8Array,
  art: Record<string, unknown>,
  repoKey: string,
): {
  readonly records: readonly Record<string, unknown>[];
  readonly spanRunIds: readonly string[];
  readonly laneOutcomeRunIds: readonly string[];
  readonly brokenLineCount: number;
} {
  const { runId, attempt } = extractRunRefFromArtifactMeta(art);
  const producingRunId = readArtifactWorkflowRunId(art);
  const parsedRecords: Record<string, unknown>[] = [];
  let rollupCostUsd: number | null = null;
  let brokenLineCount = 0;

  for (const entry of extractZipEntries(zipBytes)) {
    const lowerName = entry.name.toLowerCase();
    const rawRecords = decodeZipEntryRecords(lowerName, entry.data, () => {
      brokenLineCount += 1;
    });
    if (!rawRecords) continue;
    for (const rec of rawRecords) {
      const cost = processZipRecord(
        rec,
        { lowerName, repoKey, attempt, producingRunId },
        parsedRecords,
      );
      if (cost !== null && rollupCostUsd === null) rollupCostUsd = cost;
    }
  }
  const dedupedRecords = dedupeAndMergeOutcomeRecords(parsedRecords);
  if (rollupCostUsd !== null) applyRollupCostBackfill(dedupedRecords, rollupCostUsd);

  const runIds = collectRunIdsFromRecords(dedupedRecords, runId, attempt);
  return Object.freeze({
    records: Object.freeze(dedupedRecords),
    spanRunIds: Object.freeze(runIds.spanRunIds),
    laneOutcomeRunIds: Object.freeze(runIds.laneOutcomeRunIds),
    brokenLineCount,
  });
}
