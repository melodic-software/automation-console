/**
 * Pure correlated OTel trace tree reconstructor across `Issue -> Lane -> Run -> Agent -> PR -> Merge`.
 * Zero I/O.
 */

import { compactObject } from "../../shared/guards.ts";
import { escapeTableCell, formatSchemaJson } from "../../shared/ndjson-format.ts";
import { sanitizeEntityPair } from "../../shared/telemetry-entity.ts";
import { normalizeConsoleTelemetryRecord } from "../../shared/telemetry-normalizer.ts";
import type {
  CorrelatedTraceTimeline,
  TraceQueryReport,
  TraceSpanNode,
} from "../../shared/types.ts";

const NANOS_PER_MS = 1_000_000n;
const MAX_ECMA_TIME_MS = 8.64e15;
const OTLP_ERROR_STATUS_CODE = 2;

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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function parseUnixNanoMs(raw: unknown): number | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return null;
    const ms = Math.floor(raw / 1e6);
    return Math.abs(ms) <= MAX_ECMA_TIME_MS ? ms : null;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d{1,25}$/u.test(trimmed)) return null;
  try {
    const ms = Number(BigInt(trimmed) / NANOS_PER_MS);
    return Number.isFinite(ms) && Math.abs(ms) <= MAX_ECMA_TIME_MS ? ms : null;
  } catch {
    return null;
  }
}

function readOtlpAttrValue(val: Record<string, unknown>): string | null {
  if (typeof val.stringValue === "string") return val.stringValue;
  if (val.intValue !== undefined) return String(val.intValue);
  if (val.doubleValue !== undefined) return String(val.doubleValue);
  if (val.boolValue !== undefined) return String(val.boolValue);
  return null;
}

/**
 * Extract string/int attribute value from an OTLP attribute array.
 */
function readOtlpAttributes(attrs: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(attrs)) return out;
  for (const entry of attrs) {
    const rec = asRecord(entry);
    const key = typeof rec?.key === "string" ? rec.key : "";
    const val = asRecord(rec?.value);
    if (!key || !val) continue;
    const parsed = readOtlpAttrValue(val);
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
      parentSpanId: primary.parentSpanId ?? secondary.parentSpanId,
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
  const repoAttr =
    attrs["automation.repository"] ??
    attrs["vcs.repository.name"] ??
    rsAttrs["automation.repository"] ??
    rsAttrs["vcs.repository.name"];
  const trimmed = typeof repoAttr === "string" ? repoAttr.trim() : "";
  return trimmed || undefined;
}

function readNonEmptyStr(val: unknown): string | undefined {
  return typeof val === "string" && val.trim() !== "" ? val.trim() : undefined;
}

function buildOtlpSpanEntry(
  sp: Record<string, unknown>,
  rsAttrs: Readonly<Record<string, string>>,
): { readonly traceId: string; readonly node: TraceSpanNode } | null {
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
  const status =
    attrs["automation.status"] ??
    attrs["cicd.pipeline.task.run.result"] ??
    (spStatus?.code === OTLP_ERROR_STATUS_CODE ? "failure" : "success");

  return {
    traceId: sp.traceId,
    node: Object.freeze({
      spanId: sp.spanId,
      parentSpanId: readNonEmptyStr(sp.parentSpanId) ?? null,
      name: typeof sp.name === "string" ? sp.name : "span",
      stage: attrs["automation.stage"] ?? attrs["cicd.pipeline.stage"] ?? "",
      lane:
        attrs["automation.lane"] ??
        attrs["automation.capability"] ??
        attrs["cicd.pipeline.task.name"] ??
        "",
      status,
      durationMs: readOtlpSpanDurationMs(attrs, startMs, endMs),
      recordedAt: endMs !== null && Number.isFinite(endMs) ? new Date(endMs).toISOString() : "",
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
  byTrace: TraceSpanMap,
): void {
  for (const ssEntry of scopes) {
    const ss = asRecord(ssEntry);
    const spans = Array.isArray(ss?.spans) ? ss.spans : [];
    for (const spEntry of spans) {
      const sp = asRecord(spEntry);
      const built = sp ? buildOtlpSpanEntry(sp, rsAttrs) : null;
      if (built) recordDedupedSpan(byTrace, built.traceId, "otlp", built.node);
    }
  }
}

function collectOtlpResourceSpans(resourceSpans: readonly unknown[], byTrace: TraceSpanMap): void {
  for (const rsEntry of resourceSpans) {
    const rs = asRecord(rsEntry);
    const rsAttrs = readOtlpAttributes(asRecord(rs?.resource)?.attributes);
    if (Array.isArray(rs?.scopeSpans)) {
      collectOtlpScopeSpans(rs.scopeSpans, rsAttrs, byTrace);
    }
  }
}

function collectLaneOutcomeSpan(rec: Record<string, unknown>, byTrace: TraceSpanMap): void {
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
  recordDedupedSpan(
    byTrace,
    normalized.traceId,
    "lane-outcome",
    Object.freeze({
      spanId: normalized.spanId,
      parentSpanId: readNonEmptyStr(normalized.parentSpanId) ?? null,
      name: `lane-outcome.${String(normalized.lane ?? "unknown")}`,
      stage: typeof normalized.stage === "string" ? normalized.stage : "",
      lane: typeof normalized.lane === "string" ? normalized.lane : "",
      status: typeof normalized.outcome === "string" ? normalized.outcome : "unknown",
      durationMs: typeof normalized.durationMs === "number" ? normalized.durationMs : null,
      recordedAt: typeof normalized.recordedAt === "string" ? normalized.recordedAt : "",
      ...compactObject({
        repository: readNonEmptyStr(normalized.repository),
        runId,
        entityKind: typeof normalized.entityKind === "string" ? normalized.entityKind : undefined,
        entityId: typeof normalized.entityId === "string" ? normalized.entityId : undefined,
      }),
    }),
  );
}

/**
 * Extract normalized `TraceSpanNode` records from OTLP `resourceSpans` or `lane-outcome` JSONL records,
 * deduplicating paired records that share `(traceId, spanId)`.
 */
function collectSpansByTrace(records: readonly object[]): Map<string, TraceSpanNode[]> {
  const byTrace: TraceSpanMap = new Map();
  for (const rawRec of records) {
    const rec = asRecord(rawRec);
    if (!rec) continue;
    if (Array.isArray(rec.resourceSpans)) {
      collectOtlpResourceSpans(rec.resourceSpans, byTrace);
    } else {
      collectLaneOutcomeSpan(rec, byTrace);
    }
  }
  const out = new Map<string, TraceSpanNode[]>();
  for (const [traceId, spanMap] of byTrace.entries()) {
    out.set(
      traceId,
      [...spanMap.values()].map((entry) => entry.node),
    );
  }
  return out;
}

function matchesEntityFilter(
  spans: readonly TraceSpanNode[],
  entityKind: string | undefined,
  entityId: string | number | undefined,
): boolean {
  const targetKind = entityKind || null;
  const targetId = entityId !== undefined && String(entityId) !== "" ? String(entityId) : null;
  if (targetKind !== null && targetId !== null) {
    return spans.some((s) => s.entityKind === targetKind && s.entityId === targetId);
  }
  if (targetKind !== null) {
    return spans.some((s) => s.entityKind === targetKind);
  }
  if (targetId !== null) {
    return spans.some((s) => s.entityId === targetId);
  }
  return true;
}

/**
 * Reconstruct correlated trace timelines, optionally filtered by `traceId`, `entityKind`, or `entityId`.
 */
export function queryTraces(
  records: readonly object[],
  options: QueryTracesOptions = {},
): TraceQueryReport {
  const observedAt = options.observedAt ?? new Date().toISOString();
  const byTrace = collectSpansByTrace(records);
  const traces: CorrelatedTraceTimeline[] = [];

  for (const [traceId, rawSpans] of [...byTrace.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    if (options.traceId && traceId !== options.traceId) continue;

    const spans = [...rawSpans].sort(
      (a, b) =>
        (a.parentSpanId === null ? 0 : 1) - (b.parentSpanId === null ? 0 : 1) ||
        a.recordedAt.localeCompare(b.recordedAt) ||
        a.spanId.localeCompare(b.spanId),
    );
    if (!matchesEntityFilter(spans, options.entityKind, options.entityId)) continue;

    const firstWithEntity = spans.find(
      (s) => s.entityKind !== undefined && s.entityId !== undefined,
    );
    traces.push(
      Object.freeze({
        traceId,
        entityKind: firstWithEntity?.entityKind ?? null,
        entityId: firstWithEntity?.entityId ?? null,
        spanCount: spans.length,
        spans: Object.freeze(spans),
      }),
    );
  }

  return Object.freeze({
    schemaVersion: 1 as const,
    observedAt,
    traces: Object.freeze(traces),
  });
}

/**
 * Render `TraceQueryReport` as schema-versioned JSON/NDJSON or `--pretty` Markdown.
 */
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
