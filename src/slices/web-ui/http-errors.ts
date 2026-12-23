/**
 * Backward-compatible structured HTTP error envelopes, RFC 9110 `Allow` header resolution,
 * structured stderr error logging, and response writers for the loopback `web-ui` server.
 */

import { randomBytes } from "node:crypto";
import type http from "node:http";

import { scrubSecrets } from "./secret-scrub.ts";

export type HttpErrorCode =
  | "METHOD_NOT_ALLOWED"
  | "INVALID_HOST"
  | "BAD_REQUEST"
  | "FORBIDDEN_ORIGIN"
  | "FORBIDDEN_CSRF"
  | "FORBIDDEN_POLICY"
  | "NOT_FOUND"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "PAYLOAD_TOO_LARGE"
  | "UNPROCESSABLE_ENTITY"
  | "UPSTREAM_FAILED"
  | "SERVICE_UNAVAILABLE"
  | "INTERNAL_ERROR";

export interface HttpErrorPayload {
  readonly schemaVersion: 1;
  readonly error: string;
  readonly code: HttpErrorCode;
  readonly hint?: string;
  readonly requestId: string;
}

interface BuildHttpErrorInput {
  readonly code: HttpErrorCode;
  readonly message: string;
  readonly hint?: string;
  readonly requestId?: string;
}

interface HttpErrorLogEntry {
  readonly requestId: string;
  readonly method: string;
  readonly pathname: string;
  readonly status: number;
  readonly code: HttpErrorCode;
  readonly durationMs: number;
}

export const JSON_TYPE = "application/json; charset=utf-8";

/** Generate a short opaque per-request correlation ID for HTTP error responses and logs. */
function createRequestId(): string {
  return randomBytes(6).toString("hex");
}

/**
 * Build a schema-versioned HTTP error payload that preserves top-level `error`
 * while adding machine-readable `code`, optional remediation `hint`, and `requestId`.
 */
export function buildHttpErrorPayload(input: BuildHttpErrorInput): HttpErrorPayload {
  return Object.freeze({
    schemaVersion: 1 as const,
    error: input.message,
    code: input.code,
    ...(input.hint ? { hint: input.hint } : {}),
    requestId: input.requestId ?? createRequestId(),
  });
}

/**
 * Compute the RFC 9110 `Allow` response header for a given route pathname.
 */
export function resolveAllowedMethods(pathname: string, hasUpdateCollection: boolean): string {
  if (
    pathname === "/api/hil/dispatch" ||
    pathname === "/api/hil/signal" ||
    (hasUpdateCollection && pathname === "/settings")
  ) {
    return "POST";
  }
  return "GET, HEAD";
}

function sanitizeLogToken(raw: string): string {
  const cleaned = raw.replace(/[\s\r\n\0]+/gu, "_").slice(0, 128);
  return cleaned || "-";
}

/**
 * Format one structured `key=value` log line for HTTP 4xx/5xx server diagnostics.
 */
export function formatHttpErrorLog(entry: HttpErrorLogEntry): string {
  const dur = Number.isFinite(entry.durationMs) ? Math.max(0, Math.round(entry.durationMs)) : 0;
  return [
    "automation-console: http v1",
    `request_id=${sanitizeLogToken(entry.requestId)}`,
    `method=${sanitizeLogToken(entry.method)}`,
    `path=${sanitizeLogToken(entry.pathname)}`,
    `status=${entry.status}`,
    `code=${entry.code}`,
    `duration_ms=${dur}`,
  ].join(" ");
}

interface RequestResponder {
  readonly requestId: string;
  readonly sendResponse: (
    statusCode: number,
    contentType: string,
    body: string,
    extraHeaders?: Readonly<Record<string, string>>,
  ) => void;
  readonly sendJson: (
    statusCode: number,
    payload: unknown,
    extraHeaders?: Readonly<Record<string, string>>,
  ) => void;
  readonly sendError: (
    statusCode: number,
    code: HttpErrorCode,
    message: string,
    extra?: { readonly hint?: string; readonly headers?: Readonly<Record<string, string>> },
  ) => void;
  readonly logIfError: (statusCode: number, payload: Record<string, unknown>) => void;
}

/** Create per-request HTTP response and structured error helpers bound to CSP headers and logger. */
export function createRequestResponder(input: {
  readonly req: http.IncomingMessage;
  readonly res: http.ServerResponse;
  readonly pathname: string;
  readonly cspHeader: string;
  readonly log?: ((line: string) => void) | undefined;
}): RequestResponder {
  const reqStart = performance.now();
  const requestId = createRequestId();
  const method = (input.req.method ?? "GET").toUpperCase();
  const isHead = method === "HEAD";

  const sendResponse: RequestResponder["sendResponse"] = (
    statusCode,
    contentType,
    body,
    extraHeaders = {},
  ) => {
    const isNoContent = statusCode === 204;
    const headers: Record<string, string> = {
      ...(isNoContent
        ? {}
        : {
            "content-type": contentType,
            "content-length": String(Buffer.byteLength(body)),
          }),
      "content-security-policy": input.cspHeader,
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "cache-control": "no-store",
      ...extraHeaders,
    };
    input.res.writeHead(statusCode, headers);
    input.res.end(isHead || isNoContent ? undefined : body);
  };

  const sendJson: RequestResponder["sendJson"] = (statusCode, payload, extraHeaders) => {
    sendResponse(statusCode, JSON_TYPE, JSON.stringify(scrubSecrets(payload)), extraHeaders);
  };

  const logIfError: RequestResponder["logIfError"] = (statusCode, payload) => {
    if (statusCode < 400 || !input.log) return;
    const code = typeof payload.code === "string" ? (payload.code as HttpErrorCode) : "BAD_REQUEST";
    const loggedRequestId =
      typeof payload.requestId === "string" && payload.requestId.trim() !== ""
        ? payload.requestId
        : requestId;
    input.log(
      formatHttpErrorLog({
        requestId: loggedRequestId,
        method,
        pathname: input.pathname,
        status: statusCode,
        code,
        durationMs: performance.now() - reqStart,
      }),
    );
  };

  const sendError: RequestResponder["sendError"] = (statusCode, code, message, extra) => {
    const payload = buildHttpErrorPayload({
      code,
      message,
      requestId,
      ...(extra?.hint ? { hint: extra.hint } : {}),
    });
    logIfError(statusCode, payload as unknown as Record<string, unknown>);
    sendJson(statusCode, payload, extra?.headers);
  };

  return { requestId, sendResponse, sendJson, sendError, logIfError };
}
