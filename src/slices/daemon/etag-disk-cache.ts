import { existsSync, readFileSync } from "node:fs";
import process from "node:process";

import { describeUnreadableCache } from "../../shared/guards.ts";
import { writeFileAtomically } from "./atomic-file.ts";
import { type BoundedLruCache, estimateJsonBytes } from "./lru-cache.ts";

const DEFAULT_ETAG_PERSIST_INTERVAL_MS = 30 * 60 * 1000;
const DEFAULT_ETAG_ENTRY_TTL_MS = 24 * 60 * 60 * 1000;

export interface EtagCacheEntry {
  readonly etag: string;
  readonly body: unknown;
  readonly bytes: number;
  readonly hasNextPage: boolean;
  readonly savedAtMs?: number;
}

export interface EtagDiskStoreOptions {
  readonly onWarning?: ((repository: string, message: string) => void) | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly persistIntervalMs?: number | undefined;
  readonly entryTtlMs?: number | undefined;
}

export function etagEntryBytes(url: string, etag: string, body: unknown) {
  return estimateJsonBytes(body) + Buffer.byteLength(url, "utf8") + Buffer.byteLength(etag, "utf8");
}

function isStaleEtagEntry(savedAtMs: number | undefined, now: number, ttlMs: number): boolean {
  return savedAtMs !== undefined && now - savedAtMs > ttlMs;
}

function parseEtagDiskEntry(
  item: Record<string, unknown>,
  now: number,
  entryTtlMs: number,
): { readonly pair: readonly [string, EtagCacheEntry]; readonly stampedLegacy: boolean } | null {
  if (
    typeof item?.url !== "string" ||
    typeof item.etag !== "string" ||
    item.etag === "" ||
    !("body" in item)
  ) {
    return null;
  }
  const hasSavedAt =
    typeof item.savedAtMs === "number" && Number.isFinite(item.savedAtMs) && item.savedAtMs > 0;
  const savedAtMs = hasSavedAt ? (item.savedAtMs as number) : now;
  if (isStaleEtagEntry(savedAtMs, now, entryTtlMs)) return null;
  return {
    stampedLegacy: !hasSavedAt,
    pair: [
      item.url,
      Object.freeze({
        etag: item.etag,
        body: item.body,
        bytes: etagEntryBytes(item.url, item.etag, item.body),
        hasNextPage: typeof item.hasNextPage === "boolean" && item.hasNextPage,
        savedAtMs,
      }),
    ],
  };
}

function loadEtagDiskCache(
  filePath: string,
  now: number,
  entryTtlMs: number,
  onWarning?: (repository: string, message: string) => void,
): {
  readonly entries: readonly (readonly [string, EtagCacheEntry])[];
  readonly stampedLegacy: boolean;
} {
  if (!existsSync(filePath)) return { entries: [], stampedLegacy: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    onWarning?.("*", `ETag disk cache read failed: ${describeUnreadableCache(filePath, error)}`);
    return { entries: [], stampedLegacy: false };
  }
  const raw = parsed as { schemaVersion?: unknown; entries?: unknown };
  if (raw?.schemaVersion !== 1 || !Array.isArray(raw.entries)) {
    return { entries: [], stampedLegacy: false };
  }
  const out: (readonly [string, EtagCacheEntry])[] = [];
  let stampedLegacy = false;
  for (const item of raw.entries as Record<string, unknown>[]) {
    const parsedEntry = parseEtagDiskEntry(item, now, entryTtlMs);
    if (!parsedEntry) continue;
    if (parsedEntry.stampedLegacy) stampedLegacy = true;
    out.push(parsedEntry.pair);
  }
  return { entries: out, stampedLegacy };
}

function saveEtagDiskCache(
  filePath: string,
  entries: Iterable<readonly [string, EtagCacheEntry]>,
  now: number,
  onWarning?: (repository: string, message: string) => void,
): boolean {
  const body = JSON.stringify({
    schemaVersion: 1,
    entries: [...entries].map(([url, entry]) => ({
      url,
      etag: entry.etag,
      hasNextPage: entry.hasNextPage,
      ...(entry.savedAtMs === undefined ? {} : { savedAtMs: entry.savedAtMs }),
      body: entry.body,
    })),
  });
  const tmpPath = `${filePath}.${process.pid}.${now}.tmp`;
  try {
    writeFileAtomically(filePath, tmpPath, body);
    return true;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    onWarning?.("*", `ETag disk cache write failed: ${msg}`);
    return false;
  }
}

export function createEtagDiskStore(
  filePath: string | null,
  optionsOrOnWarning?: ((repository: string, message: string) => void) | EtagDiskStoreOptions,
) {
  const opts: EtagDiskStoreOptions =
    typeof optionsOrOnWarning === "function"
      ? { onWarning: optionsOrOnWarning }
      : (optionsOrOnWarning ?? {});
  const nowMs = opts.nowMs ?? Date.now;
  const persistIntervalMs = Math.max(0, opts.persistIntervalMs ?? DEFAULT_ETAG_PERSIST_INTERVAL_MS);
  const entryTtlMs = Math.max(1, opts.entryTtlMs ?? DEFAULT_ETAG_ENTRY_TTL_MS);
  let dirty = false;
  let lastPersistAtMs: number | null = null;

  function pruneStaleEntries(cache: BoundedLruCache<string, EtagCacheEntry>, now: number): void {
    for (const [url, entry] of [...cache.entries()]) {
      if (isStaleEtagEntry(entry.savedAtMs, now, entryTtlMs)) cache.delete(url);
    }
  }

  return Object.freeze({
    hydrate(cache: BoundedLruCache<string, EtagCacheEntry>): void {
      if (filePath === null) return;
      const loaded = loadEtagDiskCache(filePath, nowMs(), entryTtlMs, opts.onWarning);
      for (const [url, entry] of loaded.entries) {
        cache.set(url, entry, entry.bytes);
      }
      if (loaded.stampedLegacy) dirty = true;
    },
    markDirty(): void {
      dirty = true;
    },
    persist(
      cache: BoundedLruCache<string, EtagCacheEntry>,
      persistOpts?: { readonly force?: boolean },
    ): boolean {
      if (filePath === null || !dirty) return false;
      const now = nowMs();
      const force = persistOpts?.force ?? true;
      if (
        !force &&
        lastPersistAtMs !== null &&
        persistIntervalMs > 0 &&
        now - lastPersistAtMs < persistIntervalMs
      ) {
        return false;
      }
      pruneStaleEntries(cache, now);
      const saved = saveEtagDiskCache(filePath, cache.entries(), now, opts.onWarning);
      if (saved) lastPersistAtMs = now;
      dirty = !saved;
      return saved;
    },
  });
}
