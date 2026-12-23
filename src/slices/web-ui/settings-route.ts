import type http from "node:http";

import { errorMessage } from "../../shared/guards.ts";
import type { CollectionSettingsUpdate } from "../../shared/types.ts";
import type { HttpErrorCode } from "./http-errors.ts";
import {
  isSameOriginRequest,
  readBoundedBody,
  readConsoleTokenHeader,
  verifyCsrfToken,
} from "./loopback-security.ts";

export type CollectionSettingsChange = CollectionSettingsUpdate;

const MAX_BODY_BYTES = 2048;
const FORM_TYPE = "application/x-www-form-urlencoded";

export function parseSettingsForm(body: string): CollectionSettingsUpdate {
  const form = new URLSearchParams(body);
  if (form.get("reset") === "1") return Object.freeze({ kind: "reset" as const });
  const enabled = form.get("enabled");
  const interval = form.get("interval");
  if (enabled !== null && enabled !== "on" && enabled !== "off") {
    throw new RangeError('enabled must be "on" or "off"');
  }
  if (interval !== null && !/^\d{1,5}$/u.test(interval)) {
    throw new RangeError("interval must be whole seconds");
  }
  if (enabled !== null && interval !== null) {
    return Object.freeze({
      kind: "patch" as const,
      enabled: enabled === "on",
      pollIntervalMs: Number(interval) * 1000,
    });
  }
  if (enabled !== null) {
    return Object.freeze({ kind: "patch" as const, enabled: enabled === "on" });
  }
  if (interval !== null) {
    return Object.freeze({ kind: "patch" as const, pollIntervalMs: Number(interval) * 1000 });
  }
  throw new RangeError("no collection setting given");
}

function safeReturnPath(raw: string | null): string {
  return raw && /^\/(?![/\\])[\x21-\x7e]*$/u.test(raw) && !raw.includes("\\") ? raw : "/";
}

function acceptsType(headers: http.IncomingHttpHeaders, mediaType: string): boolean {
  return new RegExp(`(?:^|,)\\s*${mediaType}\\b`, "iu").test(headers.accept ?? "");
}

function appendFlashParam(returnPath: string, flash: string): string {
  const safe = safeReturnPath(returnPath);
  const hashIdx = safe.indexOf("#");
  const base = hashIdx >= 0 ? safe.slice(0, hashIdx) : safe;
  const hash = hashIdx >= 0 ? safe.slice(hashIdx) : "";
  const qIdx = base.indexOf("?");
  const pathname = qIdx >= 0 ? base.slice(0, qIdx) : base;
  const params = new URLSearchParams(qIdx >= 0 ? base.slice(qIdx + 1) : "");
  params.set("flash", flash);
  return `${pathname}?${params.toString()}${hash}`;
}

interface SettingsPostOptions {
  readonly port: number;
  readonly csrfToken: string;
  readonly apply: (change: CollectionSettingsUpdate) => void;
  readonly onRefresh?: (() => void) | undefined;
  readonly sendError: (
    statusCode: number,
    code: HttpErrorCode,
    message: string,
    hint?: string,
  ) => void;
  readonly redirect: (location: string) => void;
  readonly sendJson?: ((statusCode: number, payload: Record<string, unknown>) => void) | undefined;
}

function createSettingsReply(headers: http.IncomingHttpHeaders, options: SettingsPostOptions) {
  const wantsHtml = acceptsType(headers, "text/html");
  const sendJson =
    !wantsHtml && acceptsType(headers, "application/json") ? options.sendJson : undefined;
  return {
    wantsJson: sendJson !== undefined,
    succeed(returnPath: string, flash: string, extra: Record<string, unknown> = {}): void {
      if (sendJson) sendJson(200, { schemaVersion: 1, ok: true, ...extra, returnPath });
      else options.redirect(wantsHtml ? appendFlashParam(returnPath, flash) : returnPath);
    },
    fail(
      returnPath: string,
      flash: string,
      ...error: Parameters<SettingsPostOptions["sendError"]>
    ): void {
      if (wantsHtml) options.redirect(appendFlashParam(returnPath, flash));
      else options.sendError(...error);
    },
  };
}

type SettingsReply = ReturnType<typeof createSettingsReply>;

function applySettingsChange(
  body: string,
  returnPath: string,
  reply: SettingsReply,
  options: SettingsPostOptions,
): void {
  try {
    options.apply(parseSettingsForm(body));
  } catch (error) {
    if (error instanceof RangeError) {
      reply.fail(returnPath, "settings-error", 400, "BAD_REQUEST", error.message);
    } else {
      options.sendError(500, "INTERNAL_ERROR", errorMessage(error));
    }
    return;
  }
  reply.succeed(returnPath, "settings-saved");
}

function handleRefreshAction(
  returnPath: string,
  reply: SettingsReply,
  options: SettingsPostOptions,
): void {
  if (!options.onRefresh) {
    if (reply.wantsJson) {
      options.sendError(405, "METHOD_NOT_ALLOWED", "Live refresh is unavailable on this server");
      return;
    }
    options.redirect(returnPath);
    return;
  }
  options.onRefresh();
  reply.succeed(returnPath, "refresh-started", { refreshed: true });
}

function processSettingsBody(
  body: string,
  headerTokenPresent: boolean,
  reply: SettingsReply,
  options: SettingsPostOptions,
): void {
  const form = new URLSearchParams(body);
  const returnPath = safeReturnPath(form.get("return"));
  if (!headerTokenPresent && !verifyCsrfToken(options.csrfToken, form.get("_csrf"))) {
    reply.fail(
      returnPath,
      "csrf-expired",
      403,
      "FORBIDDEN_CSRF",
      "Forbidden (missing or invalid CSRF token)",
      "Include _csrf form field or X-Console-Token header from GET /api/session.",
    );
    return;
  }
  if (form.get("action") === "refresh") {
    handleRefreshAction(returnPath, reply, options);
    return;
  }
  applySettingsChange(body, returnPath, reply, options);
}

export function handleSettingsPost(req: http.IncomingMessage, options: SettingsPostOptions): void {
  if (!isSameOriginRequest(req.headers, options.port)) {
    req.resume();
    options.sendError(403, "FORBIDDEN_ORIGIN", "Forbidden (cross-origin settings change)");
    return;
  }
  const reply = createSettingsReply(req.headers, options);
  const headerToken = readConsoleTokenHeader(req.headers);
  if (
    headerToken.present &&
    (!headerToken.validShape || !verifyCsrfToken(options.csrfToken, headerToken.value))
  ) {
    req.resume();
    reply.fail(
      "/",
      "csrf-expired",
      403,
      "FORBIDDEN_CSRF",
      "Forbidden (invalid CSRF token)",
      "Fetch a valid token from GET /api/session and pass X-Console-Token or _csrf.",
    );
    return;
  }
  const type = (req.headers["content-type"] ?? "").split(";")[0]?.trim();
  if (type?.toLowerCase() !== FORM_TYPE) {
    req.resume();
    options.sendError(415, "UNSUPPORTED_MEDIA_TYPE", `Unsupported Media Type (use ${FORM_TYPE})`);
    return;
  }
  void readBoundedBody(req, MAX_BODY_BYTES)
    .then((result) => {
      if (!result.ok) {
        const code: HttpErrorCode = result.status === 413 ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST";
        reply.fail("/", "settings-error", result.status, code, result.error);
        return;
      }
      processSettingsBody(result.body, headerToken.present, reply, options);
    })
    .catch((err) => {
      options.sendError(
        500,
        "INTERNAL_ERROR",
        err instanceof Error ? err.message : "Unexpected error applying settings",
      );
    });
}
