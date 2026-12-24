import type http from "node:http";

import { errorMessage } from "../../shared/guards.ts";
import {
  DEFAULT_MAX_MEDIA_ARTIFACT_BYTES,
  extractZipEntries,
  type RunArtifactsFetcher,
} from "../daemon/index.ts";
import { type HilRouteOptions, isValidRepositoryName, resolveHilAccess } from "./hil-validators.ts";
import type { createRequestResponder } from "./http-errors.ts";
import type { DashboardSnapshot } from "./render-cache.ts";
import { scrubSecretText } from "./secret-scrub.ts";

type Responder = ReturnType<typeof createRequestResponder>;

const MEDIA_MIME_BY_EXT: Readonly<Record<string, string>> = Object.freeze({
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
});

const TEXT_MIME_PREFIXES = ["text/", "application/json"];
const ARTIFACTS_LIST_RE = /^\/api\/runs\/([^/]+)(?:\/([^/]+))?\/(\d{1,20})\/artifacts$/u;
const ARTIFACT_MEDIA_RE =
  /^\/api\/runs\/([^/]+)(?:\/([^/]+))?\/(\d{1,20})\/artifacts\/(\d{1,20})\/media$/u;

export interface RunMediaRouteContext {
  readonly req: http.IncomingMessage;
  readonly res: http.ServerResponse;
  readonly method: string;
  readonly url: URL;
  readonly cspHeader: string;
  readonly allowRemoteFetch: boolean;
  readonly responder: Responder;
  readonly getSnapshot: () => DashboardSnapshot;
  readonly hil?: HilRouteOptions | undefined;
  readonly fetchRunArtifacts?: RunArtifactsFetcher | undefined;
  readonly maxMediaBytes?: number | undefined;
}

export function resolveRunMediaAllowedMethods(pathname: string): string | null {
  if (ARTIFACTS_LIST_RE.test(pathname) || ARTIFACT_MEDIA_RE.test(pathname)) {
    return "GET, HEAD";
  }
  return null;
}

function decodeValidRepo(part1: string, part2?: string): string | null {
  try {
    const decoded = part2
      ? `${decodeURIComponent(part1).trim()}/${decodeURIComponent(part2).trim()}`
      : decodeURIComponent(part1).trim();
    return isValidRepositoryName(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function isPermittedMediaRepo(
  repo: string,
  snap: DashboardSnapshot,
  hil: HilRouteOptions | undefined,
): boolean {
  if (resolveHilAccess(hil).isRepoAllowed(repo)) return true;
  const known = new Set<string>();
  for (const r of snap.status?.repositories ?? []) known.add(r.repository.toLowerCase());
  for (const c of snap.repoConventions ?? []) known.add(c.repository.toLowerCase());
  return known.has(repo.toLowerCase());
}

function normalizeEntryPath(
  raw: string | null,
): { readonly ok: true; readonly value: string } | { readonly ok: false } {
  if (raw === null || raw.trim() === "") return { ok: true, value: "" };
  const clean = raw.trim().replace(/^\/+/u, "");
  if (!clean || clean.includes("..") || clean.includes("\\") || clean.includes("\0")) {
    return { ok: false };
  }
  return { ok: true, value: clean };
}

function mimeForFilename(name: string): string | null {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = lower.slice(dot);
  return Object.hasOwn(MEDIA_MIME_BY_EXT, ext) ? (MEDIA_MIME_BY_EXT[ext] ?? null) : null;
}

function sniffBinaryMime(bytes: Uint8Array): string | null {
  if (bytes.byteLength >= 8) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return "image/png";
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
      return "video/mp4";
    }
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
      return "video/webm";
    }
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function isZipArchive(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
  );
}

function resolveNamedOrSniffedMime(name: string, bytes: Uint8Array): string | null {
  if (name) {
    const byExt = mimeForFilename(name);
    if (byExt) return byExt;
    const base = name.slice(name.lastIndexOf("/") + 1);
    if (base.includes(".")) return null;
  }
  return sniffBinaryMime(bytes);
}

function resolveMediaPayload(
  rawBytes: Uint8Array,
  requestedEntry: string,
  maxMediaBytes: number,
):
  | { readonly ok: true; readonly bytes: Uint8Array; readonly contentType: string }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: "NOT_FOUND" | "UNSUPPORTED_MEDIA_TYPE";
      readonly message: string;
    } {
  if (isZipArchive(rawBytes)) {
    const entries = extractZipEntries(rawBytes, {
      maxArchiveBytes: maxMediaBytes,
      maxEntryBytes: maxMediaBytes,
      maxTotalBytes: maxMediaBytes * 2,
    });
    const match = requestedEntry
      ? entries.find((e) => e.name.replace(/^\/+/u, "") === requestedEntry)
      : entries.find((e) => mimeForFilename(e.name) !== null);
    if (!match) {
      return {
        ok: false,
        status: 404,
        code: "NOT_FOUND",
        message: "Artifact media entry not found",
      };
    }
    const contentType = resolveNamedOrSniffedMime(match.name, match.data);
    if (!contentType) {
      return {
        ok: false,
        status: 415,
        code: "UNSUPPORTED_MEDIA_TYPE",
        message: "Unsupported artifact media type",
      };
    }
    return { ok: true, bytes: match.data, contentType };
  }
  const contentType = resolveNamedOrSniffedMime(requestedEntry, rawBytes);
  if (!contentType) {
    return {
      ok: false,
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "Unsupported artifact media type",
    };
  }
  return { ok: true, bytes: rawBytes, contentType };
}

function parseByteRange(
  header: string,
  totalLength: number,
): { readonly ok: true; readonly start: number; readonly end: number } | { readonly ok: false } {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim());
  if (!match || totalLength <= 0) return { ok: false };
  const rawStart = match[1] ?? "";
  const rawEnd = match[2] ?? "";
  if (rawStart === "" && rawEnd === "") return { ok: false };
  if (rawStart === "") {
    const suffix = Number.parseInt(rawEnd, 10);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { ok: false };
    const start = Math.max(0, totalLength - suffix);
    return { ok: true, start, end: totalLength - 1 };
  }
  const start = Number.parseInt(rawStart, 10);
  const end =
    rawEnd === "" ? totalLength - 1 : Math.min(totalLength - 1, Number.parseInt(rawEnd, 10));
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start > end ||
    start >= totalLength
  ) {
    return { ok: false };
  }
  return { ok: true, start, end };
}

function sendMediaBytes(ctx: RunMediaRouteContext, bytes: Uint8Array, contentType: string): void {
  const isText = TEXT_MIME_PREFIXES.some((prefix) => contentType.startsWith(prefix));
  const payload = isText
    ? Buffer.from(scrubSecretText(new TextDecoder("utf-8").decode(bytes)), "utf8")
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const baseHeaders: Record<string, string> = {
    "content-type": contentType,
    "accept-ranges": "bytes",
    "content-security-policy": ctx.cspHeader,
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "cache-control": "no-store",
  };
  const isHead = ctx.method === "HEAD";
  const rangeHeader = typeof ctx.req.headers.range === "string" ? ctx.req.headers.range : "";
  if (!rangeHeader) {
    ctx.res.writeHead(200, { ...baseHeaders, "content-length": String(payload.byteLength) });
    ctx.res.end(isHead ? undefined : payload);
    return;
  }
  const parsed = parseByteRange(rangeHeader, payload.byteLength);
  if (!parsed.ok) {
    ctx.res.writeHead(416, {
      ...baseHeaders,
      "content-range": `bytes */${payload.byteLength}`,
      "content-length": "0",
    });
    ctx.res.end();
    return;
  }
  const slice = payload.subarray(parsed.start, parsed.end + 1);
  ctx.res.writeHead(206, {
    ...baseHeaders,
    "content-range": `bytes ${parsed.start}-${parsed.end}/${payload.byteLength}`,
    "content-length": String(slice.byteLength),
  });
  ctx.res.end(isHead ? undefined : slice);
}

function mapMediaFetchError(ctx: RunMediaRouteContext, error: unknown): void {
  if (ctx.res.headersSent) return;
  const msg = errorMessage(error);
  if (msg.includes("exceeds maximum size")) {
    ctx.responder.sendError(413, "PAYLOAD_TOO_LARGE", msg);
    return;
  }
  if (msg.includes("HTTP 404") || msg.includes("HTTP 410")) {
    ctx.responder.sendError(404, "NOT_FOUND", "Run artifact not found or expired");
    return;
  }
  ctx.responder.sendError(502, "UPSTREAM_FAILED", `Artifact media fetch failed: ${msg}`);
}

async function handleMediaDownload(
  ctx: RunMediaRouteContext,
  repo: string,
  artifactId: number,
  fetcher: RunArtifactsFetcher,
): Promise<void> {
  const entryCheck = normalizeEntryPath(ctx.url.searchParams.get("entry"));
  if (!entryCheck.ok) {
    ctx.responder.sendError(400, "BAD_REQUEST", "Invalid artifact entry path");
    return;
  }
  const maxMediaBytes = Math.max(1024, ctx.maxMediaBytes ?? DEFAULT_MAX_MEDIA_ARTIFACT_BYTES);
  const rawBytes = await fetcher.downloadRunArtifact(repo, artifactId);
  if (rawBytes.byteLength > maxMediaBytes) {
    ctx.responder.sendError(
      413,
      "PAYLOAD_TOO_LARGE",
      `Artifact download exceeds maximum size (${maxMediaBytes} bytes)`,
    );
    return;
  }
  const resolved = resolveMediaPayload(rawBytes, entryCheck.value, maxMediaBytes);
  if (!resolved.ok) {
    ctx.responder.sendError(resolved.status, resolved.code, resolved.message);
    return;
  }
  sendMediaBytes(ctx, resolved.bytes, resolved.contentType);
}

export function handleRunMediaRoute(ctx: RunMediaRouteContext): boolean {
  const { pathname } = ctx.url;
  const listMatch = ARTIFACTS_LIST_RE.exec(pathname);
  const mediaMatch = ARTIFACT_MEDIA_RE.exec(pathname);
  if (!listMatch && !mediaMatch) return false;
  if (!ctx.allowRemoteFetch) {
    ctx.responder.sendError(
      403,
      "FORBIDDEN_ORIGIN",
      "Forbidden (same-origin or X-Console-Token required for artifact media proxy)",
    );
    return true;
  }
  const match = listMatch ?? mediaMatch;
  const repo = decodeValidRepo(match?.[1] ?? "", match?.[2]);
  const runId = match?.[3] ?? "";
  if (!repo) {
    ctx.responder.sendError(400, "BAD_REQUEST", "Invalid repository format (expected owner/repo)");
    return true;
  }
  if (!isPermittedMediaRepo(repo, ctx.getSnapshot(), ctx.hil)) {
    ctx.responder.sendError(403, "FORBIDDEN_POLICY", "Repository is not monitored or allowlisted");
    return true;
  }
  const fetcher = ctx.fetchRunArtifacts;
  if (!fetcher) {
    ctx.responder.sendError(503, "SERVICE_UNAVAILABLE", "Run artifact proxy is not configured");
    return true;
  }
  const task = listMatch
    ? fetcher
        .listRunArtifacts(repo, runId)
        .then((artifacts) =>
          ctx.responder.sendJson(200, { schemaVersion: 1, repository: repo, runId, artifacts }),
        )
    : handleMediaDownload(ctx, repo, Number.parseInt(mediaMatch?.[4] ?? "0", 10), fetcher);
  void task.catch((err: unknown) => mapMediaFetchError(ctx, err));
  return true;
}
