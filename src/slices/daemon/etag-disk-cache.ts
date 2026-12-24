import { existsSync, readFileSync } from "node:fs";
import process from "node:process";

import { errorMessage } from "../../shared/guards.ts";
import { writeFileAtomically } from "./atomic-file.ts";
import { type BoundedLruCache, estimateJsonBytes } from "./lru-cache.ts";

export interface EtagCacheEntry {
  readonly etag: string;
  readonly body: unknown;
  readonly bytes: number;
  readonly hasNextPage: boolean;
}

export function etagEntryBytes(url: string, etag: string, body: unknown) {
  return estimateJsonBytes(body) + Buffer.byteLength(url, "utf8") + Buffer.byteLength(etag, "utf8");
}

function loadEtagDiskCache(
  filePath: string,
  onWarning?: (repository: string, message: string) => void,
): readonly (readonly [string, EtagCacheEntry])[] {
  if (!existsSync(filePath)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    const msg =
      error instanceof SyntaxError
        ? `${filePath} is not valid JSON, so the cache starts empty. Fix: delete the file; the console writes a new one. Not a fix: turning the cache off`
        : errorMessage(error);
    onWarning?.("*", `ETag disk cache read failed: ${msg}`);
    return [];
  }
  const raw = parsed as { schemaVersion?: unknown; entries?: unknown };
  if (raw?.schemaVersion !== 1 || !Array.isArray(raw.entries)) return [];
  const out: (readonly [string, EtagCacheEntry])[] = [];
  for (const item of raw.entries as Record<string, unknown>[]) {
    if (
      typeof item?.url !== "string" ||
      typeof item.etag !== "string" ||
      item.etag === "" ||
      !("body" in item)
    ) {
      continue;
    }
    out.push([
      item.url,
      Object.freeze({
        etag: item.etag,
        body: item.body,
        bytes: etagEntryBytes(item.url, item.etag, item.body),
        hasNextPage: typeof item.hasNextPage === "boolean" && item.hasNextPage,
      }),
    ]);
  }
  return out;
}

function saveEtagDiskCache(
  filePath: string,
  entries: Iterable<readonly [string, EtagCacheEntry]>,
  onWarning?: (repository: string, message: string) => void,
): boolean {
  const body = JSON.stringify({
    schemaVersion: 1,
    entries: [...entries].map(([url, entry]) => ({
      url,
      etag: entry.etag,
      hasNextPage: entry.hasNextPage,
      body: entry.body,
    })),
  });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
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
  onWarning?: (repository: string, message: string) => void,
) {
  let dirty = false;
  return Object.freeze({
    hydrate(cache: BoundedLruCache<string, EtagCacheEntry>): void {
      if (filePath === null) return;
      for (const [url, entry] of loadEtagDiskCache(filePath, onWarning)) {
        cache.set(url, entry, entry.bytes);
      }
    },
    markDirty(): void {
      dirty = true;
    },
    persist(cache: BoundedLruCache<string, EtagCacheEntry>): boolean {
      if (filePath === null || !dirty) return false;
      const saved = saveEtagDiskCache(filePath, cache.entries(), onWarning);
      dirty = !saved;
      return saved;
    },
  });
}
