import { isPlainObject } from "./guards.ts";
import { errPortResult, okPortResult, type PortResult } from "./ports/index.ts";

/** Canonical native Work status states modeled by the dossier lifecycle FSM. */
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

/** Command inputs accepted by the dossier lifecycle FSM. */
export type DossierCommand =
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

/** Canonical event label emitted when a dossier command succeeds. */
export type DossierEventLabel =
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

/** Result of applying a valid command transition to a dossier Work status. */
export interface DossierTransitionResult {
  readonly previousStatus: WorkStatus;
  readonly command: DossierCommand;
  readonly nextStatus: WorkStatus;
  readonly eventLabel: DossierEventLabel;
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

/** Candidate dossier branch evaluated for post-close orphan cleanup. */
export interface DossierBranchCandidate {
  readonly repository: string;
  readonly branch: string;
  readonly issueNumber?: number;
  readonly issueState: "open" | "closed" | "missing";
  readonly closedAt?: string | null;
  readonly lastCommitAt?: string | null;
}

/** Detected orphaned dossier branch exceeding the post-close retention threshold. */
export interface OrphanedDossierBranch {
  readonly repository: string;
  readonly branch: string;
  readonly issueNumber?: number;
  readonly ageAfterCloseMs: number;
  readonly reason: string;
}

/** Default retention threshold (24 hours) after which closed-issue dossier branches are flagged orphaned. */
export const ORPHANED_DOSSIER_THRESHOLD_MS = 24 * 60 * 60 * 1000;

/** Canonical mapping from dossier lifecycle commands to emitted event labels. */
export const DOSSIER_COMMAND_EVENT_LABELS: Readonly<Record<DossierCommand, DossierEventLabel>> =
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

const TRANSITION_TABLE: Readonly<Record<WorkStatus, Partial<Record<DossierCommand, WorkStatus>>>> =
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
  return STATUS_ALIASES[normalized] ?? null;
}

/** Execute a deterministic FSM transition for a dossier Work status and command. */
export function transitionDossierStatus(
  current: WorkStatus,
  command: DossierCommand,
): PortResult<DossierTransitionResult> {
  const nextStatus = TRANSITION_TABLE[current][command];
  if (!nextStatus) {
    return errPortResult({
      code: "INVALID_DOSSIER_TRANSITION",
      message: `Command "${command}" is not allowed from Work status "${current}"`,
    });
  }
  return okPortResult(
    Object.freeze({
      previousStatus: current,
      command,
      nextStatus,
      eventLabel: DOSSIER_COMMAND_EVENT_LABELS[command],
    }),
  );
}

const MAX_HANDOFF_PAYLOAD_CHARS = 4096;
const HANDOFF_HEADER_RE = /^([a-z0-9-]{1,48}-)?handoff:v1(?:\s|$)/iu;
const KV_TOKEN_RE = /(?<![\w-])([\w-]{1,64})=(?:"([^"]{0,512})"|'([^']{0,512})'|([^\s]{1,512}))/gu;
const DOSSIER_BRANCH_RE = /\b(dossier\/[A-Za-z0-9._/-]{1,128})\b/u;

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
  KV_TOKEN_RE.lastIndex = 0;
  for (let match = KV_TOKEN_RE.exec(payload); match !== null; match = KV_TOKEN_RE.exec(payload)) {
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
    try {
      const parsed = JSON.parse(rawPayload) as unknown;
      if (isPlainObject(parsed)) return normalizeFieldMap(parsed);
    } catch {
      return parseKeyValueTokens(rawPayload);
    }
  }
  return parseKeyValueTokens(rawPayload);
}

function optFieldStr(
  fields: Record<string, unknown>,
  ...keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const val = fields[key.toLowerCase()];
    if (typeof val === "string" && val.trim().length > 0) return val.trim();
  }
  return undefined;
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
  const branch = optFieldStr(fields, "branch", "dossierBranch", "dossier_branch");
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

/** Extract a `dossier/*` branch name from issue/PR text when present. */
export function extractDossierBranch(
  text: string | null | undefined,
  prefix = "dossier/",
): string | null {
  if (typeof text !== "string" || text.length === 0) return null;
  if (prefix === "dossier/") {
    return DOSSIER_BRANCH_RE.exec(text)?.[1] ?? null;
  }
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const dynamicRe = new RegExp(`\\b(${escaped}[A-Za-z0-9._/-]{1,128})\\b`, "u");
  return dynamicRe.exec(text)?.[1] ?? null;
}

function evaluateOrphanCandidate(
  candidate: DossierBranchCandidate,
  nowMs: number,
  thresholdMs: number,
): OrphanedDossierBranch | null {
  if (!candidate.branch.startsWith("dossier/") || candidate.issueState === "open") return null;
  const referenceIso =
    candidate.issueState === "closed" ? candidate.closedAt : candidate.lastCommitAt;
  if (!referenceIso) return null;
  const refMs = Date.parse(referenceIso);
  if (!Number.isFinite(refMs)) return null;
  const ageAfterCloseMs = nowMs - refMs;
  if (ageAfterCloseMs <= thresholdMs) return null;
  const hours = Math.round(ageAfterCloseMs / 3_600_000);
  const reason =
    candidate.issueState === "closed"
      ? `Dossier branch remained after linked issue closed (${hours}h)`
      : `Dossier branch has no matching issue (${hours}h stale)`;
  return Object.freeze({
    repository: candidate.repository,
    branch: candidate.branch,
    ...(candidate.issueNumber === undefined ? {} : { issueNumber: candidate.issueNumber }),
    ageAfterCloseMs,
    reason,
  });
}

/** Detect orphaned `dossier/*` branches lingering beyond the post-close threshold (default >24h). */
export function detectOrphanedDossierBranches(
  candidates: readonly DossierBranchCandidate[],
  observedAt: string,
  thresholdMs = ORPHANED_DOSSIER_THRESHOLD_MS,
): readonly OrphanedDossierBranch[] {
  const nowMs = Date.parse(observedAt);
  if (!Number.isFinite(nowMs)) return Object.freeze([]);
  const orphaned: OrphanedDossierBranch[] = [];
  for (const candidate of candidates) {
    const entry = evaluateOrphanCandidate(candidate, nowMs, thresholdMs);
    if (entry) orphaned.push(entry);
  }
  return Object.freeze(orphaned);
}
