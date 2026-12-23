import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";

import { isPlainObject } from "../../shared/guards.ts";
import { writeFileAtomically } from "./atomic-file.ts";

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

export function loadArtifactDiskCache(
  options: ArtifactDiskCacheOptions,
): readonly CachedArtifactEntry[] {
  const maxEntries = Math.max(1, options.maxEntries ?? MAX_ARTIFACT_CACHE_SIZE);
  const ttlMs = Math.max(1, options.ttlMs ?? ARTIFACT_CACHE_TTL_MS);
  const now = (options.nowMs ?? Date.now)();

  if (!existsSync(options.filePath)) {
    return Object.freeze([]);
  }

  let raw: string;
  try {
    raw = readFileSync(options.filePath, "utf8");
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    options.onWarning?.("*", `artifact disk cache read failed: ${msg}`);
    return Object.freeze([]);
  }

  const byId = new Map<number, CachedArtifactEntry>();
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isPlainObject(parsed)) continue;
    const id = typeof parsed.id === "number" && Number.isFinite(parsed.id) ? parsed.id : null;
    const repository = typeof parsed.repository === "string" ? parsed.repository.trim() : "";
    const cachedAtMs =
      typeof parsed.cachedAtMs === "number" && Number.isFinite(parsed.cachedAtMs)
        ? parsed.cachedAtMs
        : null;
    if (
      id === null ||
      !repository ||
      cachedAtMs === null ||
      now - cachedAtMs > ttlMs ||
      !Array.isArray(parsed.records)
    ) {
      continue;
    }
    const cleanRecords = parsed.records.filter(isPlainObject);
    if (byId.has(id)) byId.delete(id);
    byId.set(
      id,
      Object.freeze({
        id,
        repository,
        cachedAtMs,
        records: Object.freeze(cleanRecords),
        spanRunIds: toStringArray(parsed.spanRunIds),
        laneOutcomeRunIds: toStringArray(parsed.laneOutcomeRunIds),
      }),
    );
  }

  const values = [...byId.values()];
  const bounded = values.length > maxEntries ? values.slice(values.length - maxEntries) : values;
  return Object.freeze(bounded);
}

export function saveArtifactDiskCache(
  options: ArtifactDiskCacheOptions & {
    readonly entries: readonly CachedArtifactEntry[];
  },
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
    const msg = error instanceof Error ? error.message : String(error);
    options.onWarning?.("*", `artifact disk cache write failed: ${msg}`);
    return false;
  }
}
