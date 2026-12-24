import {
  type CleanupTerminalSessionsInput,
  type CleanupTerminalSessionsResult,
  errPortResult,
  type ListTerminalSessionsFilter,
  okPortResult,
  type PortResult,
  type SpawnTerminalSessionInput,
  type TerminalSessionPort,
  type TerminalSessionSummary,
  type UpdateTerminalSessionInput,
} from "../terminal-shared.ts";
import {
  type ManagedTerminalSession,
  type PatchManagedSessionInput,
  type SpawnManagedSessionInput,
  toTerminalPortSummary,
} from "./tmux-session-types.ts";

/** Core imperative store surface wrapped into Wave 1B's TerminalSessionPort. */
export interface TmuxSessionStoreCore {
  readonly listSessions: () => readonly ManagedTerminalSession[];
  readonly getSession: (id: string) => ManagedTerminalSession | null;
  readonly spawnSession: (input: SpawnManagedSessionInput) => ManagedTerminalSession;
  readonly updateSession: (
    id: string,
    patch: PatchManagedSessionInput,
  ) => ManagedTerminalSession | null;
  readonly parkSession: (id: string) => ManagedTerminalSession | null;
  readonly unparkSession: (id: string) => ManagedTerminalSession | null;
  readonly stopSession: (id: string) => ManagedTerminalSession | null;
  readonly resumeSession: (id: string) => {
    readonly session: ManagedTerminalSession | null;
  } | null;
  readonly deleteSession: (id: string) => boolean;
  readonly cleanupSessions: (opts?: {
    readonly mode?: string | undefined;
    readonly olderThanDays?: number | undefined;
    readonly olderThanIso?: string | undefined;
    readonly includeArchived?: boolean | undefined;
  }) => { readonly sessions: readonly ManagedTerminalSession[] };
}

function wrapPortAction(
  fn: () => ManagedTerminalSession | null,
  notFoundId: string,
): Promise<PortResult<TerminalSessionSummary>> {
  try {
    const s = fn();
    return Promise.resolve(
      s
        ? okPortResult(toTerminalPortSummary(s))
        : errPortResult({
            code: "SESSION_NOT_FOUND",
            message: `Session "${notFoundId}" not found`,
          }),
    );
  } catch (error) {
    return Promise.resolve(
      errPortResult({
        code: "TERMINAL_SESSION_ERROR",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

/** Adapt a TmuxSessionStoreCore to Wave 1B's pure TerminalSessionPort interface. */
export function buildTerminalSessionPortAdapter(core: TmuxSessionStoreCore): TerminalSessionPort {
  return Object.freeze({
    list: async (filter?: ListTerminalSessionsFilter) =>
      okPortResult(
        Object.freeze(
          core
            .listSessions()
            .map(toTerminalPortSummary)
            .filter((s) => !filter?.hostId || s.hostId === filter.hostId)
            .filter((s) => filter?.includeArchived || !s.archived)
            .filter((s) => !filter?.category || s.category === filter.category),
        ),
      ),
    spawn: async (input: SpawnTerminalSessionInput) =>
      wrapPortAction(
        () =>
          core.spawnSession({
            harnessId: input.category === "shell" ? "shell" : "claude",
            environment: input.environment === "windows-terminal" ? "windows" : "wsl",
            hostId: input.hostId,
            portCategory: input.category,
            cwd: input.options?.cwd,
            repo: input.repository,
            branch: input.branch,
            itemId: input.itemId ?? undefined,
            itemTitle: input.itemTitle ?? undefined,
          }),
        "new",
      ),
    park: (id: string) => wrapPortAction(() => core.parkSession(id), id),
    unpark: (id: string) => wrapPortAction(() => core.unparkSession(id), id),
    stop: (id: string) => wrapPortAction(() => core.stopSession(id), id),
    resume: (id: string) => wrapPortAction(() => core.resumeSession(id)?.session ?? null, id),
    update: (id: string, patch: UpdateTerminalSessionInput) =>
      wrapPortAction(
        () =>
          core.updateSession(id, {
            ...(patch.itemId === undefined ? {} : { itemId: patch.itemId }),
            ...(patch.itemTitle === undefined ? {} : { itemTitle: patch.itemTitle }),
            ...(patch.archived === undefined ? {} : { archived: patch.archived }),
          }),
        id,
      ),
    cleanup: async (
      input?: CleanupTerminalSessionsInput,
    ): Promise<PortResult<CleanupTerminalSessionsResult>> => {
      const before = core.listSessions().map((s) => s.id);
      const hasCutoff = typeof input?.olderThanIso === "string" && input.olderThanIso.trim() !== "";
      const res = core.cleanupSessions({
        mode: hasCutoff ? "purge-old" : "purge-finished",
        ...(hasCutoff ? { olderThanIso: input.olderThanIso } : {}),
        includeArchived: Boolean(input?.includeArchived),
      });
      const afterSet = new Set(res.sessions.map((s) => s.id));
      return okPortResult(
        Object.freeze({
          removedIds: before.filter((id) => !afterSet.has(id)),
          retainedCount: res.sessions.length,
        }),
      );
    },
    terminate: (id: string) =>
      wrapPortAction(() => {
        const existing = core.getSession(id);
        if (!existing) return null;
        core.deleteSession(id);
        return { ...existing, archived: true, parked: true, state: "stopped" };
      }, id),
  });
}
