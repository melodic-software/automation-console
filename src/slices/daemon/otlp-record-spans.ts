/**
 * Read and copy-on-write helpers for spans nested in OTLP `resourceSpans` telemetry records.
 */

import { asObj } from "../../shared/telemetry-usage.ts";

type OtlpSpan = Record<string, unknown>;

const SPAN_RUN_ID_KEYS = new Set<unknown>(["cicd.pipeline.run.id", "automation.run_id"]);
const SPAN_ATTEMPT_KEYS = new Set<unknown>([
  "cicd.pipeline.run.attempt",
  "automation.run.attempt",
  "automation.run_attempt",
]);

export function parsePositiveRunAttempt(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 1) {
    return Math.floor(raw);
  }
  if (typeof raw === "string" && /^\d+$/u.test(raw.trim())) {
    const parsed = Number(raw.trim());
    if (Number.isSafeInteger(parsed) && parsed >= 1) return parsed;
  }
  return null;
}

/** Read the workflow run a span belongs to; `attempt` is `null` when the span does not state one. */
export function readSpanRunRef(attributes: unknown): {
  readonly runId: string;
  readonly attempt: number | null;
} | null {
  if (!Array.isArray(attributes)) return null;
  let runId: string | null = null;
  let attempt: number | null = null;
  for (const entry of attributes) {
    const attr = asObj(entry);
    const val = asObj(attr?.value);
    const raw = val?.stringValue ?? val?.intValue;
    if (SPAN_RUN_ID_KEYS.has(attr?.key)) {
      if (raw !== undefined && String(raw).trim() !== "") runId = String(raw).trim();
    } else if (SPAN_ATTEMPT_KEYS.has(attr?.key)) {
      attempt = parsePositiveRunAttempt(raw) ?? attempt;
    }
  }
  return runId === null ? null : { runId, attempt };
}

export function collectRecordSpans(rec: Record<string, unknown>): OtlpSpan[] {
  const spans: OtlpSpan[] = [];
  mapRecordSpans(rec, (span) => {
    spans.push(span);
    return span;
  });
  return spans;
}

/** Map a list field of `node`, returning `node` itself when every element is unchanged. */
function mapListField(node: unknown, field: string, fn: (item: unknown) => unknown): unknown {
  const obj = asObj(node);
  const list = obj?.[field];
  if (!Array.isArray(list)) return node;
  const next = list.map(fn);
  if (next.every((item, idx) => item === list[idx])) return node;
  return Object.freeze({ ...obj, [field]: Object.freeze(next) });
}

/**
 * Apply `fn` to every span of `rec`. Nodes without a changed span keep their identity;
 * rebuilt nodes are frozen.
 */
export function mapRecordSpans(
  rec: Record<string, unknown>,
  fn: (span: OtlpSpan) => OtlpSpan,
): Record<string, unknown> {
  const mapSpan = (entry: unknown): unknown => {
    const span = asObj(entry);
    return span ? fn(span) : entry;
  };
  return mapListField(rec, "resourceSpans", (rs) =>
    mapListField(rs, "scopeSpans", (ss) => mapListField(ss, "spans", mapSpan)),
  ) as Record<string, unknown>;
}
