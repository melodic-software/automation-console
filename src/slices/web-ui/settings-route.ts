/**
 * `POST /settings` for the loopback dashboard: switches collection on or off, changes
 * the poll interval, or returns to configured defaults. Accepts only small form posts
 * from the dashboard's own origin; the daemon validates and persists the change.
 */

import type http from "node:http";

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

/** Parse the dashboard's collection form; throws `RangeError` on an invalid field. */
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

function acceptsHtml(headers: http.IncomingHttpHeaders): boolean {
  const accept = typeof headers.accept === "string" ? headers.accept : "";
  return /(?:^|,)\s*text\/html\b/iu.test(accept);
}

function acceptsJson(headers: http.IncomingHttpHeaders): boolean {
  const accept = typeof headers.accept === "string" ? headers.accept : "";
  return /(?:^|,)\s*application\/json\b/iu.test(accept);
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

function applySettingsChange(
  body: string,
  returnPath: string,
  wantsHtml: boolean,
  options: SettingsPostOptions,
): boolean {
  try {
    options.apply(parseSettingsForm(body));
    return true;
  } catch (error) {
    const isValidation = error instanceof RangeError;
    if (wantsHtml && isValidation) {
      options.redirect(appendFlashParam(returnPath, "settings-error"));
      return false;
    }
    options.sendError(
      isValidation ? 400 : 500,
      isValidation ? "BAD_REQUEST" : "INTERNAL_ERROR",
      error instanceof Error ? error.message : String(error),
    );
    return false;
  }
}

function handleRefreshAction(
  returnPath: string,
  wantsHtml: boolean,
  wantsJson: boolean,
  options: SettingsPostOptions,
): void {
  if (!options.onRefresh) {
    if (wantsJson && options.sendJson) {
      options.sendError(405, "METHOD_NOT_ALLOWED", "Live refresh is unavailable on this server");
      return;
    }
    options.redirect(returnPath);
    return;
  }
  options.onRefresh();
  if (wantsJson && options.sendJson) {
    options.sendJson(200, { schemaVersion: 1, ok: true, refreshed: true, returnPath });
    return;
  }
  options.redirect(wantsHtml ? appendFlashParam(returnPath, "refresh-started") : returnPath);
}

function processSettingsBody(
  body: string,
  headerTokenPresent: boolean,
  wantsHtml: boolean,
  wantsJson: boolean,
  options: SettingsPostOptions,
): void {
  const form = new URLSearchParams(body);
  const returnPath = safeReturnPath(form.get("return"));
  if (!headerTokenPresent && !verifyCsrfToken(options.csrfToken, form.get("_csrf"))) {
    if (wantsHtml) {
      options.redirect(appendFlashParam(returnPath, "csrf-expired"));
      return;
    }
    options.sendError(
      403,
      "FORBIDDEN_CSRF",
      "Forbidden (missing or invalid CSRF token)",
      "Include _csrf form field or X-Console-Token header from GET /api/session.",
    );
    return;
  }
  if (form.get("action") === "refresh") {
    handleRefreshAction(returnPath, wantsHtml, wantsJson, options);
    return;
  }
  if (!applySettingsChange(body, returnPath, wantsHtml, options)) return;
  if (wantsJson && options.sendJson) {
    options.sendJson(200, { schemaVersion: 1, ok: true, returnPath });
    return;
  }
  options.redirect(wantsHtml ? appendFlashParam(returnPath, "settings-saved") : returnPath);
}

/** Handle one `POST /settings` request end to end. */
export function handleSettingsPost(req: http.IncomingMessage, options: SettingsPostOptions): void {
  if (!isSameOriginRequest(req.headers, options.port)) {
    req.resume();
    options.sendError(403, "FORBIDDEN_ORIGIN", "Forbidden (cross-origin settings change)");
    return;
  }
  const wantsHtml = acceptsHtml(req.headers);
  const wantsJson = !wantsHtml && acceptsJson(req.headers);
  const headerToken = readConsoleTokenHeader(req.headers);
  if (
    headerToken.present &&
    (!headerToken.validShape || !verifyCsrfToken(options.csrfToken, headerToken.value))
  ) {
    req.resume();
    if (wantsHtml) {
      options.redirect(appendFlashParam("/", "csrf-expired"));
      return;
    }
    options.sendError(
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
        if (wantsHtml) {
          options.redirect(appendFlashParam("/", "settings-error"));
          return;
        }
        const code: HttpErrorCode = result.status === 413 ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST";
        options.sendError(result.status, code, result.error);
        return;
      }
      processSettingsBody(result.body, headerToken.present, wantsHtml, wantsJson, options);
    })
    .catch((err) => {
      options.sendError(
        500,
        "INTERNAL_ERROR",
        err instanceof Error ? err.message : "Unexpected error applying settings",
      );
    });
}
