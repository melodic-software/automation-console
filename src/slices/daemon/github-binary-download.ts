import {
  calculateBackoffMs,
  isRetryableHttpStatus,
  parseRateLimitResetMs,
  parseRetryAfterMs,
} from "../../shared/contracts/index.ts";
import { errorMessage } from "../../shared/guards.ts";
import { PACKAGE_VERSION } from "../../shared/version.ts";
import { cancelResponseBody, withManagedTimeout } from "./lru-cache.ts";
import { type RateLimitTracker, resolveQuotaPool } from "./rate-limit-tracker.ts";
import { scrubToken } from "./token-provider.ts";

export function isRetryableGitHubResponse(
  status: number,
  headers: Readonly<Record<string, string | undefined>>,
): boolean {
  if (isRetryableHttpStatus(status)) return true;
  if (status !== 403) return false;
  return headers["retry-after"] !== undefined || headers["x-ratelimit-remaining"]?.trim() === "0";
}

export function resolveGitHubRetryPlan(
  headers: Readonly<Record<string, string | undefined>>,
  attempt: number,
  currentNowMs: number,
  maxRetryDelayMs: number,
): {
  readonly delayMs: number;
  readonly exceedsBudget: boolean;
  readonly source: string;
} {
  const retryAfter = parseRetryAfterMs(headers, currentNowMs);
  if (retryAfter !== undefined) {
    return {
      delayMs: retryAfter,
      exceedsBudget: retryAfter > maxRetryDelayMs,
      source: "retry-after",
    };
  }
  const remaining = headers["x-ratelimit-remaining"]?.trim();
  if (remaining === undefined || remaining === "0") {
    const resetMs = parseRateLimitResetMs(headers, currentNowMs);
    if (resetMs !== undefined) {
      return {
        delayMs: resetMs,
        exceedsBudget: resetMs > maxRetryDelayMs,
        source: "x-ratelimit-reset",
      };
    }
  }
  const delayMs = calculateBackoffMs(attempt, {
    baseDelayMs: 1000,
    maxDelayMs: maxRetryDelayMs,
    jitterRatio: 0,
  });
  return {
    delayMs: Math.min(maxRetryDelayMs, delayMs),
    exceedsBudget: false,
    source: "exponential-backoff",
  };
}

export function normalizeResponseHeaders(
  headers: Headers | Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key.toLowerCase()] = value;
    });
    return out;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      out[key.toLowerCase()] = value;
    }
  }
  return out;
}

export function resolveTrustedApiUrl(
  apiBaseUrl: string,
  routePath: string,
  label = "request",
): string {
  const baseOrigin = new URL(apiBaseUrl).origin;
  const isAbsolute = /^[a-z][a-z0-9+.-]*:/iu.test(routePath) || routePath.startsWith("//");
  const resolvedUrl = isAbsolute
    ? new URL(routePath, `${apiBaseUrl}/`)
    : new URL(`${apiBaseUrl}${routePath.startsWith("/") ? routePath : `/${routePath}`}`);
  if (resolvedUrl.origin !== baseOrigin) {
    throw new Error(`Refused ${label} for untrusted origin "${resolvedUrl.origin}"`);
  }
  return resolvedUrl.toString();
}

const MAX_BINARY_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MAX_MEDIA_ARTIFACT_BYTES = 50 * 1024 * 1024;

function binaryTooLargeError(maxBytes: number): Error {
  return new Error(`Artifact download exceeds maximum size (${maxBytes} bytes)`);
}

async function readBoundedStream(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw binaryTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function declaresTooManyBytes(response: Response, maxBytes: number): boolean {
  const length = normalizeResponseHeaders(response.headers)["content-length"];
  return length !== undefined && /^\d+$/u.test(length) && Number(length) > maxBytes;
}

async function readBoundedBinary(
  response: Response,
  routePath: string,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!response.ok) {
    cancelResponseBody(response);
    throw new Error(`GitHub API HTTP ${response.status} on ${routePath}`);
  }
  if (declaresTooManyBytes(response, maxBytes)) {
    cancelResponseBody(response);
    throw binaryTooLargeError(maxBytes);
  }
  if (response.body) return readBoundedStream(response.body, maxBytes);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > maxBytes) throw binaryTooLargeError(maxBytes);
  return bytes;
}

function resolveArtifactRedirect(location: string, requestUrl: string): string {
  const redirectUrl = new URL(location, requestUrl);
  const isLoopbackHttp =
    redirectUrl.protocol === "http:" &&
    (redirectUrl.hostname === "127.0.0.1" || redirectUrl.hostname === "localhost");
  if (redirectUrl.protocol !== "https:" && !isLoopbackHttp) {
    throw new Error(`Refused artifact redirect to unsupported protocol "${redirectUrl.protocol}"`);
  }
  return redirectUrl.toString();
}

async function withScrubbedErrors<T>(token: string | null, task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    throw new Error(scrubToken(errorMessage(error), token));
  }
}

export async function downloadGitHubBinary(params: {
  readonly apiBaseUrl: string;
  readonly apiVersion?: string;
  readonly routePath: string;
  readonly token: string | null;
  readonly fetchImpl: typeof fetch;
  readonly quotaTracker: RateLimitTracker;
  readonly nowMs: () => number;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly onRequestSent: () => void;
}): Promise<Uint8Array> {
  const {
    apiBaseUrl,
    apiVersion = "2022-11-28",
    routePath,
    token,
    fetchImpl,
    quotaTracker,
    nowMs,
    timeoutMs = 15_000,
    maxBytes = MAX_BINARY_BYTES,
    onRequestSent,
  } = params;
  const boundedMaxBytes = Math.max(1024, Math.trunc(maxBytes));
  const url = resolveTrustedApiUrl(apiBaseUrl, routePath, "binary download");
  const reqHeaders: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": `automation-console/${PACKAGE_VERSION}`,
    "x-github-api-version": apiVersion,
  };
  if (token) {
    reqHeaders.authorization = `Bearer ${token}`;
  }

  const initialResult = await withScrubbedErrors(token, () =>
    withManagedTimeout(timeoutMs, async (signal) => {
      const response = await fetchImpl(url, {
        method: "GET",
        headers: reqHeaders,
        redirect: "manual",
        signal,
      });
      const hdrs = normalizeResponseHeaders(response.headers);
      quotaTracker.update(resolveQuotaPool(routePath, url, hdrs), hdrs, nowMs());
      onRequestSent();
      if (response.status < 300 || response.status >= 400) {
        return {
          kind: "bytes" as const,
          bytes: await readBoundedBinary(response, routePath, boundedMaxBytes),
        };
      }
      cancelResponseBody(response);
      if (!hdrs.location) {
        throw new Error(
          `GitHub API HTTP ${response.status} redirect missing Location on ${routePath}`,
        );
      }
      return { kind: "redirect" as const, location: hdrs.location };
    }),
  );
  if (initialResult.kind === "bytes") return initialResult.bytes;

  const redirectUrl = resolveArtifactRedirect(initialResult.location, url);
  return withScrubbedErrors(token, () =>
    withManagedTimeout(timeoutMs, async (signal) => {
      const finalResponse = await fetchImpl(redirectUrl, {
        method: "GET",
        headers: { "user-agent": `automation-console/${PACKAGE_VERSION}` },
        redirect: "follow",
        signal,
      });
      return readBoundedBinary(finalResponse, routePath, boundedMaxBytes);
    }),
  );
}
