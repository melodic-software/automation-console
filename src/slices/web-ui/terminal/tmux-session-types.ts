import { scrubSecretText } from "../secret-scrub.ts";
import type {
  CapacityGuardPort,
  LocalCapacitySnapshot,
  PlacementRepoVisibility,
  SessionCategory,
  SessionEnvironment,
  SessionState,
  TerminalSessionPort,
  TerminalSessionSummary,
} from "../terminal-shared.ts";
import { isPlainObject } from "../terminal-shared.ts";
import type { HarnessRegistry } from "./harnesses.ts";
import { capturePaneErrorTail, capturePaneText, type TmuxExecImpl } from "./tmux-runner.ts";
import type { LiveTmuxPaneInfo } from "./tmux-session-panes.ts";

/** Options configuring the durable tmux-backed terminal session store. */
export interface TmuxSessionStoreOptions {
  readonly socketName?: string | undefined;
  readonly ledgerPath: string;
  readonly harnessRegistry: HarnessRegistry;
  readonly defaultCwd: string;
  readonly runTmux?: TmuxExecImpl | undefined;
  readonly capacityGuard?: CapacityGuardPort | undefined;
  readonly readCapacitySnapshot?: CapacitySnapshotReader | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly hostId?: string | undefined;
}

interface ResumedSession {
  readonly session: ManagedTerminalSession | null;
  readonly coldResumed: boolean;
  readonly resumeArgv: readonly string[] | null;
}

interface InterruptedSession {
  readonly ok: boolean;
  readonly id?: string;
  readonly state: string;
  readonly message?: string;
}

/** Durable tmux session store implementing TerminalSessionPort and HTTP lifecycle operations. */
export interface TmuxSessionStore extends TerminalSessionPort {
  readonly hostId: string;
  readonly socketName: string;
  readonly listSessions: () => readonly ManagedTerminalSession[];
  readonly listSessionsWithCounts: () => {
    readonly hostId: string;
    readonly sessions: readonly ManagedTerminalSession[];
    readonly activeCount: number;
    readonly parkedRunningCount: number;
    readonly resumableCount: number;
  };
  readonly getSession: (id: string) => ManagedTerminalSession | null;
  readonly spawnSession: (input: SpawnManagedSessionInput) => ManagedTerminalSession;
  readonly updateSession: (
    id: string,
    patch: PatchManagedSessionInput,
  ) => ManagedTerminalSession | null;
  readonly parkSession: (id: string) => ManagedTerminalSession | null;
  readonly unparkSession: (id: string) => ManagedTerminalSession | null;
  readonly stopSession: (id: string) => ManagedTerminalSession | null;
  readonly resumeSession: (id: string) => ResumedSession | null;
  readonly captureSnapshot: (id: string) => string | null;
  readonly interruptSession: (id: string) => InterruptedSession | null;
  readonly deleteSession: (id: string) => boolean;
  readonly cleanupSessions: (opts?: CleanupManagedSessionsInput) => {
    readonly mode: string;
    readonly affected: number;
    readonly hostId: string;
    readonly sessions: readonly ManagedTerminalSession[];
    readonly activeCount: number;
    readonly parkedRunningCount: number;
    readonly resumableCount: number;
  };
}

/** Persisted and reconciled terminal session record managed by the tmux store. */
export interface ManagedTerminalSession {
  readonly id: string;
  readonly tmuxName: string;
  readonly hostId: string;
  readonly environment: "wsl" | "windows";
  readonly options: Readonly<Record<string, string | boolean>>;
  readonly profileId: string;
  readonly harnessId: string;
  readonly harnessLabel: string;
  readonly harnessSessionId: string;
  readonly harnessResumeId: string | null;
  readonly title: string;
  readonly category: string;
  readonly portCategory?: SessionCategory | undefined;
  readonly playbookId: string;
  readonly notes: string;
  readonly repo: string;
  readonly branch?: string | undefined;
  readonly entityRef: string;
  readonly itemId: string;
  readonly itemTitle: string;
  readonly itemUrl: string;
  readonly cwd: string;
  readonly initialPrompt: string;
  readonly parked: boolean;
  readonly archived: boolean;
  readonly stoppedByUser: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastResumedAt?: string | undefined;
  readonly resumeCount: number;
  readonly lastKnownState: string;
  readonly state: "running" | "exited" | "stopped" | "resumable-cold";
  readonly exitCode: number | null;
  readonly lastSnapshot: string;
  readonly lastErrorOutput: string;
  readonly snapshotAt: string | null;
  readonly attachedClients: number;
  readonly livePane: boolean;
  readonly spawnArgv?: readonly string[] | undefined;
}

/** Selection of finished or old sessions for a cleanup pass. */
export interface CleanupManagedSessionsInput {
  readonly mode?: string | undefined;
  readonly olderThanDays?: number | undefined;
  readonly olderThanIso?: string | undefined;
  readonly includeArchived?: boolean | undefined;
}

/** Input payload for spawning a new managed terminal session via HTTP API. */
export interface SpawnManagedSessionInput {
  readonly harnessId?: string | undefined;
  readonly environment?: string | undefined;
  readonly options?: unknown;
  readonly profileId?: string | undefined;
  readonly hostId?: string | undefined;
  readonly title?: string | undefined;
  readonly category?: string | undefined;
  readonly portCategory?: SessionCategory | undefined;
  readonly playbookId?: string | undefined;
  readonly notes?: string | undefined;
  readonly repo?: string | undefined;
  readonly branch?: string | undefined;
  readonly repoVisibility?: PlacementRepoVisibility | undefined;
  readonly entityRef?: string | undefined;
  readonly itemId?: string | undefined;
  readonly itemTitle?: string | undefined;
  readonly itemUrl?: string | undefined;
  readonly cwd?: string | undefined;
  readonly initialPrompt?: string | undefined;
  readonly preferredLane?: "local" | "cloud-actions" | "auto" | undefined;
  readonly allowMeteredCloudBilling?: boolean | undefined;
}

/** Patch payload for updating editable metadata on a managed terminal session. */
export interface PatchManagedSessionInput {
  readonly title?: string | undefined;
  readonly category?: string | undefined;
  readonly itemId?: string | null | undefined;
  readonly itemTitle?: string | null | undefined;
  readonly itemUrl?: string | null | undefined;
  readonly notes?: string | undefined;
  readonly archived?: boolean | undefined;
}

/** Error raised when CapacityGuardPort blocks a local session spawn. */
export class CapacityGuardDeniedError extends Error {
  readonly status = 429;
  readonly decision: string;
  readonly reasons: readonly string[];
  constructor(decision: string, reasons: readonly string[]) {
    super(reasons.join("; ") || `Capacity guard blocked spawn (${decision})`);
    this.name = "CapacityGuardDeniedError";
    this.decision = decision;
    this.reasons = reasons;
  }
}

type CapacitySnapshotReader = (activeLocalAgents: number, cwd: string) => LocalCapacitySnapshot;

/** Sanitize a string input to a bounded trimmed string. */
export function sanitizeSessionStr(value: unknown, maxLen = 160): string {
  return typeof value === "string" ? value.trim().slice(0, maxLen) : "";
}

/** Sanitize an optional item link URL, permitting only http: and https: schemes. */
export function sanitizeSessionUrl(value: unknown, maxLen = 300): string {
  const raw = sanitizeSessionStr(value, maxLen);
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : "";
  } catch {
    return "";
  }
}

/** Scrub secrets from every free-text field of a session before it is stored or sent. */
export function scrubSessionText(session: ManagedTerminalSession): ManagedTerminalSession {
  return {
    ...session,
    title: scrubSecretText(session.title),
    notes: scrubSecretText(session.notes),
    initialPrompt: scrubSecretText(session.initialPrompt),
    lastSnapshot: scrubSecretText(session.lastSnapshot),
    lastErrorOutput: scrubSecretText(session.lastErrorOutput),
  };
}

const ALLOWED_UI_CATEGORIES = new Set(["item", "planning", "playbook", "general"]);

/** Resolve a valid UI session association category. */
export function resolveSessionUiCategory(
  rawCategory: unknown,
  itemId: string,
  playbookId: string,
): string {
  const clean = typeof rawCategory === "string" ? rawCategory.trim().toLowerCase() : "";
  if (ALLOWED_UI_CATEGORIES.has(clean)) return clean;
  if (itemId) return "item";
  if (playbookId) return "playbook";
  return "general";
}

/** Return whether a string is a supported session association category. */
export function isAllowedSessionCategory(category: string): boolean {
  return ALLOWED_UI_CATEGORIES.has(category);
}

function mapToPortCategory(harnessId: string, category: string): SessionCategory {
  if (harnessId === "shell") return "shell";
  if (category === "item") return "hil";
  if (category === "planning") return "review";
  return "agent";
}

function mapToPortState(session: ManagedTerminalSession): SessionState {
  if (session.archived) return "archived";
  if (session.state === "running") return session.parked ? "parked" : "running";
  if (session.state === "exited") return session.exitCode === 0 ? "stopped" : "failed";
  return "stopped";
}

function mapToPortEnvironment(env: "wsl" | "windows"): SessionEnvironment {
  return env === "windows" ? "windows-terminal" : "local-shell";
}

/** Project a ManagedTerminalSession into Wave 1B's TerminalSessionSummary contract. */
export function toTerminalPortSummary(session: ManagedTerminalSession): TerminalSessionSummary {
  return Object.freeze({
    sessionId: session.id,
    hostId: session.hostId,
    environment: mapToPortEnvironment(session.environment),
    category: session.portCategory ?? mapToPortCategory(session.harnessId, session.category),
    state: mapToPortState(session),
    itemId: session.itemId || null,
    itemTitle: session.itemTitle || null,
    parked: session.parked,
    archived: session.archived,
    options: Object.freeze({ cwd: session.cwd }),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    ...(session.repo ? { repository: session.repo } : {}),
    ...(session.branch ? { branch: session.branch } : {}),
    exitCode: session.exitCode,
  });
}

function hydrateOptionalMeta(raw: Record<string, unknown>) {
  const branch = typeof raw.branch === "string" ? sanitizeSessionStr(raw.branch, 120) : "";
  return {
    ...(typeof raw.portCategory === "string"
      ? { portCategory: raw.portCategory as SessionCategory }
      : {}),
    ...(branch ? { branch } : {}),
    ...(typeof raw.lastResumedAt === "string" ? { lastResumedAt: raw.lastResumedAt } : {}),
  };
}

function hydrateScrubbedOutputs(raw: Record<string, unknown>) {
  return {
    exitCode: typeof raw.exitCode === "number" ? raw.exitCode : null,
    lastSnapshot: typeof raw.lastSnapshot === "string" ? scrubSecretText(raw.lastSnapshot) : "",
    lastErrorOutput:
      typeof raw.lastErrorOutput === "string" ? scrubSecretText(raw.lastErrorOutput) : "",
    snapshotAt: typeof raw.snapshotAt === "string" ? raw.snapshotAt : null,
  };
}

/** Hydrate a raw ledger JSON object into a normalized ManagedTerminalSession. */
export function hydrateStoredSession(
  raw: Record<string, unknown>,
  localHostId: string,
): ManagedTerminalSession {
  const env = raw.environment === "windows" ? "windows" : "wsl";
  const opts = isPlainObject(raw.options) ? (raw.options as Record<string, string | boolean>) : {};
  return {
    id: sanitizeSessionStr(raw.id, 64),
    tmuxName: sanitizeSessionStr(raw.tmuxName, 64),
    hostId: sanitizeSessionStr(raw.hostId, 128) || localHostId,
    environment: env,
    options: opts,
    profileId: sanitizeSessionStr(raw.profileId, 64),
    harnessId: sanitizeSessionStr(raw.harnessId, 32) || "shell",
    harnessLabel: sanitizeSessionStr(raw.harnessLabel, 64) || "Shell",
    harnessSessionId: sanitizeSessionStr(raw.harnessSessionId, 64),
    harnessResumeId: typeof raw.harnessResumeId === "string" ? raw.harnessResumeId : null,
    title: scrubSecretText(sanitizeSessionStr(raw.title, 100)),
    category: sanitizeSessionStr(raw.category, 32) || "general",
    playbookId: sanitizeSessionStr(raw.playbookId, 80),
    notes: scrubSecretText(sanitizeSessionStr(raw.notes, 1000)),
    repo: sanitizeSessionStr(raw.repo, 120),
    entityRef: sanitizeSessionStr(raw.entityRef, 80),
    itemId: sanitizeSessionStr(raw.itemId, 160),
    itemTitle: sanitizeSessionStr(raw.itemTitle, 200),
    itemUrl: sanitizeSessionUrl(raw.itemUrl, 300),
    cwd: sanitizeSessionStr(raw.cwd, 512),
    initialPrompt: scrubSecretText(sanitizeSessionStr(raw.initialPrompt, 4000)),
    parked: Boolean(raw.parked),
    archived: Boolean(raw.archived),
    stoppedByUser: Boolean(raw.stoppedByUser),
    createdAt: sanitizeSessionStr(raw.createdAt, 64),
    updatedAt: sanitizeSessionStr(raw.updatedAt, 64),
    resumeCount: typeof raw.resumeCount === "number" ? raw.resumeCount : 0,
    lastKnownState: sanitizeSessionStr(raw.lastKnownState, 32) || "running",
    state: "resumable-cold",
    attachedClients: 0,
    livePane: false,
    ...hydrateOptionalMeta(raw),
    ...hydrateScrubbedOutputs(raw),
  };
}

function captureDeadPaneOutputs(
  base: ManagedTerminalSession,
  live: LiveTmuxPaneInfo,
  runTmux: TmuxExecImpl,
  socketName: string,
): { readonly lastSnapshot: string; readonly lastErrorOutput: string } {
  const snap = capturePaneText(runTmux, socketName, live.paneId);
  const lastSnapshot = snap ?? base.lastSnapshot;
  if (live.exitCode === 0) return { lastSnapshot, lastErrorOutput: "" };
  const errSnap = capturePaneErrorTail(runTmux, socketName, live.paneId);
  return { lastSnapshot, lastErrorOutput: errSnap ?? base.lastErrorOutput };
}

/** Reconcile a stored ledger session against live tmux pane state, capturing exit output on death. */
export function reconcileSessionWithLivePane(
  base: ManagedTerminalSession,
  live: LiveTmuxPaneInfo | undefined,
  runTmux: TmuxExecImpl,
  socketName: string,
): ManagedTerminalSession {
  if (!live) {
    return {
      ...base,
      state: base.stoppedByUser ? "stopped" : "resumable-cold",
      attachedClients: 0,
      livePane: false,
    };
  }
  const outputs =
    live.paneDead && base.lastKnownState !== "exited"
      ? captureDeadPaneOutputs(base, live, runTmux, socketName)
      : {
          lastSnapshot: base.lastSnapshot,
          lastErrorOutput: live.exitCode === 0 ? "" : base.lastErrorOutput,
        };
  return {
    ...base,
    cwd: live.currentPath || base.cwd,
    state: live.paneDead ? "exited" : "running",
    exitCode: live.paneDead ? live.exitCode : null,
    ...outputs,
    attachedClients: live.attachedClients,
    livePane: true,
  };
}
