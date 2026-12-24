import { OTLP_STATUS_ATTR_KEYS } from "../../shared/otlp-attrs.ts";
import { tryNormalizeOutcomeToken } from "../../shared/telemetry-schema-records.ts";
import { readTrimmedStr } from "../../shared/telemetry-usage.ts";
import type { TraceSpanNode } from "../../shared/types.ts";

const MAX_DERIVE_SPANS_PER_TRACE = 2000;
const MAX_TRACE_ID_LEN = 128;

function boundId(value: string): string {
  return value.length > MAX_TRACE_ID_LEN ? value.slice(0, MAX_TRACE_ID_LEN) : value;
}

interface SpanBounds {
  minStartMs: number | null;
  maxEndMs: number | null;
  sumDurationMs: number;
}

export function readOtlpRawStatus(attrs: Readonly<Record<string, string>>): string | undefined {
  for (const key of OTLP_STATUS_ATTR_KEYS) {
    const val = attrs[key]?.trim();
    if (val) return val;
  }
  return undefined;
}

export function normalizeTraceStatus(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "unknown";
  return tryNormalizeOutcomeToken(trimmed) ?? trimmed.toLowerCase();
}

export function sanitizeParentSpanId(
  spanId: string,
  rawParent: unknown,
): { readonly parentSpanId: string | null; readonly selfParented: boolean } {
  const parent = readTrimmedStr(rawParent) ?? null;
  if (parent !== null && parent === spanId) {
    return { parentSpanId: null, selfParented: true };
  }
  return { parentSpanId: parent, selfParented: false };
}

export function countOrphanedParents(spans: readonly TraceSpanNode[]): number {
  const knownIds = new Set(spans.map((sp) => sp.spanId));
  let orphaned = 0;
  for (const sp of spans) {
    if (sp.parentSpanId !== null && !knownIds.has(sp.parentSpanId)) {
      orphaned += 1;
    }
  }
  return orphaned;
}

function isPositiveSpanDuration(value: number | null): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function emptyBounds(): SpanBounds {
  return { minStartMs: null, maxEndMs: null, sumDurationMs: 0 };
}

function mergeSpanIntoBounds(target: SpanBounds, sp: TraceSpanNode): void {
  if (!isPositiveSpanDuration(sp.durationMs)) return;
  target.sumDurationMs += sp.durationMs;
  const endMs = sp.recordedAt ? Date.parse(sp.recordedAt) : Number.NaN;
  if (!Number.isFinite(endMs)) return;
  const startMs = endMs - sp.durationMs;
  target.minStartMs = target.minStartMs === null ? startMs : Math.min(target.minStartMs, startMs);
  target.maxEndMs = target.maxEndMs === null ? endMs : Math.max(target.maxEndMs, endMs);
}

function mergeBounds(target: SpanBounds, src: SpanBounds): void {
  target.sumDurationMs += src.sumDurationMs;
  if (src.minStartMs !== null) {
    target.minStartMs =
      target.minStartMs === null ? src.minStartMs : Math.min(target.minStartMs, src.minStartMs);
  }
  if (src.maxEndMs !== null) {
    target.maxEndMs =
      target.maxEndMs === null ? src.maxEndMs : Math.max(target.maxEndMs, src.maxEndMs);
  }
}

function boundsToDurationMs(bounds: SpanBounds | undefined): number | null {
  if (!bounds) return null;
  if (
    bounds.minStartMs !== null &&
    bounds.maxEndMs !== null &&
    bounds.maxEndMs > bounds.minStartMs
  ) {
    return Math.round(bounds.maxEndMs - bounds.minStartMs);
  }
  return bounds.sumDurationMs > 0 ? Math.round(bounds.sumDurationMs) : null;
}

function indexTraceStructure(spans: readonly TraceSpanNode[]) {
  const childrenByParent = new Map<string, TraceSpanNode[]>();
  const rootCountByRun = new Map<string, number>();
  const runBounds = new Map<string, SpanBounds>();
  for (const sp of spans) {
    if (sp.parentSpanId !== null) {
      const list = childrenByParent.get(sp.parentSpanId) ?? [];
      list.push(sp);
      childrenByParent.set(sp.parentSpanId, list);
    } else if (sp.runId) {
      rootCountByRun.set(sp.runId, (rootCountByRun.get(sp.runId) ?? 0) + 1);
    }
    if (sp.runId && isPositiveSpanDuration(sp.durationMs)) {
      const bounds = runBounds.get(sp.runId) ?? emptyBounds();
      mergeSpanIntoBounds(bounds, sp);
      runBounds.set(sp.runId, bounds);
    }
  }
  return { childrenByParent, rootCountByRun, runBounds };
}

function consumeBudgetStep(budget: {
  steps: number;
  aborted: boolean;
  readonly maxSteps: number;
}): boolean {
  if (budget.aborted) return false;
  budget.steps += 1;
  if (budget.steps > budget.maxSteps) {
    budget.aborted = true;
    return false;
  }
  return true;
}

function createDescendantBoundsResolver(
  childrenByParent: ReadonlyMap<string, readonly TraceSpanNode[]>,
  budget: { steps: number; aborted: boolean; readonly maxSteps: number },
) {
  const memo = new Map<string, SpanBounds>();
  const visiting = new Set<string>();
  const resolve = (spanId: string, runId: string): SpanBounds => {
    if (!consumeBudgetStep(budget)) return emptyBounds();
    const key = `${boundId(spanId)}\0${boundId(runId)}`;
    const cached = memo.get(key);
    if (cached) return cached;
    if (visiting.has(key)) return emptyBounds();
    visiting.add(key);
    const acc = emptyBounds();
    for (const child of childrenByParent.get(spanId) ?? []) {
      if (child.runId === runId) mergeSpanIntoBounds(acc, child);
      mergeBounds(acc, resolve(child.spanId, runId));
      if (budget.aborted) break;
    }
    visiting.delete(key);
    memo.set(key, acc);
    return acc;
  };
  return resolve;
}

export function deriveWrapperSpanDurations(spans: readonly TraceSpanNode[]): TraceSpanNode[] {
  if (spans.length === 0 || spans.length > MAX_DERIVE_SPANS_PER_TRACE) return [...spans];
  const { childrenByParent, rootCountByRun, runBounds } = indexTraceStructure(spans);
  const budget = { steps: 0, aborted: false, maxSteps: Math.max(64, spans.length * 4) };
  const resolveDescendants = createDescendantBoundsResolver(childrenByParent, budget);

  const next = spans.map((sp) => {
    const needsDuration = sp.durationMs === null || sp.durationMs <= 0;
    const isWrapper = sp.parentSpanId === null || childrenByParent.has(sp.spanId);
    if (!needsDuration || !isWrapper || !sp.runId) return sp;
    const descDuration = boundsToDurationMs(resolveDescendants(sp.spanId, sp.runId));
    const soleRootFallback =
      descDuration === null && sp.parentSpanId === null && rootCountByRun.get(sp.runId) === 1
        ? boundsToDurationMs(runBounds.get(sp.runId))
        : null;
    const derived = descDuration ?? soleRootFallback;
    if (derived === null || derived <= 0) return sp;
    return Object.freeze({ ...sp, durationMs: derived });
  });
  return budget.aborted ? [...spans] : next;
}
