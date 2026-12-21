import { PACKAGE_VERSION } from "../../shared/version.ts";
import type { EtagCacheEntry } from "./etag-disk-cache.ts";
import { normalizeResponseHeaders } from "./github-binary-download.ts";
import { DEFAULT_GITHUB_API_VERSION } from "./github-transport.ts";
import { cancelResponseBody, withManagedTimeout } from "./lru-cache.ts";
import { type RateLimitTracker, resolveQuotaPool } from "./rate-limit-tracker.ts";

const DEFAULT_MAX_ETAG_CACHE_ENTRIES = 4096;
const DEFAULT_MAX_ETAG_CACHE_BYTES = 64 * 1024 * 1024;
const DEFAULT_NEGATIVE_404_TTL_MS = 3_600_000;
const MAX_NEGATIVE_404_ENTRIES = 4096;

export interface NormalizedEtagClientConfig {
  readonly apiBaseUrl: string;
  readonly apiVersion: string;
  readonly token: string | null;
  readonly fetchImpl: typeof fetch;
  readonly nowMs: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly maxRetries: number;
  readonly maxRetryDelayMs: number;
  readonly requestTimeoutMs: number;
  readonly binaryTimeoutMs: number;
  readonly maxEtagCacheEntries: number;
  readonly maxEtagCacheBytes: number;
  readonly negative404TtlMs: number;
  readonly budgetReserve: number;
}

function readPositiveInt(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : fallback;
}

function readClampedInt(value: number | undefined, fallback: number, minVal: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(minVal, Math.trunc(value))
    : fallback;
}

export function normalizeEtagClientConfig(options: {
  readonly apiBaseUrl?: string;
  readonly apiVersion?: string;
  readonly token?: string | null;
  readonly fetchImpl?: typeof fetch;
  readonly nowMs?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly maxRetries?: number;
  readonly maxRetryDelayMs?: number;
  readonly maxEtagCacheEntries?: number;
  readonly maxEtagCacheBytes?: number;
  readonly negative404TtlMs?: number;
  readonly requestTimeoutMs?: number;
  readonly binaryTimeoutMs?: number;
  readonly budgetReserve?: number;
}): NormalizedEtagClientConfig {
  let base = options.apiBaseUrl ?? "https://api.github.com";
  while (base.endsWith("/")) base = base.slice(0, -1);
  return {
    apiBaseUrl: base,
    apiVersion: options.apiVersion?.trim() || DEFAULT_GITHUB_API_VERSION,
    token: options.token ?? null,
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    nowMs: options.nowMs ?? Date.now,
    sleep:
      options.sleep ??
      ((ms: number) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms);
        })),
    maxRetries: Math.max(0, options.maxRetries ?? 2),
    maxRetryDelayMs: Math.max(1000, options.maxRetryDelayMs ?? 60_000),
    requestTimeoutMs: readPositiveInt(options.requestTimeoutMs, 10_000),
    binaryTimeoutMs: readPositiveInt(options.binaryTimeoutMs, 15_000),
    maxEtagCacheEntries: readClampedInt(
      options.maxEtagCacheEntries,
      DEFAULT_MAX_ETAG_CACHE_ENTRIES,
      1,
    ),
    maxEtagCacheBytes: readClampedInt(
      options.maxEtagCacheBytes,
      DEFAULT_MAX_ETAG_CACHE_BYTES,
      1024,
    ),
    negative404TtlMs: Math.max(
      0,
      Math.trunc(options.negative404TtlMs ?? DEFAULT_NEGATIVE_404_TTL_MS),
    ),
    budgetReserve: Math.max(0, Math.trunc(options.budgetReserve ?? 0)),
  };
}

export function buildGitHubHeaders(
  token: string | null,
  body: string | undefined,
  etag: string | undefined,
  apiVersion: string = DEFAULT_GITHUB_API_VERSION,
): Record<string, string> {
  const reqHeaders: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": `automation-console/${PACKAGE_VERSION}`,
    "x-github-api-version": apiVersion.trim() || DEFAULT_GITHUB_API_VERSION,
  };
  if (body !== undefined) reqHeaders["content-type"] = "application/json";
  if (token) reqHeaders.authorization = `Bearer ${token}`;
  if (etag) reqHeaders["if-none-match"] = etag;
  return reqHeaders;
}

export type FetchAttemptOutcome<T> =
  | {
      readonly kind: "ok";
      readonly body: T;
      readonly status: number;
      readonly hdrs: Record<string, string>;
    }
  | {
      readonly kind: "304";
      readonly hdrs: Record<string, string>;
      readonly cached: EtagCacheEntry;
    }
  | {
      readonly kind: "err";
      readonly status: number;
      readonly hdrs: Record<string, string>;
    };

export async function runTimedFetchAttempt<T>(params: {
  readonly url: string;
  readonly routeLabel: string;
  readonly method: "GET" | "POST";
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly cached?: EtagCacheEntry;
  readonly project?: (raw: unknown) => T;
  readonly timeoutMs: number;
  readonly fetchImpl: typeof fetch;
  readonly quotaTracker: RateLimitTracker;
  readonly nowMs: () => number;
  readonly onRequestSent: () => void;
}): Promise<FetchAttemptOutcome<T>> {
  return withManagedTimeout(params.timeoutMs, async (signal) => {
    const response = await params.fetchImpl(params.url, {
      method: params.method,
      headers: params.headers,
      ...(params.body === undefined ? {} : { body: params.body }),
      signal,
    });
    const hdrs = normalizeResponseHeaders(response.headers);
    params.quotaTracker.update(
      resolveQuotaPool(params.routeLabel, params.url, hdrs),
      hdrs,
      params.nowMs(),
    );
    if (response.status === 304 && params.cached) {
      cancelResponseBody(response);
      return { kind: "304" as const, hdrs, cached: params.cached };
    }
    params.onRequestSent();
    if (response.ok) {
      const rawBody = await response.json();
      const body = params.project ? params.project(rawBody) : (rawBody as T);
      return { kind: "ok" as const, body, status: response.status, hdrs };
    }
    cancelResponseBody(response);
    return { kind: "err" as const, status: response.status, hdrs };
  });
}

export function recordNegative404(
  cache: Map<string, number>,
  url: string,
  expiresAtMs: number,
): void {
  if (cache.size >= MAX_NEGATIVE_404_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(url, expiresAtMs);
}
