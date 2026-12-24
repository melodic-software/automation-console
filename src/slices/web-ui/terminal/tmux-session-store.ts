import os from "node:os";

import { scrubSecretText } from "../secret-scrub.ts";
import { createCapacityPolicy, resolveConsoleSwitches } from "../terminal-shared.ts";
import {
  capturePaneErrorTail,
  capturePaneText,
  defaultRunTmux,
  escapeTmuxCommandArg,
  probeHostCapacitySnapshot,
  queryLiveTmuxPanes,
  readRawLedgerSessions,
  sanitizeSessionCwd,
  startTmuxSessionWithOptions,
  writeAtomicLedgerJson,
} from "./tmux-runner.ts";
import {
  applySessionPatch,
  buildInitialSessionRecord,
  classifyCleanupAction,
  resolveSpawnAdapterAndEnv,
} from "./tmux-session-lifecycle.ts";
import { buildTerminalSessionPortAdapter } from "./tmux-session-port.ts";
import {
  CapacityGuardDeniedError,
  hydrateStoredSession,
  type ManagedTerminalSession,
  type PatchManagedSessionInput,
  reconcileSessionWithLivePane,
  type SpawnManagedSessionInput,
  sanitizeSessionStr,
  type TmuxSessionStore,
  type TmuxSessionStoreOptions,
} from "./tmux-session-types.ts";

export {
  CapacityGuardDeniedError,
  type PatchManagedSessionInput,
  type SpawnManagedSessionInput,
  type TmuxSessionStore,
  type TmuxSessionStoreOptions,
};

const SAFE_SESSION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/u;

/** Create a durable tmux-backed terminal session store implementing TerminalSessionPort. */
export function createTmuxSessionStore(options: TmuxSessionStoreOptions): TmuxSessionStore {
  const socketName = options.socketName || "ac-console";
  const localHostId = options.hostId || os.hostname();
  const runTmux = options.runTmux ?? defaultRunTmux;
  const switches = resolveConsoleSwitches(options.env ?? process.env);
  const capacityGuard =
    options.capacityGuard ?? createCapacityPolicy({ disabled: switches.capacityGuardDisabled });

  const readAllRaw = (): ManagedTerminalSession[] =>
    readRawLedgerSessions(options.ledgerPath).map((raw) => hydrateStoredSession(raw, localHostId));

  const writeAllRaw = (sessions: readonly ManagedTerminalSession[]): void => {
    const scrubbed = sessions.map((s) => ({
      ...s,
      title: scrubSecretText(s.title),
      notes: scrubSecretText(s.notes),
      initialPrompt: scrubSecretText(s.initialPrompt),
      lastSnapshot: scrubSecretText(s.lastSnapshot),
      lastErrorOutput: scrubSecretText(s.lastErrorOutput),
    }));
    writeAtomicLedgerJson(options.ledgerPath, {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      sessions: scrubbed,
    });
  };

  function listSessions(): readonly ManagedTerminalSession[] {
    const raw = readAllRaw();
    const liveMap = queryLiveTmuxPanes(runTmux, socketName);
    let mutated = false;
    const reconciled = raw.map((rec) => {
      const next = reconcileSessionWithLivePane(
        rec,
        liveMap.get(rec.tmuxName),
        runTmux,
        socketName,
      );
      if (
        next.cwd !== rec.cwd ||
        next.state !== rec.lastKnownState ||
        next.exitCode !== rec.exitCode ||
        next.lastErrorOutput !== rec.lastErrorOutput
      ) {
        mutated = true;
      }
      return next;
    });
    if (mutated) writeAllRaw(reconciled.map((s) => ({ ...s, lastKnownState: s.state })));
    return reconciled.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  function listSessionsWithCounts() {
    const sessions = listSessions();
    const activeCount = sessions.filter(
      (s) => !s.parked && !s.archived && s.state === "running",
    ).length;
    const parkedRunningCount = sessions.filter((s) => s.parked && s.state === "running").length;
    const resumableCount = sessions.filter((s) => !s.archived && s.state !== "running").length;
    return { hostId: localHostId, sessions, activeCount, parkedRunningCount, resumableCount };
  }

  function getSession(id: string): ManagedTerminalSession | null {
    return SAFE_SESSION_ID_RE.test(id) ? (listSessions().find((s) => s.id === id) ?? null) : null;
  }

  function captureSnapshot(id: string): string | null {
    const raw = readAllRaw();
    const idx = raw.findIndex((s) => s.id === id);
    const rec = idx === -1 ? null : (raw[idx] ?? null);
    if (!rec) return null;
    const bounded = capturePaneText(runTmux, socketName, rec.tmuxName);
    if (bounded === null) return rec.lastSnapshot;
    const errOut = capturePaneErrorTail(runTmux, socketName, rec.tmuxName) ?? rec.lastErrorOutput;
    const now = new Date().toISOString();
    raw[idx] = {
      ...rec,
      lastSnapshot: scrubSecretText(bounded),
      lastErrorOutput: scrubSecretText(errOut),
      snapshotAt: now,
      updatedAt: now,
    };
    writeAllRaw(raw);
    return bounded;
  }

  function enforceCapacityPreflight(input: SpawnManagedSessionInput, cwd: string): void {
    const runningCount = listSessions().filter((s) => s.state === "running").length;
    const snapshot = options.readCapacitySnapshot
      ? options.readCapacitySnapshot(runningCount, cwd)
      : probeHostCapacitySnapshot(cwd, runningCount);
    const evalRes = capacityGuard.evaluateSingle(snapshot, {
      itemId: input.itemId || "local-terminal",
      repository: input.repo || "local",
      repoVisibility: input.repoVisibility ?? "private",
      preferredLane: input.preferredLane ?? "local",
      ...(input.allowMeteredCloudBilling === undefined
        ? {}
        : { allowMeteredCloudBilling: input.allowMeteredCloudBilling }),
    });
    if (!evalRes.ok) throw new CapacityGuardDeniedError("capacity-error", [evalRes.error.message]);
    if (evalRes.value.decision !== "allow-local") {
      throw new CapacityGuardDeniedError(evalRes.value.decision, evalRes.value.reasons);
    }
  }

  function spawnSession(input: SpawnManagedSessionInput): ManagedTerminalSession {
    const { adapter, environment } = resolveSpawnAdapterAndEnv(options.harnessRegistry, input);
    const validatedOptions = adapter.validateOptions(input.options);
    const cwd = sanitizeSessionCwd(input.cwd, options.defaultCwd);
    const profileId = sanitizeSessionStr(input.profileId, 64);
    if (profileId && !adapter.supportsPluginProfiles) {
      throw new RangeError(`Harness "${adapter.id}" does not support plugin profiles`);
    }
    const profileArgs = profileId
      ? options.harnessRegistry.resolvePluginProfileArgs(profileId, cwd)
      : [];
    enforceCapacityPreflight(input, cwd);

    const record = buildInitialSessionRecord({
      input,
      adapter,
      environment,
      validatedOptions,
      cwd,
      profileId,
      hostId: localHostId,
    });
    const spawnArgv = adapter.buildSpawnArgv({ ...record, profileArgs });
    startTmuxSessionWithOptions({
      runTmux,
      socketName,
      tmuxName: record.tmuxName,
      cwd,
      argv: spawnArgv,
    });
    if (adapter.id === "shell" && record.initialPrompt) {
      runTmux(
        socketName,
        ["send-keys", "-t", record.tmuxName, "-l", escapeTmuxCommandArg(record.initialPrompt)],
        { allowFail: true },
      );
      runTmux(socketName, ["send-keys", "-t", record.tmuxName, "Enter"], { allowFail: true });
    }
    const raw = readAllRaw();
    raw.push(record);
    writeAllRaw(raw);
    return { ...(getSession(record.id) ?? record), spawnArgv };
  }

  function mutateSession(
    id: string,
    updater: (cur: ManagedTerminalSession) => ManagedTerminalSession,
  ): ManagedTerminalSession | null {
    if (!SAFE_SESSION_ID_RE.test(id)) return null;
    const raw = readAllRaw();
    const idx = raw.findIndex((s) => s.id === id);
    const cur = idx === -1 ? null : (raw[idx] ?? null);
    if (!cur) return null;
    raw[idx] = updater(cur);
    writeAllRaw(raw);
    return getSession(id);
  }

  const updateSession = (id: string, patch: PatchManagedSessionInput) =>
    mutateSession(id, (cur) => applySessionPatch(cur, patch));

  const parkSession = (id: string) => {
    captureSnapshot(id);
    return mutateSession(id, (cur) => ({
      ...cur,
      parked: true,
      updatedAt: new Date().toISOString(),
    }));
  };

  const unparkSession = (id: string) =>
    mutateSession(id, (cur) => ({
      ...cur,
      parked: false,
      archived: false,
      updatedAt: new Date().toISOString(),
    }));

  const stopSession = (id: string) => {
    captureSnapshot(id);
    return mutateSession(id, (cur) => {
      runTmux(socketName, ["kill-session", "-t", cur.tmuxName], { allowFail: true });
      return {
        ...cur,
        parked: true,
        stoppedByUser: true,
        lastKnownState: "stopped",
        updatedAt: new Date().toISOString(),
      };
    });
  };

  function resumeSession(id: string) {
    const rec = readAllRaw().find((s) => s.id === id);
    if (!rec) return null;
    const current = reconcileSessionWithLivePane(
      rec,
      queryLiveTmuxPanes(runTmux, socketName).get(rec.tmuxName),
      runTmux,
      socketName,
    );
    if (current.state === "running") {
      return { session: unparkSession(id), coldResumed: false, resumeArgv: null };
    }
    const adapter = options.harnessRegistry.getAdapter(rec.harnessId);
    if (!adapter?.available) {
      throw new Error(`Harness "${rec.harnessId}" is unavailable for cold resume`);
    }
    if (!adapter.supportsColdResume && !rec.harnessResumeId) {
      throw new RangeError(
        `Harness "${adapter.label}" cannot safely cold-resume without a captured harnessResumeId`,
      );
    }
    const cwd = sanitizeSessionCwd(rec.cwd, options.defaultCwd);
    const profileArgs =
      rec.profileId && adapter.supportsPluginProfiles
        ? options.harnessRegistry.resolvePluginProfileArgs(rec.profileId, cwd)
        : [];
    const resumeArgv = adapter.buildColdResumeArgv({ ...rec, profileArgs });
    enforceCapacityPreflight({ repo: rec.repo, itemId: rec.itemId }, cwd);
    if (current.state === "exited") {
      captureSnapshot(id);
      runTmux(socketName, ["kill-session", "-t", rec.tmuxName], { allowFail: true });
    }
    startTmuxSessionWithOptions({
      runTmux,
      socketName,
      tmuxName: rec.tmuxName,
      cwd,
      argv: resumeArgv,
    });
    const now = new Date().toISOString();
    const session = mutateSession(id, (cur) => ({
      ...cur,
      cwd,
      parked: false,
      archived: false,
      stoppedByUser: false,
      exitCode: null,
      updatedAt: now,
      lastResumedAt: now,
      resumeCount: cur.resumeCount + 1,
      lastKnownState: "running",
    }));
    return { session, coldResumed: true, resumeArgv };
  }

  function interruptSession(id: string) {
    const session = getSession(id);
    if (!session) return null;
    if (session.state !== "running") {
      return { ok: false, state: session.state, message: `Session is ${session.state}` };
    }
    runTmux(socketName, ["send-keys", "-t", session.tmuxName, "C-c"]);
    captureSnapshot(id);
    return { ok: true, id, state: "running" };
  }

  function deleteSession(id: string): boolean {
    const raw = readAllRaw();
    const idx = raw.findIndex((s) => s.id === id);
    const target = idx === -1 ? null : (raw[idx] ?? null);
    if (!target) return false;
    runTmux(socketName, ["kill-session", "-t", target.tmuxName], { allowFail: true });
    raw.splice(idx, 1);
    writeAllRaw(raw);
    return true;
  }

  function resolveCleanupCutoffMs(opts: {
    readonly olderThanDays?: number | undefined;
    readonly olderThanIso?: string | undefined;
  }): number {
    const parsed = opts.olderThanIso ? Date.parse(opts.olderThanIso) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
    return Date.now() - Math.max(0, Number(opts.olderThanDays) || 7) * 86_400_000;
  }

  function cleanupSessions(
    opts: {
      readonly mode?: string | undefined;
      readonly olderThanDays?: number | undefined;
      readonly olderThanIso?: string | undefined;
      readonly includeArchived?: boolean | undefined;
    } = {},
  ) {
    const mode = opts.mode || "purge-finished";
    const cutoffMs = resolveCleanupCutoffMs(opts);
    const includeArchived = opts.includeArchived ?? true;
    const next: ManagedTerminalSession[] = [];
    let affected = 0;
    for (const s of listSessions()) {
      const action = classifyCleanupAction(s, mode, cutoffMs, includeArchived);
      if (action === "keep") {
        next.push({ ...s, lastKnownState: s.state });
        continue;
      }
      if (s.state === "exited") {
        runTmux(socketName, ["kill-session", "-t", s.tmuxName], { allowFail: true });
      }
      if (action === "archive") {
        next.push({
          ...s,
          archived: true,
          parked: true,
          stoppedByUser: true,
          lastKnownState: "stopped",
        });
      }
      affected += 1;
    }
    if (affected > 0) writeAllRaw(next);
    return { mode, affected, ...listSessionsWithCounts() };
  }

  const core = {
    listSessions,
    getSession,
    spawnSession,
    updateSession,
    parkSession,
    unparkSession,
    stopSession,
    resumeSession,
    deleteSession,
    cleanupSessions,
  };
  return Object.freeze({
    hostId: localHostId,
    socketName,
    ...core,
    listSessionsWithCounts,
    captureSnapshot,
    interruptSession,
    getSocketHealth: () => ({
      hostId: localHostId,
      socketName,
      tmuxReachable: true,
      livePaneCount: queryLiveTmuxPanes(runTmux, socketName).size,
    }),
    ...buildTerminalSessionPortAdapter(core),
  });
}
