import os from "node:os";

import { scrubSecretText } from "../secret-scrub.ts";
import { createCapacityPolicy, resolveConsoleSwitches } from "../terminal-shared.ts";
import {
  capturePaneText,
  defaultRunTmux,
  escapeTmuxCommandArg,
  probeHostCapacitySnapshot,
  readRawLedgerSessions,
  sanitizeSessionCwd,
  startTmuxSessionWithOptions,
  writeAtomicLedgerJson,
} from "./tmux-runner.ts";
import {
  applySessionPatch,
  buildInitialSessionRecord,
  classifyCleanupAction,
  resolveCleanupCutoffMs,
  resolveProfileArgsForEnvironment,
  resolveSpawnAdapterAndEnv,
} from "./tmux-session-lifecycle.ts";
import { queryLiveTmuxPanes } from "./tmux-session-panes.ts";
import { buildTerminalSessionPortAdapter } from "./tmux-session-port.ts";
import {
  CapacityGuardDeniedError,
  type CleanupManagedSessionsInput,
  hydrateStoredSession,
  type ManagedTerminalSession,
  type PatchManagedSessionInput,
  reconcileSessionWithLivePane,
  type SpawnManagedSessionInput,
  sanitizeSessionStr,
  scrubSessionText,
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

/** Grammar of session ids accepted by the store and the terminal WebSocket route. */
export const SAFE_SESSION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/u;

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
    writeAtomicLedgerJson(options.ledgerPath, {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      sessions: sessions.map(scrubSessionText),
    });
  };

  function findStored(id: string) {
    const raw = readAllRaw();
    const idx = raw.findIndex((s) => s.id === id);
    const rec = raw[idx];
    return rec ? { raw, idx, rec } : null;
  }

  const killTmuxSession = (tmuxName: string) =>
    runTmux(socketName, ["kill-session", "-t", tmuxName], { allowFail: true });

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
    const found = findStored(id);
    if (!found) return null;
    const { raw, idx, rec } = found;
    const pane = queryLiveTmuxPanes(runTmux, socketName).get(rec.tmuxName);
    const target = pane?.paneDead ? pane.paneId : rec.tmuxName;
    const bounded = capturePaneText(runTmux, socketName, target);
    if (bounded === null) return rec.lastSnapshot;
    const now = new Date().toISOString();
    raw[idx] = {
      ...rec,
      lastSnapshot: scrubSecretText(bounded),
      snapshotAt: now,
      updatedAt: now,
    };
    writeAllRaw(raw);
    return bounded;
  }

  function enforceCapacityPreflight(
    input: SpawnManagedSessionInput,
    cwd: string,
    harnessId: string,
  ): void {
    const runningAgents = listSessions().filter(
      (s) => s.state === "running" && s.harnessId !== "shell",
    ).length;
    const snapshot = options.readCapacitySnapshot
      ? options.readCapacitySnapshot(runningAgents, cwd)
      : probeHostCapacitySnapshot(cwd, runningAgents);
    const evalRes = capacityGuard.evaluateSingle(snapshot, {
      itemId: input.itemId || "local-terminal",
      repository: input.repo || "local",
      repoVisibility: input.repoVisibility ?? "private",
      preferredLane: input.preferredLane ?? "local",
      sessionCategory: harnessId === "shell" ? "interactive-shell" : "autonomous-agent",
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
    const profileArgs = resolveProfileArgsForEnvironment({
      registry: options.harnessRegistry,
      adapter,
      environment,
      profileId,
      cwd,
    });
    enforceCapacityPreflight(input, cwd, adapter.id);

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
    const found = findStored(id);
    if (!found) return null;
    const { raw, idx, rec } = found;
    raw[idx] = updater(rec);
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
      killTmuxSession(cur.tmuxName);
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
    const profileArgs = resolveProfileArgsForEnvironment({
      registry: options.harnessRegistry,
      adapter,
      environment: rec.environment,
      profileId: rec.profileId,
      cwd,
    });
    const resumeArgv = adapter.buildColdResumeArgv({ ...rec, profileArgs });
    enforceCapacityPreflight({ repo: rec.repo, itemId: rec.itemId }, cwd, rec.harnessId);
    if (current.state === "exited") {
      captureSnapshot(id);
      killTmuxSession(rec.tmuxName);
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
      lastErrorOutput: "",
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
    const found = findStored(id);
    if (!found) return false;
    const { raw, idx, rec } = found;
    killTmuxSession(rec.tmuxName);
    raw.splice(idx, 1);
    writeAllRaw(raw);
    return true;
  }

  function cleanupSessions(opts: CleanupManagedSessionsInput = {}) {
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
        killTmuxSession(s.tmuxName);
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
    ...buildTerminalSessionPortAdapter(core),
  });
}
