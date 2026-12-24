import {
  type CcarHealthSnapshot,
  createUnavailableCcarSnapshot,
  normalizeCcarStatusPayload,
} from "../../shared/ccar-types.ts";
import { errorMessage, trimTrailingSlashes, tryParseJson } from "../../shared/guards.ts";

const DEFAULT_CCAR_TIMEOUT_MS = 3000;
const STATUS_PATH = "/api/status";
const ALLOWED_LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

export interface CcarClientOptions {
  readonly url?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface CcarClient {
  readonly endpointUrl: string;
  readonly fetchStatus: (observedAt: string) => Promise<CcarHealthSnapshot>;
  readonly getLastSnapshot: () => CcarHealthSnapshot | null;
}

export function validateLoopbackCcarUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed === "") {
    throw new RangeError("ccar URL must be a non-empty loopback URL");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new RangeError(`Invalid ccar URL: "${rawUrl}"`);
  }
  const hasSupportedScheme = parsed.protocol === "http:" || parsed.protocol === "https:";
  if (!hasSupportedScheme) {
    throw new RangeError(`ccar URL must use http or https (got "${parsed.protocol}")`);
  }
  const hasEmbeddedCredentials = parsed.username !== "" || parsed.password !== "";
  if (hasEmbeddedCredentials) {
    throw new RangeError("ccar URL must not contain embedded credentials");
  }
  const hostLower = parsed.hostname.toLowerCase();
  if (!ALLOWED_LOOPBACK_HOSTNAMES.has(hostLower)) {
    throw new RangeError(
      `ccar URL must target loopback host 127.0.0.1, ::1, or localhost (refused "${parsed.hostname}")`,
    );
  }
  const normalizedPath = trimTrailingSlashes(parsed.pathname);
  if (normalizedPath === "" || normalizedPath === "/") {
    parsed.pathname = STATUS_PATH;
  } else if (normalizedPath !== STATUS_PATH) {
    throw new RangeError(
      `ccar URL path must be "/" or "${STATUS_PATH}" (got "${parsed.pathname}")`,
    );
  }
  parsed.search = "";
  parsed.hash = "";
  return parsed.href;
}

function buildRequestHeaders(etag: string | null): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (etag) headers["if-none-match"] = etag;
  return headers;
}

function readEtagHeader(headers: Headers): string | null {
  const raw = headers.get("etag")?.trim() ?? "";
  return raw === "" ? null : raw;
}

export function createCcarClient(options: CcarClientOptions): CcarClient | null {
  const rawUrl = options.url?.trim() ?? "";
  if (rawUrl === "") return null;

  const endpointUrl = validateLoopbackCcarUrl(rawUrl);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = Math.max(250, options.timeoutMs ?? DEFAULT_CCAR_TIMEOUT_MS);

  let lastEtag: string | null = null;
  let lastSnapshot: CcarHealthSnapshot | null = null;
  let payloadForLastEtag: CcarHealthSnapshot | null = null;

  function buildCached304Snapshot(observedAt: string): CcarHealthSnapshot {
    if (payloadForLastEtag) {
      lastSnapshot = Object.freeze({ ...payloadForLastEtag, observedAt, fromCache: true });
      return lastSnapshot;
    }
    return createUnavailableCcarSnapshot({
      endpointUrl,
      observedAt,
      error: "ccar returned 304 Not Modified without a cached payload",
    });
  }

  function recordUnavailable(observedAt: string, error: string): CcarHealthSnapshot {
    lastSnapshot = createUnavailableCcarSnapshot({ endpointUrl, observedAt, error });
    return lastSnapshot;
  }

  async function fetchStatus(observedAt: string): Promise<CcarHealthSnapshot> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      const response = await fetchImpl(endpointUrl, {
        method: "GET",
        headers: buildRequestHeaders(lastEtag),
        signal: controller.signal,
        redirect: "error",
      });
      if (response.status === 304) return buildCached304Snapshot(observedAt);
      if (!response.ok) {
        return recordUnavailable(observedAt, `ccar /api/status HTTP ${response.status}`);
      }
      const etag = readEtagHeader(response.headers);
      const parsed = tryParseJson(await response.text());
      if (!parsed.ok) {
        return recordUnavailable(
          observedAt,
          `${endpointUrl} sent a reply that is not valid JSON. Fix: set ccarUrl (--ccar-url) to the address of a running ccar. Not a fix: sending the same request again`,
        );
      }
      lastSnapshot = normalizeCcarStatusPayload({
        raw: parsed.value,
        endpointUrl,
        observedAt,
        fromCache: false,
      });
      payloadForLastEtag = lastSnapshot.available ? lastSnapshot : null;
      lastEtag = payloadForLastEtag ? etag : null;
      return lastSnapshot;
    } catch (error) {
      return recordUnavailable(observedAt, `ccar unreachable: ${errorMessage(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  return Object.freeze({
    endpointUrl,
    fetchStatus,
    getLastSnapshot: () => lastSnapshot,
  });
}
