import { isPlainObject } from "../../shared/guards.ts";

export interface SinceCutoff {
  readonly iso: string;
  readonly ms: number;
}

export function parseSinceCutoff(since?: string): SinceCutoff | null {
  if (since === undefined) return null;
  const trimmed = since.trim();
  if (trimmed === "") return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    throw new RangeError(`Invalid since cutover timestamp: "${since}"`);
  }
  return Object.freeze({ iso: new Date(ms).toISOString(), ms });
}

export function parseIsoMs(raw: unknown): number | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function parseUnixNanoMs(raw: unknown): number | null {
  if (typeof raw === "string" && /^\d+$/u.test(raw)) {
    const ms = Number(BigInt(raw) / 1_000_000n);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = Math.floor(raw / 1_000_000);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function extractOtlpSpanTimestampMs(span: unknown): number | null {
  if (!isPlainObject(span)) return null;
  return parseUnixNanoMs(span.endTimeUnixNano ?? span.startTimeUnixNano);
}

function extractTopLevelTimestampMs(record: Record<string, unknown>): number | null {
  for (const field of [record.recordedAt, record.timestamp]) {
    if (typeof field === "string" && field !== "") {
      const ms = Date.parse(field);
      if (Number.isFinite(ms)) return ms;
    }
  }
  return null;
}

function nestedObjects(items: unknown): Record<string, unknown>[] {
  return Array.isArray(items) ? items.filter(isPlainObject) : [];
}

function nestedItems(parents: readonly Record<string, unknown>[], key: string): unknown[] {
  return parents.flatMap((parent) => {
    const items = parent[key];
    return Array.isArray(items) ? items : [];
  });
}

export function extractRecordTimestampMs(record: Record<string, unknown>): number | null {
  const direct = extractTopLevelTimestampMs(record);
  if (direct !== null) return direct;

  const scopes = nestedObjects(nestedItems(nestedObjects(record.resourceSpans), "scopeSpans"));
  let latestMs: number | null = null;
  for (const span of nestedItems(scopes, "spans")) {
    const ms = extractOtlpSpanTimestampMs(span);
    if (ms !== null && (latestMs === null || ms > latestMs)) latestMs = ms;
  }
  return latestMs;
}

export function isIsoAtOrAfterCutoff(raw: unknown, cutoffMs: number): boolean {
  if (typeof raw !== "string" || raw === "") return true;
  const ts = Date.parse(raw);
  return !Number.isFinite(ts) || ts >= cutoffMs;
}

function withKeptItems(
  parent: Record<string, unknown>,
  key: string,
  items: readonly unknown[],
  kept: readonly unknown[],
): Record<string, unknown> | null {
  if (kept.length === 0) return null;
  const isUnchanged = kept.length === items.length && kept.every((item, i) => item === items[i]);
  return isUnchanged ? parent : { ...parent, [key]: kept };
}

function filterScopeSpansSince(scope: unknown, cutoffMs: number): Record<string, unknown> | null {
  if (!isPlainObject(scope) || !Array.isArray(scope.spans)) return null;
  const kept = scope.spans.filter((span) => {
    const ms = extractOtlpSpanTimestampMs(span);
    return ms === null || ms >= cutoffMs;
  });
  return withKeptItems(scope, "spans", scope.spans, kept);
}

function filterResourceSince(resource: unknown, cutoffMs: number): Record<string, unknown> | null {
  if (!isPlainObject(resource) || !Array.isArray(resource.scopeSpans)) return null;
  const kept = resource.scopeSpans
    .map((scope) => filterScopeSpansSince(scope, cutoffMs))
    .filter((scope) => scope !== null);
  return withKeptItems(resource, "scopeSpans", resource.scopeSpans, kept);
}

function filterOtlpResourceSpansSince(
  record: Record<string, unknown>,
  resourceSpans: readonly unknown[],
  cutoffMs: number,
): Record<string, unknown> | null {
  const kept = resourceSpans
    .map((resource) => filterResourceSince(resource, cutoffMs))
    .filter((resource) => resource !== null);
  return withKeptItems(record, "resourceSpans", resourceSpans, kept);
}

export function filterRecordsSince(
  records: readonly Record<string, unknown>[],
  cutoffMs: number | null,
): readonly Record<string, unknown>[] {
  if (cutoffMs === null) return records;
  const out: Record<string, unknown>[] = [];
  for (const rec of records) {
    const directTs = extractTopLevelTimestampMs(rec);
    if (directTs !== null) {
      if (directTs >= cutoffMs) out.push(rec);
      continue;
    }
    if (Array.isArray(rec.resourceSpans)) {
      const filtered = filterOtlpResourceSpansSince(rec, rec.resourceSpans, cutoffMs);
      if (filtered !== null) out.push(filtered);
      continue;
    }
    out.push(rec);
  }
  return out;
}

export function filterMergedPrsSince(
  pulls: readonly Record<string, unknown>[],
  cutoffMs: number | null,
): readonly Record<string, unknown>[] {
  if (cutoffMs === null) return pulls;
  return pulls.filter(
    (pr) =>
      typeof pr?.merged_at === "string" &&
      pr.merged_at !== "" &&
      isIsoAtOrAfterCutoff(pr.merged_at, cutoffMs),
  );
}
