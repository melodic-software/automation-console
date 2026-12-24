import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import type http from "node:http";
import path from "node:path";

import { resolveConsoleSwitches } from "../../shared/config-switches.ts";
import { isPlainObject } from "../../shared/guards.ts";
import type { createRequestResponder } from "./http-errors.ts";
import { isSameOriginRequest, readBoundedBody } from "./loopback-security.ts";
import { REDACTED_VALUE, scrubSecrets } from "./secret-scrub.ts";

/** Supported OTLP/HTTP JSON ingest signal paths. */
export type OtlpIngestSignal = "traces" | "logs";

/** Summary emitted whenever an OTLP/HTTP JSON batch is accepted. */
export interface OtlpIngestReceipt {
  readonly schemaVersion: 1;
  readonly signal: OtlpIngestSignal;
  readonly receivedAt: string;
  readonly recordCount: number;
}

/** Configuration for the loopback-only OTLP/HTTP JSON ingest route. */
export interface OtlpIngestOptions {
  readonly enabled?: boolean | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly spoolPath?: string | undefined;
  readonly maxPayloadBytes?: number | undefined;
  readonly maxSpoolBytes?: number | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly onIngested?: ((receipt: OtlpIngestReceipt) => void) | undefined;
}

/** Default maximum accepted OTLP JSON request body size (256 KiB). */
export const DEFAULT_MAX_OTLP_PAYLOAD_BYTES = 256 * 1024;

/** Default maximum JSONL spool size before single-generation rotation (8 MiB). */
export const DEFAULT_MAX_OTLP_SPOOL_BYTES = 8 * 1024 * 1024;

const MAX_ATTR_WALK_DEPTH = 24;
const OTLP_PATH_SIGNAL: Readonly<Record<string, OtlpIngestSignal>> = Object.freeze({
  "/v1/traces": "traces",
  "/v1/logs": "logs",
});

type Responder = ReturnType<typeof createRequestResponder>;

/** Context passed to the loopback OTLP/HTTP JSON POST handler. */
export interface HandleOtlpIngestContext {
  readonly req: http.IncomingMessage;
  readonly pathname: string;
  readonly port: number;
  readonly options?: OtlpIngestOptions | undefined;
  readonly responder: Responder;
}

/** Resolve whether OTLP ingest is enabled under fail-closed canonical switch semantics. */
export function isOtlpIngestEnabled(options?: OtlpIngestOptions): boolean {
  if (typeof options?.enabled === "boolean") {
    return options.enabled;
  }
  return resolveConsoleSwitches(options?.env).otlpIngestEnabled;
}

/** Return the OTLP signal name for `/v1/traces` or `/v1/logs`, or null for other paths. */
export function resolveOtlpIngestSignal(pathname: string): OtlpIngestSignal | null {
  return OTLP_PATH_SIGNAL[pathname] ?? null;
}

/** Verify fail-closed that a remote socket address is strictly loopback. */
export function isLoopbackRemoteAddress(remoteAddress: string | undefined): boolean {
  if (typeof remoteAddress !== "string" || remoteAddress.trim().length === 0) {
    return false;
  }
  const norm = remoteAddress.trim().toLowerCase();
  return norm === "127.0.0.1" || norm === "::1" || norm === "::ffff:127.0.0.1";
}

function isJsonContentType(contentType: string | string[] | undefined): boolean {
  if (typeof contentType !== "string") return false;
  const media = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return media === "application/json";
}

function isSensitiveAttributeKey(key: string): boolean {
  const probed = scrubSecrets({ [key]: "probe" }) as Record<string, unknown>;
  return probed[key] === REDACTED_VALUE || probed[REDACTED_VALUE] === REDACTED_VALUE;
}

function redactOtlpAttributeEntry(entry: unknown, depth: number): unknown {
  if (!isPlainObject(entry)) return redactOtlpAttributesNode(entry, depth + 1);
  if (typeof entry.key === "string" && isSensitiveAttributeKey(entry.key)) {
    return { key: entry.key, value: { stringValue: REDACTED_VALUE } };
  }
  return redactOtlpAttributesNode(entry, depth + 1);
}

function redactOtlpAttributesNode(node: unknown, depth = 0): unknown {
  if (node === null || typeof node !== "object" || depth >= MAX_ATTR_WALK_DEPTH) {
    return node;
  }
  if (Array.isArray(node)) {
    return node.map((item) => redactOtlpAttributesNode(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if ((k === "attributes" || k === "values") && Array.isArray(v)) {
      out[k] = v.map((entry) => redactOtlpAttributeEntry(entry, depth + 1));
    } else {
      out[k] = redactOtlpAttributesNode(v, depth + 1);
    }
  }
  return out;
}

function countNestedOtlpItems(
  containers: readonly unknown[],
  scopeKey: string,
  itemKey: string,
): number {
  let count = 0;
  for (const container of containers) {
    const scopes =
      isPlainObject(container) && Array.isArray(container[scopeKey])
        ? (container[scopeKey] as readonly unknown[])
        : [];
    for (const scope of scopes) {
      if (isPlainObject(scope) && Array.isArray(scope[itemKey])) {
        count += scope[itemKey].length;
      }
    }
  }
  return count;
}

function countOtlpRecords(
  payload: Record<string, unknown>,
  signal: OtlpIngestSignal,
): number | null {
  if (signal === "traces") {
    return Array.isArray(payload.resourceSpans)
      ? countNestedOtlpItems(payload.resourceSpans, "scopeSpans", "spans")
      : null;
  }
  return Array.isArray(payload.resourceLogs)
    ? countNestedOtlpItems(payload.resourceLogs, "scopeLogs", "logRecords")
    : null;
}

function appendBoundedSpoolLine(spoolPath: string, line: string, maxSpoolBytes: number): void {
  mkdirSync(path.dirname(spoolPath), { recursive: true, mode: 0o700 });
  const incomingBytes = Buffer.byteLength(line, "utf8");
  if (existsSync(spoolPath)) {
    const size = statSync(spoolPath).size;
    if (size + incomingBytes > maxSpoolBytes) {
      renameSync(spoolPath, `${spoolPath}.1`);
    }
  }
  appendFileSync(spoolPath, line, { encoding: "utf8", mode: 0o600 });
}

function validateOtlpOriginAndMedia(ctx: HandleOtlpIngestContext): boolean {
  const { req, port, responder } = ctx;
  if (!isLoopbackRemoteAddress(req.socket?.remoteAddress)) {
    responder.sendError(403, "FORBIDDEN_ORIGIN", "OTLP ingest accepts loopback requests only");
    return false;
  }
  if (!isSameOriginRequest(req.headers, port)) {
    responder.sendError(403, "FORBIDDEN_ORIGIN", "Forbidden (cross-origin OTLP ingest request)");
    return false;
  }
  if (!isJsonContentType(req.headers["content-type"])) {
    responder.sendError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type must be application/json for OTLP/HTTP JSON ingest",
    );
    return false;
  }
  return true;
}

function validateOtlpRequestGuards(ctx: HandleOtlpIngestContext): OtlpIngestSignal | null {
  const { pathname, options, responder } = ctx;
  const signal = resolveOtlpIngestSignal(pathname);
  if (!signal) {
    responder.sendError(404, "NOT_FOUND", "Not Found");
    return null;
  }
  if (!isOtlpIngestEnabled(options)) {
    responder.sendError(403, "FORBIDDEN_POLICY", "OTLP ingest is disabled", {
      hint: "Set AUTOMATION_CONSOLE_OTLP_INGEST_ENABLED=true to enable loopback OTLP ingest.",
    });
    return null;
  }
  if (!options?.spoolPath && !options?.onIngested) {
    responder.sendError(503, "SERVICE_UNAVAILABLE", "OTLP ingest sink is not configured", {
      hint: "Configure a spoolPath or onIngested sink before accepting OTLP payloads.",
    });
    return null;
  }
  return validateOtlpOriginAndMedia(ctx) ? signal : null;
}

/** Handle loopback-only OTLP/HTTP JSON POST requests to `/v1/traces` and `/v1/logs`. */
export async function handleOtlpIngestPost(ctx: HandleOtlpIngestContext): Promise<void> {
  const signal = validateOtlpRequestGuards(ctx);
  if (!signal) return;
  const { req, options, responder } = ctx;

  const maxPayloadBytes = Math.max(
    1024,
    options?.maxPayloadBytes ?? DEFAULT_MAX_OTLP_PAYLOAD_BYTES,
  );
  const bodyResult = await readBoundedBody(req, maxPayloadBytes);
  if (!bodyResult.ok) {
    responder.sendError(bodyResult.status, bodyResult.code, bodyResult.error);
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyResult.body) as unknown;
  } catch {
    responder.sendError(400, "BAD_REQUEST", "Invalid OTLP JSON payload");
    return;
  }
  if (!isPlainObject(parsed)) {
    responder.sendError(400, "BAD_REQUEST", "OTLP payload must be a JSON object");
    return;
  }

  const recordCount = countOtlpRecords(parsed, signal);
  if (recordCount === null) {
    const expectedKey = signal === "traces" ? "resourceSpans" : "resourceLogs";
    responder.sendError(
      400,
      "BAD_REQUEST",
      `OTLP ${signal} payload requires "${expectedKey}" array`,
    );
    return;
  }

  const receivedAt = (options?.nowIso ?? (() => new Date().toISOString()))();
  const scrubbedPayload = scrubSecrets(redactOtlpAttributesNode(parsed));
  const receipt: OtlpIngestReceipt = Object.freeze({
    schemaVersion: 1 as const,
    signal,
    receivedAt,
    recordCount,
  });

  if (options?.spoolPath) {
    const maxSpoolBytes = Math.max(4096, options.maxSpoolBytes ?? DEFAULT_MAX_OTLP_SPOOL_BYTES);
    const entry = JSON.stringify({ ...receipt, payload: scrubbedPayload });
    appendBoundedSpoolLine(options.spoolPath, `${entry}\n`, maxSpoolBytes);
  }
  options?.onIngested?.(receipt);

  responder.sendJson(200, {
    partialSuccess: {},
    accepted: true,
    signal,
    recordCount,
  });
}
