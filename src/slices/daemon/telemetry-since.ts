/**
 * Pure ISO-8601 `since` cutover timestamp helpers for `slices/daemon` telemetry collectors.
 */

export interface SinceCutoff {
  readonly iso: string;
  readonly ms: number;
}

/**
 * Parse an optional ISO-8601 cutover timestamp (`since`) into canonical ISO + epoch ms.
 * Returns `null` when omitted or blank; throws `RangeError` on unparsable values.
 */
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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

function extractTopLevelTimestampMs(
  record: Record<string, unknown>,
): number | null {
  for (const field of [record.recordedAt, record.timestamp]) {
    if (typeof field === "string" && field !== "") {
      const ms = Date.parse(field);
      if (Number.isFinite(ms)) return ms;
    }
  }
  return null;
}

export function extractRecordTimestampMs(
  record: Record<string, unknown>,
): number | null {
  const direct = extractTopLevelTimestampMs(record);
  if (direct !== null) return direct;

  const resourceSpans = Array.isArray(record.resourceSpans)
    ? record.resourceSpans
    : null;
  if (!resourceSpans) return null;

  let latestMs: number | null = null;
  for (const rs of resourceSpans) {
    if (!isPlainObject(rs) || !Array.isArray(rs.scopeSpans)) continue;
    for (const ss of rs.scopeSpans) {
      if (!isPlainObject(ss) || !Array.isArray(ss.spans)) continue;
      for (const span of ss.spans) {
        const ms = extractOtlpSpanTimestampMs(span);
        if (ms !== null && (latestMs === null || ms > latestMs)) {
          latestMs = ms;
        }
      }
    }
  }
  return latestMs;
}

export function isRecordAtOrAfterCutoff(
  record: Record<string, unknown>,
  cutoffMs: number,
): boolean {
  const ts = extractRecordTimestampMs(record);
  return ts === null || ts >= cutoffMs;
}

export function isIsoAtOrAfterCutoff(raw: unknown, cutoffMs: number): boolean {
  if (typeof raw !== "string" || raw === "") return true;
  const ts = Date.parse(raw);
  return !Number.isFinite(ts) || ts >= cutoffMs;
}

function filterOtlpResourceSpansSince(
  record: Record<string, unknown>,
  cutoffMs: number,
): Record<string, unknown> | null {
  if (!Array.isArray(record.resourceSpans)) return record;
  let recordChanged = false;
  const keptResources: unknown[] = [];

  for (const rs of record.resourceSpans) {
    if (!isPlainObject(rs) || !Array.isArray(rs.scopeSpans)) {
      recordChanged = true;
      continue;
    }
    let resourceChanged = false;
    const keptScopes: unknown[] = [];

    for (const ss of rs.scopeSpans) {
      if (!isPlainObject(ss) || !Array.isArray(ss.spans)) {
        resourceChanged = true;
        continue;
      }
      const keptSpans = ss.spans.filter((span) => {
        const ms = extractOtlpSpanTimestampMs(span);
        return ms === null || ms >= cutoffMs;
      });
      if (keptSpans.length === 0) {
        resourceChanged = true;
        continue;
      }
      if (keptSpans.length !== ss.spans.length) {
        resourceChanged = true;
        keptScopes.push({ ...ss, spans: keptSpans });
      } else {
        keptScopes.push(ss);
      }
    }

    if (keptScopes.length === 0) {
      recordChanged = true;
      continue;
    }
    if (resourceChanged) {
      recordChanged = true;
      keptResources.push({ ...rs, scopeSpans: keptScopes });
    } else {
      keptResources.push(rs);
    }
  }

  if (keptResources.length === 0) return null;
  return recordChanged ? { ...record, resourceSpans: keptResources } : record;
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
      const filtered = filterOtlpResourceSpansSince(rec, cutoffMs);
      if (filtered !== null) out.push(filtered);
      continue;
    }
    if (isRecordAtOrAfterCutoff(rec, cutoffMs)) {
      out.push(rec);
    }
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
