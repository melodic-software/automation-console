import { compactObject } from "../../shared/guards.ts";
import { escapeTableCell, formatSchemaJson } from "../../shared/ndjson-format.ts";
import { OTLP_ERROR_STATUS_CODE, parseUnixNanoMs } from "../../shared/otlp-span-outcomes.ts";
import { sanitizeEntityPair } from "../../shared/telemetry-entity.ts";
import { normalizeConsoleTelemetryRecord } from "../../shared/telemetry-normalizer.ts";
import { readTrimmedStr } from "../../shared/telemetry-usage.ts";
import type {
  CorrelatedTraceTimeline,
  TraceQueryReport,
  TraceSpanNode,
} from "../../shared/types.ts";
import {
  countOrphanedParents,
  deriveWrapperSpanDurations,
  normalizeTraceStatus,
  readOtlpRawStatus,
  sanitizeParentSpanId,
} from "./trace-diagnostics.ts";

export interface QueryTracesOptions {
  readonly traceId?: string;
  readonly entityKind?: string;
  readonly entityId?: string | number;
  readonly observedAt?: string;
}

export interface RenderTraceOptions {
  readonly pretty?: boolean;
  readonly ndjson?: boolean;
}

type SpanSourceKind = "otlp" | "lane-outcome";

interface DedupedSpanEntry {
  readonly source: SpanSourceKind;
  readonly node: TraceSpanNode;
}

type TraceSpanMap = Map<string, Map<string, DedupedSpanEntry>>;

interface SpanCollectionState {
  readonly byTrace: TraceSpanMap;
  readonly selfParentedByTrace: Map<string, Set<string>>;
}

function recordSelfParented(state: SpanCollectionState, traceId: string, spanId: string): void {
  const set = state.selfParentedByTrace.get(traceId) ?? new Set<string>();
  set.add(spanId);
  state.selfParentedByTrace.set(traceId, set);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function readOtlpAttrValue(val: Record<string, unknown>): string | null {
  const raw = val.stringValue ?? val.intValue ?? val.doubleValue ?? val.boolValue;
  return raw === undefined ? null : String(raw);
}

function readOtlpAttributes(attrs: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(attrs)) return out;
  for (const entry of attrs) {
    const rec = asRecord(entry);
    const key = typeof rec?.key === "string" ? rec.key : "";
    const val = asRecord(rec?.value);
    const parsed = key && val ? readOtlpAttrValue(val) : null;
    if (parsed !== null) out[key] = parsed;
  }
  return out;
}

function isPositiveDuration(value: number | null): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function pickMergedDuration(primary: number | null, secondary: number | null): number | null {
  if (isPositiveDuration(primary)) return primary;
  if (isPositiveDuration(secondary)) return secondary;
  return primary ?? secondary;
}

function resolveMergedParent(primary: TraceSpanNode, secondary: TraceSpanNode): string | null {
  const merged = primary.parentSpanId ?? secondary.parentSpanId;
  return merged === primary.spanId ? null : merged;
}

function mergeSpanNodes(
  existing: DedupedSpanEntry,
  incomingSource: SpanSourceKind,
  incoming: TraceSpanNode,
): DedupedSpanEntry {
  const preferIncoming = existing.source === "lane-outcome" && incomingSource === "otlp";
  const primary = preferIncoming ? incoming : existing.node;
  const secondary = preferIncoming ? existing.node : incoming;
  const status = primary.status && primary.status !== "unknown" ? primary.status : secondary.status;

  return {
    source: existing.source === "otlp" || incomingSource === "otlp" ? "otlp" : "lane-outcome",
    node: Object.freeze({
      spanId: primary.spanId,
      parentSpanId: resolveMergedParent(primary, secondary),
      name: primary.name,
      stage: primary.stage || secondary.stage,
      lane: primary.lane || secondary.lane,
      status,
      durationMs: pickMergedDuration(primary.durationMs, secondary.durationMs),
      recordedAt: primary.recordedAt || secondary.recordedAt,
      ...compactObject({
        repository: primary.repository ?? secondary.repository,
        runId: primary.runId ?? secondary.runId,
        entityKind: primary.entityKind ?? secondary.entityKind,
        entityId: primary.entityId ?? secondary.entityId,
      }),
    }),
  };
}

function recordDedupedSpan(
  byTrace: TraceSpanMap,
  traceId: string,
  source: SpanSourceKind,
  node: TraceSpanNode,
): void {
  let traceSpans = byTrace.get(traceId);
  if (!traceSpans) {
    traceSpans = new Map<string, DedupedSpanEntry>();
    byTrace.set(traceId, traceSpans);
  }
  const existing = traceSpans.get(node.spanId);
  traceSpans.set(node.spanId, existing ? mergeSpanNodes(existing, source, node) : { source, node });
}

function readOtlpSpanDurationMs(
  attrs: Readonly<Record<string, string>>,
  startMs: number | null,
  endMs: number | null,
): number | null {
  if (startMs !== null && endMs !== null && endMs >= startMs) return endMs - startMs;
  const raw = attrs["automation.duration_ms"];
  if (raw === undefined) return null;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function readOtlpRepository(
  attrs: Readonly<Record<string, string>>,
  rsAttrs: Readonly<Record<string, string>>,
): string | undefined {
  return readTrimmedStr(
    attrs["automation.repository"] ??
      attrs["vcs.repository.name"] ??
      rsAttrs["automation.repository"] ??
      rsAttrs["vcs.repository.name"],
  );
}

function buildOtlpSpanEntry(
  sp: Record<string, unknown>,
  rsAttrs: Readonly<Record<string, string>>,
): {
  readonly traceId: string;
  readonly node: TraceSpanNode;
  readonly selfParented: boolean;
} | null {
  if (typeof sp.traceId !== "string" || typeof sp.spanId !== "string") return null;
  const attrs = readOtlpAttributes(sp.attributes);
  const startMs = parseUnixNanoMs(sp.startTimeUnixNano);
  const endMs = parseUnixNanoMs(sp.endTimeUnixNano);
  const spStatus = asRecord(sp.status);
  const runIdAttr = attrs["automation.run_id"] ?? attrs["cicd.pipeline.run.id"];
  const entity = sanitizeEntityPair(
    attrs["automation.entity.kind"],
    attrs["automation.entity.id"],
    runIdAttr,
  );
  const rawStatus = readOtlpRawStatus(attrs);
  const status = rawStatus
    ? normalizeTraceStatus(rawStatus)
    : spStatus?.code === OTLP_ERROR_STATUS_CODE
      ? "failure"
      : "success";
  const parentCheck = sanitizeParentSpanId(sp.spanId, sp.parentSpanId);

  return {
    traceId: sp.traceId,
    selfParented: parentCheck.selfParented,
    node: Object.freeze({
      spanId: sp.spanId,
      parentSpanId: parentCheck.parentSpanId,
      name: typeof sp.name === "string" ? sp.name : "span",
      stage: attrs["automation.stage"] ?? attrs["cicd.pipeline.stage"] ?? "",
      lane:
        attrs["automation.lane"] ??
        attrs["automation.capability"] ??
        attrs["cicd.pipeline.task.name"] ??
        "",
      status,
      durationMs: readOtlpSpanDurationMs(attrs, startMs, endMs),
      recordedAt: endMs === null ? "" : new Date(endMs).toISOString(),
      ...compactObject({
        repository: readOtlpRepository(attrs, rsAttrs),
        runId: runIdAttr || undefined,
        entityKind: entity.entityKind || undefined,
        entityId: entity.entityId || undefined,
      }),
    }),
  };
}

function collectOtlpScopeSpans(
  scopes: readonly unknown[],
  rsAttrs: Readonly<Record<string, string>>,
  state: SpanCollectionState,
): void {
  for (const ssEntry of scopes) {
    const ss = asRecord(ssEntry);
    const spans = Array.isArray(ss?.spans) ? ss.spans : [];
    for (const spEntry of spans) {
      const sp = asRecord(spEntry);
      const built = sp ? buildOtlpSpanEntry(sp, rsAttrs) : null;
      if (!built) continue;
      if (built.selfParented) recordSelfParented(state, built.traceId, built.node.spanId);
      recordDedupedSpan(state.byTrace, built.traceId, "otlp", built.node);
    }
  }
}

function collectOtlpResourceSpans(
  resourceSpans: readonly unknown[],
  state: SpanCollectionState,
): void {
  for (const rsEntry of resourceSpans) {
    const rs = asRecord(rsEntry);
    const rsAttrs = readOtlpAttributes(asRecord(rs?.resource)?.attributes);
    if (Array.isArray(rs?.scopeSpans)) {
      collectOtlpScopeSpans(rs.scopeSpans, rsAttrs, state);
    }
  }
}

function collectLaneOutcomeSpan(rec: Record<string, unknown>, state: SpanCollectionState): void {
  const normalized = normalizeConsoleTelemetryRecord(rec);
  if (
    normalized.kind !== "lane-outcome" ||
    typeof normalized.traceId !== "string" ||
    typeof normalized.spanId !== "string"
  ) {
    return;
  }
  const runId =
    normalized.runId !== undefined && normalized.runId !== null
      ? String(normalized.runId)
      : undefined;
  const parentCheck = sanitizeParentSpanId(normalized.spanId, normalized.parentSpanId);
  if (parentCheck.selfParented) {
    recordSelfParented(state, normalized.traceId, normalized.spanId);
  }
  const rawOutcome = typeof normalized.outcome === "string" ? normalized.outcome.trim() : "";
  recordDedupedSpan(
    state.byTrace,
    normalized.traceId,
    "lane-outcome",
    Object.freeze({
      spanId: normalized.spanId,
      parentSpanId: parentCheck.parentSpanId,
      name: `lane-outcome.${String(normalized.lane ?? "unknown")}`,
      stage: typeof normalized.stage === "string" ? normalized.stage : "",
      lane: typeof normalized.lane === "string" ? normalized.lane : "",
      status: rawOutcome ? normalizeTraceStatus(rawOutcome) : "unknown",
      durationMs: typeof normalized.durationMs === "number" ? normalized.durationMs : null,
      recordedAt: typeof normalized.recordedAt === "string" ? normalized.recordedAt : "",
      ...compactObject({
        repository: readTrimmedStr(normalized.repository),
        runId,
        entityKind: typeof normalized.entityKind === "string" ? normalized.entityKind : undefined,
        entityId: typeof normalized.entityId === "string" ? normalized.entityId : undefined,
      }),
    }),
  );
}

function collectSpansByTrace(records: readonly object[]): {
  readonly byTrace: Map<string, TraceSpanNode[]>;
  readonly selfParentedByTrace: Map<string, Set<string>>;
} {
  const state: SpanCollectionState = { byTrace: new Map(), selfParentedByTrace: new Map() };
  for (const rawRec of records) {
    const rec = asRecord(rawRec);
    if (!rec) continue;
    if (Array.isArray(rec.resourceSpans)) collectOtlpResourceSpans(rec.resourceSpans, state);
    else collectLaneOutcomeSpan(rec, state);
  }
  const byTrace = new Map<string, TraceSpanNode[]>();
  for (const [traceId, spanMap] of state.byTrace.entries()) {
    byTrace.set(
      traceId,
      [...spanMap.values()].map((entry) => entry.node),
    );
  }
  return { byTrace, selfParentedByTrace: state.selfParentedByTrace };
}

function matchesEntityFilter(
  spans: readonly TraceSpanNode[],
  entityKind: string | undefined,
  entityId: string | number | undefined,
): boolean {
  const targetKind = entityKind || null;
  const targetId = entityId !== undefined && String(entityId) !== "" ? String(entityId) : null;
  if (targetKind === null && targetId === null) return true;
  return spans.some(
    (s) =>
      (targetKind === null || s.entityKind === targetKind) &&
      (targetId === null || s.entityId === targetId),
  );
}

export function queryTraces(
  records: readonly object[],
  options: QueryTracesOptions = {},
): TraceQueryReport {
  const observedAt = options.observedAt ?? new Date().toISOString();
  const { byTrace, selfParentedByTrace } = collectSpansByTrace(records);
  const traces: CorrelatedTraceTimeline[] = [];
  let orphanedParentCount = 0;
  let selfParentedCount = 0;

  for (const [traceId, rawSpans] of [...byTrace.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    if (options.traceId && traceId !== options.traceId) continue;
    const spans = deriveWrapperSpanDurations(
      [...rawSpans].sort(
        (a, b) =>
          (a.parentSpanId === null ? 0 : 1) - (b.parentSpanId === null ? 0 : 1) ||
          a.recordedAt.localeCompare(b.recordedAt) ||
          a.spanId.localeCompare(b.spanId),
      ),
    );
    if (!matchesEntityFilter(spans, options.entityKind, options.entityId)) continue;
    const traceOrphans = countOrphanedParents(spans);
    orphanedParentCount += traceOrphans;
    selfParentedCount += selfParentedByTrace.get(traceId)?.size ?? 0;
    const firstWithEntity = spans.find(
      (s) => s.entityKind !== undefined && s.entityId !== undefined,
    );
    traces.push(
      Object.freeze({
        traceId,
        entityKind: firstWithEntity?.entityKind ?? null,
        entityId: firstWithEntity?.entityId ?? null,
        spanCount: spans.length,
        ...(traceOrphans > 0 ? { orphanedParentCount: traceOrphans } : {}),
        spans: Object.freeze(spans),
      }),
    );
  }
  return Object.freeze({
    schemaVersion: 1 as const,
    observedAt,
    diagnostics: Object.freeze({ selfParentedCount, orphanedParentCount }),
    traces: Object.freeze(traces),
  });
}

export function renderTraceOutput(
  report: TraceQueryReport,
  options: RenderTraceOptions = {},
): string {
  if (!options.pretty) {
    return formatSchemaJson({ kind: "trace", ...report }, { ndjson: Boolean(options.ndjson) });
  }
  const lines = [
    "### Correlated OTel Traces",
    "",
    `Observed: \`${report.observedAt}\` | Traces: \`${report.traces.length}\``,
    "",
    "| Trace ID | Entity | Stage | Name | Span | Parent | Status | Duration |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const tr of report.traces) {
    const entity = tr.entityKind && tr.entityId ? `${tr.entityKind}#${tr.entityId}` : "n/a";
    for (const sp of tr.spans) {
      const dur = sp.durationMs === null ? "n/a" : `${sp.durationMs} ms`;
      lines.push(
        `| \`${tr.traceId.slice(0, 12)}\` | ${escapeTableCell(entity)} | \`${escapeTableCell(sp.stage || "-")}\` | \`${escapeTableCell(sp.name)}\` | \`${sp.spanId}\` | \`${sp.parentSpanId ?? "root"}\` | \`${escapeTableCell(sp.status)}\` | ${dur} |`,
      );
    }
  }
  if (report.traces.length === 0) {
    lines.push("| _none_ | n/a | - | - | - | - | - | - |");
  }
  return `${lines.join("\n")}\n`;
}
