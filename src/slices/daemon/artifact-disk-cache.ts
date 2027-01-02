import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";

import { errorMessage, isPlainObject } from "../../shared/guards.ts";
import { writeFileAtomically } from "./atomic-file.ts";
import { parseJsonlText } from "./zip-extractor.ts";

export const MAX_ARTIFACT_CACHE_SIZE = 6000;
export const MAX_ARTIFACT_CACHE_ENTRIES_PER_REPO = 400;
export const ARTIFACT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface CachedArtifactEntry {
  readonly id: number;
  readonly repository: string;
  readonly cachedAtMs: number;
  readonly records: readonly Record<string, unknown>[];
  readonly spanRunIds: readonly string[];
  readonly laneOutcomeRunIds: readonly string[];
}

export interface ArtifactDiskCacheOptions {
  readonly filePath: string;
  readonly maxEntries?: number;
  readonly ttlMs?: number;
  readonly nowMs?: () => number;
  readonly onWarning?: (repository: string, message: string) => void;
}

export function resolveDefaultArtifactCachePath(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const xdgState = env.XDG_STATE_HOME?.trim();
  const stateBase = xdgState ? xdgState : path.join(homedir(), ".local", "state");
  return path.join(stateBase, "automation-console", "artifact-cache.jsonl");
}

export function resolveSiblingStatePath(
  cacheFilePath: string | null | undefined,
  explicit: string | null | undefined,
  fileName: string,
): string | null {
  if (explicit !== undefined) return explicit;
  return typeof cacheFilePath === "string" && cacheFilePath.trim() !== ""
    ? path.join(path.dirname(cacheFilePath.trim()), fileName)
    : null;
}

function toStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return Object.freeze([]);
  return Object.freeze(
    value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );
}

function readCacheFile(options: ArtifactDiskCacheOptions): string {
  if (!existsSync(options.filePath)) return "";
  try {
    return readFileSync(options.filePath, "utf8");
  } catch (error) {
    options.onWarning?.("*", `artifact disk cache read failed: ${errorMessage(error)}`);
    return "";
  }
}

function parseCachedEntry(parsed: Record<string, unknown>): CachedArtifactEntry | null {
  const { id, cachedAtMs, records } = parsed;
  const repository = typeof parsed.repository === "string" ? parsed.repository.trim() : "";
  if (typeof id !== "number" || !Number.isFinite(id) || !repository) return null;
  if (typeof cachedAtMs !== "number" || !Number.isFinite(cachedAtMs)) return null;
  if (!Array.isArray(records)) return null;
  return Object.freeze({
    id,
    repository,
    cachedAtMs,
    records: Object.freeze(records.filter(isPlainObject)),
    spanRunIds: toStringArray(parsed.spanRunIds),
    laneOutcomeRunIds: toStringArray(parsed.laneOutcomeRunIds),
  });
}

export function loadArtifactDiskCache(
  options: ArtifactDiskCacheOptions,
): readonly CachedArtifactEntry[] {
  const maxEntries = Math.max(1, options.maxEntries ?? MAX_ARTIFACT_CACHE_SIZE);
  const ttlMs = Math.max(1, options.ttlMs ?? ARTIFACT_CACHE_TTL_MS);
  const now = (options.nowMs ?? Date.now)();

  let brokenLineCount = 0;
  const lines = parseJsonlText(readCacheFile(options), () => {
    brokenLineCount += 1;
  });
  if (brokenLineCount > 0) {
    options.onWarning?.(
      "*",
      `artifact disk cache is incomplete: broken JSONL lines skipped: ${brokenLineCount}`,
    );
  }

  const byId = new Map<number, CachedArtifactEntry>();
  for (const parsed of lines) {
    const entry = parseCachedEntry(parsed);
    if (entry === null || now - entry.cachedAtMs > ttlMs) continue;
    byId.delete(entry.id);
    byId.set(entry.id, entry);
  }
  return Object.freeze([...byId.values()].slice(-maxEntries));
}

export function saveArtifactDiskCache(
  options: ArtifactDiskCacheOptions & { readonly entries: readonly CachedArtifactEntry[] },
): boolean {
  const maxEntries = Math.max(1, options.maxEntries ?? MAX_ARTIFACT_CACHE_SIZE);
  const ttlMs = Math.max(1, options.ttlMs ?? ARTIFACT_CACHE_TTL_MS);
  const now = (options.nowMs ?? Date.now)();

  const fresh = options.entries.filter(
    (entry) =>
      Number.isFinite(entry.id) &&
      entry.repository.trim() !== "" &&
      Number.isFinite(entry.cachedAtMs) &&
      now - entry.cachedAtMs <= ttlMs &&
      entry.records.length > 0,
  );
  const bounded = fresh.length > maxEntries ? fresh.slice(fresh.length - maxEntries) : fresh;

  const body =
    bounded
      .map((entry) =>
        JSON.stringify({
          schemaVersion: 1,
          id: entry.id,
          repository: entry.repository,
          cachedAtMs: entry.cachedAtMs,
          records: entry.records,
          spanRunIds: entry.spanRunIds,
          laneOutcomeRunIds: entry.laneOutcomeRunIds,
        }),
      )
      .join("\n") + (bounded.length > 0 ? "\n" : "");

  const tmpPath = `${options.filePath}.${process.pid}.${now}.tmp`;
  try {
    writeFileAtomically(options.filePath, tmpPath, body);
    return true;
  } catch (error) {
    options.onWarning?.("*", `artifact disk cache write failed: ${errorMessage(error)}`);
    return false;
  }
}

function loadArtifactEvictionFloors(
  filePath: string | null,
  onWarning?: (repository: string, message: string) => void,
): Map<string, number> {
  const floors = new Map<string, number>();
  if (filePath === null || !existsSync(filePath)) return floors;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!isPlainObject(parsed) || parsed.schemaVersion !== 1 || !isPlainObject(parsed.floors)) {
      return floors;
    }
    for (const [repo, rawId] of Object.entries(parsed.floors)) {
      const key = repo.trim();
      if (key && typeof rawId === "number" && Number.isSafeInteger(rawId) && rawId > 0) {
        floors.set(key, rawId);
      }
    }
  } catch (error) {
    onWarning?.("*", `artifact high-water cache read failed: ${errorMessage(error)}`);
  }
  return floors;
}

function saveArtifactEvictionFloors(
  filePath: string | null,
  floors: ReadonlyMap<string, number>,
  nowMs: () => number = Date.now,
  onWarning?: (repository: string, message: string) => void,
): boolean {
  if (filePath === null) return false;
  const serialized: Record<string, number> = {};
  for (const [repo, id] of floors) {
    if (repo.trim() && Number.isSafeInteger(id) && id > 0) serialized[repo] = id;
  }
  const body = `${JSON.stringify({ schemaVersion: 1, floors: serialized })}\n`;
  const tmpPath = `${filePath}.${process.pid}.${nowMs()}.tmp`;
  try {
    writeFileAtomically(filePath, tmpPath, body);
    return true;
  } catch (error) {
    onWarning?.("*", `artifact high-water cache write failed: ${errorMessage(error)}`);
    return false;
  }
}

export function createArtifactEvictionFloorStore(
  cacheFilePath: string | null,
  nowMs: () => number,
  onWarning?: (repository: string, message: string) => void,
) {
  const filePath = resolveSiblingStatePath(cacheFilePath, undefined, "artifact-highwater.json");
  const floors = loadArtifactEvictionFloors(filePath, onWarning);
  let dirty = false;
  return Object.freeze({
    get: (repository: string): number | null => floors.get(repository) ?? null,
    recordEviction(repository: string, id: number): void {
      if (!Number.isSafeInteger(id) || id <= 0) return;
      const prev = floors.get(repository) ?? 0;
      if (id > prev) {
        floors.set(repository, id);
        dirty = true;
      }
    },
    prune(activeRepoKeys: ReadonlySet<string>): void {
      for (const repo of [...floors.keys()]) {
        if (!activeRepoKeys.has(repo)) {
          floors.delete(repo);
          dirty = true;
        }
      }
    },
    flush(): void {
      if (filePath !== null && dirty) {
        dirty = !saveArtifactEvictionFloors(filePath, floors, nowMs, onWarning);
      }
    },
  });
}

export function hydrateArtifactCacheFromDisk(
  cache: { readonly set: (id: number, entry: CachedArtifactEntry, bytes: number) => boolean },
  estimateBytes: (entry: CachedArtifactEntry) => number,
  options: {
    readonly filePath: string | null;
    readonly maxEntries: number;
    readonly ttlMs: number;
    readonly nowMs: () => number;
    readonly onWarning?: (repository: string, message: string) => void;
  },
): void {
  if (options.filePath === null) return;
  const hydrated = loadArtifactDiskCache({
    filePath: options.filePath,
    maxEntries: options.maxEntries,
    ttlMs: options.ttlMs,
    nowMs: options.nowMs,
    ...(options.onWarning ? { onWarning: options.onWarning } : {}),
  });
  for (const entry of hydrated) {
    cache.set(entry.id, entry, estimateBytes(entry));
  }
}
