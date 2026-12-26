import type http from "node:http";

import { isPlainObject } from "../../shared/guards.ts";
import { type IncomingDaemonEvent, parseIncomingEventLine } from "../daemon/index.ts";
import { isValidRepositoryName } from "./hil-validators.ts";
import type { createRequestResponder } from "./http-errors.ts";
import { readBoundedBody, validateCsrfAndOrigin } from "./loopback-security.ts";

const MAX_EVENT_TRIGGER_BYTES = 16 * 1024;

interface EventTriggerRouteContext {
  readonly req: http.IncomingMessage;
  readonly port: number;
  readonly csrfToken: string;
  readonly onExternalEvent: ((event: IncomingDaemonEvent) => void) | undefined;
  readonly responder: ReturnType<typeof createRequestResponder>;
}

function hasJsonContentType(rawHeader: string | string[] | undefined): boolean {
  if (typeof rawHeader !== "string") return false;
  const media = rawHeader.split(";")[0]?.trim().toLowerCase() ?? "";
  return media === "application/json" || media.endsWith("+json");
}

function validateTriggerPayload(
  rawBody: string,
):
  | { readonly ok: true; readonly event: IncomingDaemonEvent }
  | { readonly ok: false; readonly error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { ok: false, error: "Invalid JSON payload" };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: "JSON object payload required" };
  }
  for (const field of ["repository", "repo"] as const) {
    if (parsed[field] !== undefined) {
      if (typeof parsed[field] !== "string" || !isValidRepositoryName(parsed[field].trim())) {
        return { ok: false, error: "Valid owner/repo repository required when specified" };
      }
    }
  }
  const normalized = parseIncomingEventLine(rawBody, "loopback-trigger");
  if (!normalized) {
    return { ok: false, error: "Unable to parse event payload" };
  }
  return { ok: true, event: normalized };
}

async function handleEventTriggerPost(ctx: EventTriggerRouteContext): Promise<void> {
  const auth = validateCsrfAndOrigin(ctx.req.headers, ctx.port, ctx.csrfToken);
  if (!auth.ok) {
    ctx.responder.sendError(auth.status, auth.code, auth.error);
    return;
  }
  if (!ctx.onExternalEvent) {
    ctx.responder.sendError(503, "SERVICE_UNAVAILABLE", "Live daemon event trigger unavailable");
    return;
  }
  if (!hasJsonContentType(ctx.req.headers["content-type"])) {
    ctx.responder.sendError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type: application/json required",
    );
    return;
  }
  const bodyRes = await readBoundedBody(ctx.req, MAX_EVENT_TRIGGER_BYTES);
  if (!bodyRes.ok) {
    ctx.responder.sendError(bodyRes.status, bodyRes.code, bodyRes.error);
    return;
  }
  const validated = validateTriggerPayload(bodyRes.body);
  if (!validated.ok) {
    ctx.responder.sendError(400, "BAD_REQUEST", validated.error);
    return;
  }
  ctx.onExternalEvent(validated.event);
  ctx.responder.sendJson(202, {
    schemaVersion: 1,
    ok: true,
    accepted: true,
    type: validated.event.type,
    ...(validated.event.repository ? { repository: validated.event.repository } : {}),
  });
}

/** Dispatch `POST /api/events/trigger` if the pathname matches, returning true when handled. */
export function maybeDispatchEventTriggerPost(
  pathname: string,
  ctx: {
    readonly req: http.IncomingMessage;
    readonly listeningPort: number;
    readonly rt: {
      readonly csrfToken: string;
      readonly onExternalEvent?: ((event: IncomingDaemonEvent) => void) | undefined;
    };
    readonly responder: ReturnType<typeof createRequestResponder>;
  },
  runAsync: (promise: Promise<void>) => void,
): boolean {
  if (pathname !== "/api/events/trigger") return false;
  runAsync(
    handleEventTriggerPost({
      req: ctx.req,
      port: ctx.listeningPort,
      csrfToken: ctx.rt.csrfToken,
      onExternalEvent: ctx.rt.onExternalEvent,
      responder: ctx.responder,
    }),
  );
  return true;
}
