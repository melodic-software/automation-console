import {
  CACHE_RESTORE_OUTCOMES,
  type CacheRestoreOutcome,
  type RunRef,
} from "../../shared/main-health.ts";
import { readAttrStr, readOtlpAttrMap } from "../../shared/otlp-attrs.ts";
import { readPrNum } from "./closed-pr-collector.ts";
import { collectRecordSpans, readSpanRunRef } from "./otlp-record-spans.ts";

const ATTRIBUTE = Object.freeze({
  entityKind: "automation.entity.kind",
  entityId: "automation.entity.id",
  parent: "automation.parent_run_id",
  parentAttempt: "automation.parent_run_attempt",
  origin: "automation.origin_head_sha",
  cache: "automation.cache_restore_outcome",
});
const PR_ENTITY = "pr";
const TRACE_ID = /^[a-f0-9]{32}$/u;

interface SpanEvidence {
  readonly traceId?: string;
  readonly pr?: number;
  readonly origin?: string;
  readonly parentRun?: RunRef;
  readonly cache?: CacheRestoreOutcome;
}

function parseSpan(span: Record<string, unknown>): SpanEvidence {
  const attributes = readOtlpAttrMap(span.attributes);
  const isPr = readAttrStr(attributes, ATTRIBUTE.entityKind) === PR_ENTITY;
  const pr = isPr ? readPrNum(readAttrStr(attributes, ATTRIBUTE.entityId)) : null;
  const origin = readAttrStr(attributes, ATTRIBUTE.origin);
  const run = readPrNum(readAttrStr(attributes, ATTRIBUTE.parent));
  const attempt = readPrNum(readAttrStr(attributes, ATTRIBUTE.parentAttempt));
  const outcome = readAttrStr(attributes, ATTRIBUTE.cache);
  const cache = CACHE_RESTORE_OUTCOMES.find((value) => value === outcome);
  const traceId =
    typeof span.traceId === "string" && TRACE_ID.test(span.traceId) ? span.traceId : null;
  return {
    ...(traceId ? { traceId } : {}),
    ...(pr ? { pr } : {}),
    ...(origin ? { origin } : {}),
    ...(run && attempt ? { parentRun: { run, attempt } } : {}),
    ...(cache ? { cache } : {}),
  };
}

export function indexLifecycleSpans(records: readonly Record<string, unknown>[]) {
  const byAttempt = new Map<string, SpanEvidence[]>();
  for (const record of records) {
    if (!Array.isArray(record.resourceSpans)) continue;
    const producingRunId = readPrNum(record.artifactWorkflowRunId);
    if (!producingRunId) continue;
    for (const span of collectRecordSpans(record)) {
      const ref = readSpanRunRef(span.attributes);
      if (!ref?.attempt || Number(ref.runId) !== producingRunId) continue;
      const key = `${ref.runId}:${ref.attempt}`;
      const entries = byAttempt.get(key) ?? [];
      entries.push(parseSpan(span));
      byAttempt.set(key, entries);
    }
  }
  return ({ run, attempt }: RunRef) => {
    const entries = byAttempt.get(`${run}:${attempt}`) ?? [];
    const parents = entries.flatMap((entry) => entry.parentRun ?? []);
    const first = parents[0];
    const parentRun =
      first && parents.every((p) => p.run === first.run && p.attempt === first.attempt)
        ? first
        : null;
    const unique = <K extends keyof SpanEvidence>(key: K) => {
      const values = new Set(
        entries.map((entry) => entry[key]).filter((value) => value !== undefined),
      );
      return values.size === 1 ? values.values().next().value : undefined;
    };
    return {
      traceId: unique("traceId"),
      pr: unique("pr"),
      origin: unique("origin"),
      cache: unique("cache"),
      parentRun,
    };
  };
}
