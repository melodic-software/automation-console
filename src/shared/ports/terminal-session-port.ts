import type { PortResult } from "./observation-envelope.ts";

/** Lifecycle state of a managed terminal session. */
export type SessionState =
  "starting" | "running" | "idle" | "parked" | "stopped" | "archived" | "failed" | "terminated";

/** Host execution environment hosting a terminal session. */
export type SessionEnvironment =
  "local-shell" | "worktree" | "ttyd" | "windows-terminal" | "container" | "remote";

/** Functional category of a managed terminal session. */
export type SessionCategory = "agent" | "review" | "shell" | "watcher" | "hil" | "diagnostic";

/** Configuration options attached to a terminal session. */
export interface TerminalSessionOptions {
  readonly cwd?: string;
  readonly command?: readonly string[];
  readonly cols?: number;
  readonly rows?: number;
  readonly readOnly?: boolean;
  readonly labels?: Readonly<Record<string, string>>;
}

/** Immutable summary describing a single managed terminal session. */
export interface TerminalSessionSummary {
  readonly sessionId: string;
  readonly hostId: string;
  readonly environment: SessionEnvironment;
  readonly category: SessionCategory;
  readonly state: SessionState;
  readonly itemId: string | null;
  readonly itemTitle: string | null;
  readonly parked: boolean;
  readonly archived: boolean;
  readonly options: TerminalSessionOptions;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly repository?: string;
  readonly branch?: string;
  readonly exitCode?: number | null;
}

/** Filter applied when listing terminal sessions. */
export interface ListTerminalSessionsFilter {
  readonly hostId?: string;
  readonly includeArchived?: boolean;
  readonly category?: SessionCategory;
}

/** Input payload for spawning a new terminal session. */
export interface SpawnTerminalSessionInput {
  readonly hostId: string;
  readonly environment: SessionEnvironment;
  readonly category: SessionCategory;
  readonly itemId?: string | null;
  readonly itemTitle?: string | null;
  readonly repository?: string;
  readonly branch?: string;
  readonly options?: TerminalSessionOptions;
}

/** Patch payload for updating metadata or options on an existing session. */
export interface UpdateTerminalSessionInput {
  readonly itemId?: string | null;
  readonly itemTitle?: string | null;
  readonly archived?: boolean;
  readonly options?: TerminalSessionOptions;
}

/** Input options for cleaning up stale or archived terminal sessions. */
export interface CleanupTerminalSessionsInput {
  readonly includeArchived?: boolean;
  readonly olderThanIso?: string;
}

/** Summary of sessions removed during a cleanup operation. */
export interface CleanupTerminalSessionsResult {
  readonly removedIds: readonly string[];
  readonly retainedCount: number;
}

/** Pure zero-I/O capability port for terminal session lifecycle management. */
export interface TerminalSessionPort {
  readonly list: (
    filter?: ListTerminalSessionsFilter,
  ) => Promise<PortResult<readonly TerminalSessionSummary[]>>;
  readonly spawn: (input: SpawnTerminalSessionInput) => Promise<PortResult<TerminalSessionSummary>>;
  readonly park: (sessionId: string) => Promise<PortResult<TerminalSessionSummary>>;
  readonly unpark: (sessionId: string) => Promise<PortResult<TerminalSessionSummary>>;
  readonly stop: (sessionId: string) => Promise<PortResult<TerminalSessionSummary>>;
  readonly resume: (sessionId: string) => Promise<PortResult<TerminalSessionSummary>>;
  readonly update: (
    sessionId: string,
    patch: UpdateTerminalSessionInput,
  ) => Promise<PortResult<TerminalSessionSummary>>;
  readonly cleanup: (
    input?: CleanupTerminalSessionsInput,
  ) => Promise<PortResult<CleanupTerminalSessionsResult>>;
  readonly terminate: (sessionId: string) => Promise<PortResult<TerminalSessionSummary>>;
}

const ACTIVE_STATES: ReadonlySet<SessionState> = new Set(["starting", "running", "idle"]);

/** Return whether a terminal session is currently active and occupying a live slot. */
export function isTerminalSessionActive(summary: TerminalSessionSummary): boolean {
  return !summary.archived && !summary.parked && ACTIVE_STATES.has(summary.state);
}
