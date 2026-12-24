import { isPlainObject, ownValue, tryParseJson } from "./guards.ts";
import { errPortResult, okPortResult, type PortResult } from "./ports/index.ts";
import { readTrimmedStr } from "./telemetry-usage.ts";

/** Canonical native Work status states modeled by the work lifecycle FSM. */
export type WorkStatus =
  | "backlog"
  | "triaging"
  | "agent-ready"
  | "in-progress"
  | "needs-human"
  | "in-review"
  | "blocked"
  | "done"
  | "cancelled";

/** Command inputs accepted by the work lifecycle FSM. */
export type WorkCommand =
  | "triage"
  | "ready"
  | "start"
  | "request-human"
  | "submit-review"
  | "block"
  | "resume"
  | "complete"
  | "cancel"
  | "reopen";

/** Canonical event label emitted when a work lifecycle command succeeds. */
export type WorkEventLabel =
  | "work:triaged"
  | "work:ready"
  | "work:started"
  | "work:needs-human"
  | "work:in-review"
  | "work:blocked"
  | "work:resumed"
  | "work:completed"
  | "work:cancelled"
  | "work:reopened";

/** Result of applying a valid command transition to a Work status. */
export interface WorkTransitionResult {
  readonly previousStatus: WorkStatus;
  readonly command: WorkCommand;
  readonly nextStatus: WorkStatus;
  readonly eventLabel: WorkEventLabel;
}

/** Parsed Async HIL handoff checkpoint embedded in an issue or comment body. */
export interface HandoffCheckpoint {
  readonly version: "v1";
  readonly kind: string;
  readonly checkpointId?: string;
  readonly phase?: string;
  readonly reason?: string;
  readonly requestedAction?: string;
  readonly branch?: string;
  readonly linkedPrNumber?: number;
  readonly updatedAt?: string;
}

/** Canonical mapping from work lifecycle commands to emitted event labels. */
export const WORK_COMMAND_EVENT_LABELS: Readonly<Record<WorkCommand, WorkEventLabel>> =
  Object.freeze({
    triage: "work:triaged",
    ready: "work:ready",
    start: "work:started",
    "request-human": "work:needs-human",
    "submit-review": "work:in-review",
    block: "work:blocked",
    resume: "work:resumed",
    complete: "work:completed",
    cancel: "work:cancelled",
    reopen: "work:reopened",
  });

const STATUS_ALIASES: Readonly<Record<string, WorkStatus>> = Object.freeze({
  backlog: "backlog",
  new: "backlog",
  triaging: "triaging",
  triage: "triaging",
  "needs-triage": "triaging",
  "agent-ready": "agent-ready",
  ready: "agent-ready",
  "in-progress": "in-progress",
  active: "in-progress",
  working: "in-progress",
  "needs-human": "needs-human",
  "needs-you": "needs-human",
  "awaiting-human": "needs-human",
  "human-review": "needs-human",
  "in-review": "in-review",
  review: "in-review",
  blocked: "blocked",
  done: "done",
  completed: "done",
  closed: "done",
  cancelled: "cancelled",
  canceled: "cancelled",
});

const TRANSITION_TABLE: Readonly<Record<WorkStatus, Partial<Record<WorkCommand, WorkStatus>>>> =
  Object.freeze({
    backlog: { triage: "triaging", ready: "agent-ready", cancel: "cancelled" },
    triaging: { ready: "agent-ready", "request-human": "needs-human", cancel: "cancelled" },
    "agent-ready": {
      start: "in-progress",
      "request-human": "needs-human",
      block: "blocked",
      cancel: "cancelled",
    },
    "in-progress": {
      "request-human": "needs-human",
      "submit-review": "in-review",
      block: "blocked",
      complete: "done",
      cancel: "cancelled",
    },
    "needs-human": {
      resume: "in-progress",
      ready: "agent-ready",
      block: "blocked",
      cancel: "cancelled",
    },
    "in-review": {
      "request-human": "needs-human",
      resume: "in-progress",
      block: "blocked",
      complete: "done",
      cancel: "cancelled",
    },
    blocked: {
      resume: "in-progress",
      ready: "agent-ready",
      "request-human": "needs-human",
      cancel: "cancelled",
    },
    done: { reopen: "triaging" },
    cancelled: { reopen: "backlog" },
  });

/** Normalize a raw Work status string into a canonical WorkStatus value. */
export function normalizeWorkStatus(raw: string | null | undefined): WorkStatus | null {
  if (typeof raw !== "string") return null;
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/gu, "-");
  return ownValue(STATUS_ALIASES, normalized) ?? null;
}

/** Execute a deterministic FSM transition for a Work status and command. */
export function transitionWorkStatus(
  current: WorkStatus,
  command: WorkCommand,
): PortResult<WorkTransitionResult> {
  const nextStatus = TRANSITION_TABLE[current][command];
  if (!nextStatus) {
    return errPortResult({
      code: "INVALID_WORK_TRANSITION",
      message: `Command "${command}" is not allowed from Work status "${current}"`,
    });
  }
  return okPortResult(
    Object.freeze({
      previousStatus: current,
      command,
      nextStatus,
      eventLabel: WORK_COMMAND_EVENT_LABELS[command],
    }),
  );
}

const MAX_HANDOFF_PAYLOAD_CHARS = 4096;
const HANDOFF_HEADER_RE = /^([a-z0-9-]{1,48}-)?handoff:v1(?:\s|$)/iu;
const KV_TOKEN_RE = /(?<![\w-])([\w-]{1,64})=(?:"([^"]{0,512})"|'([^']{0,512})'|([^\s]{1,512}))/gu;

function findHandoffComment(
  body: string,
): { readonly kind: string; readonly payload: string } | null {
  let cursor = 0;
  while (cursor < body.length) {
    const start = body.indexOf("<!--", cursor);
    if (start === -1) return null;
    const end = body.indexOf("-->", start + 4);
    if (end === -1) return null;
    cursor = end + 3;
    const rawInner = body.slice(start + 4, end).trim();
    if (rawInner.length === 0 || rawInner.length > MAX_HANDOFF_PAYLOAD_CHARS) continue;
    const header = HANDOFF_HEADER_RE.exec(rawInner);
    if (!header) continue;
    const prefix = (header[1] ?? "").replace(/-$/u, "").toLowerCase();
    const kind = prefix ? `${prefix}-handoff` : "handoff";
    const payload = rawInner.slice(header[0].length).trim();
    return { kind, payload };
  }
  return null;
}

function normalizeFieldMap(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const lower = k.trim().toLowerCase();
    if (lower) out[lower] = v;
  }
  return out;
}

function parseKeyValueTokens(payload: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of payload.matchAll(KV_TOKEN_RE)) {
    const key = match[1]?.trim().toLowerCase();
    const val = (match[2] ?? match[3] ?? match[4] ?? "").trim();
    if (key && val) out[key] = val;
  }
  return out;
}

function readPositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d{1,9}$/u.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

function extractCheckpointFields(rawPayload: string): Record<string, unknown> {
  if (rawPayload.startsWith("{")) {
    const parsed = tryParseJson(rawPayload);
    if (parsed.ok && isPlainObject(parsed.value)) return normalizeFieldMap(parsed.value);
  }
  return parseKeyValueTokens(rawPayload);
}

function optFieldStr(
  fields: Record<string, unknown>,
  ...keys: readonly string[]
): string | undefined {
  return readTrimmedStr(...keys.map((key) => fields[key.toLowerCase()]));
}

/** Parse an Async HIL handoff checkpoint envelope (`<!-- *-handoff:v1 ... -->`) from markdown text. */
export function parseHandoffCheckpoint(body: string | null | undefined): HandoffCheckpoint | null {
  if (typeof body !== "string" || body.length === 0) return null;
  const comment = findHandoffComment(body);
  if (!comment) return null;
  const fields = extractCheckpointFields(comment.payload);

  const checkpointId = optFieldStr(fields, "checkpointId", "checkpoint_id", "id");
  const phase = optFieldStr(fields, "phase", "stage");
  const reason = optFieldStr(fields, "reason", "summary");
  const requestedAction = optFieldStr(fields, "requestedAction", "requested_action", "action");
  const branch = optFieldStr(fields, "branch");
  const updatedAt = optFieldStr(fields, "updatedAt", "updated_at", "timestamp");
  const linkedPrNumber = readPositiveInt(fields.linkedprnumber ?? fields.linked_pr ?? fields.pr);

  return Object.freeze({
    version: "v1" as const,
    kind: comment.kind,
    ...(checkpointId ? { checkpointId } : {}),
    ...(phase ? { phase } : {}),
    ...(reason ? { reason } : {}),
    ...(requestedAction ? { requestedAction } : {}),
    ...(branch ? { branch } : {}),
    ...(linkedPrNumber === undefined ? {} : { linkedPrNumber }),
    ...(updatedAt ? { updatedAt } : {}),
  });
}
