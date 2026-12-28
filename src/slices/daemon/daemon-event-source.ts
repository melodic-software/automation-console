import { DISABLED_EVENT_SOURCE, type EventSourceStatus } from "../../shared/collection-status.ts";
import {
  createEventRefreshCoordinator,
  type EventSourcePort,
  type IncomingDaemonEvent,
} from "./event-source-port.ts";
import { createNdjsonCommandEventSource } from "./ndjson-event-source.ts";
import { scrubToken } from "./token-provider.ts";

const MAX_ERROR_CHARS = 240;
const MIN_RECONNECT_REFRESH_SPACING_MS = 30_000;

/**
 * Resolve an EventSourcePort (injected port or `--event-cmd` NDJSON adapter) and attach it
 * to a debounced refresh coordinator with active-state polling demotion and clean teardown.
 */
export function attachDaemonEventSource(params: {
  readonly eventSource?: EventSourcePort | undefined;
  readonly eventCmd?: string | undefined;
  readonly eventDebounceMs?: number | undefined;
  readonly token?: string | null | undefined;
  readonly log?: ((line: string) => void) | undefined;
  readonly nowMs?: () => number;
  readonly onStatusChange: () => void;
  readonly onActiveChange: (active: boolean) => void;
  readonly tierScheduler: {
    readonly enqueueRepoRefresh: (repository: string) => void;
    readonly requestFullRefresh: () => void;
  };
  readonly getTargets?:
    | (() => readonly { readonly owner: string; readonly repo: string }[])
    | undefined;
  readonly events: { readonly emit: (event: string, ...args: unknown[]) => boolean };
}) {
  const source: EventSourcePort | null =
    params.eventSource ??
    (params.eventCmd?.trim()
      ? createNdjsonCommandEventSource({
          command: params.eventCmd,
          token: params.token,
          log: params.log,
        })
      : null);
  const shouldIncludeRepo = params.getTargets
    ? (repo: string): boolean => {
        const targets = params.getTargets?.() ?? [];
        if (targets.length === 0) return true;
        const key = repo.toLowerCase();
        return targets.some((t) => `${t.owner}/${t.repo}`.toLowerCase() === key);
      }
    : undefined;
  const onTargetedRefresh = (repos: readonly string[], reason: string): void => {
    if (repos.length === 0) return;
    for (const repo of repos) params.tierScheduler.enqueueRepoRefresh(repo);
    params.events.emit("wake", reason);
  };
  const onFullRefresh = (reason: string): void => {
    params.tierScheduler.requestFullRefresh();
    params.events.emit("wake", reason);
  };
  const coordinator = createEventRefreshCoordinator({
    debounceMs: params.eventDebounceMs,
    shouldIncludeRepo,
    onTargetedRefresh,
    onFullRefresh,
    onEventAccepted: (ev) => params.events.emit("external-event", ev),
  });
  let started = false;

  let status = DISABLED_EVENT_SOURCE;
  const nowMs = params.nowMs ?? Date.now;
  let lastReconnectRefreshMs = -MIN_RECONNECT_REFRESH_SPACING_MS;

  let trailingRefresh: NodeJS.Timeout | undefined;

  function clearTrailingRefresh(): void {
    clearTimeout(trailingRefresh);
    trailingRefresh = undefined;
  }

  function pushCatchUp(): void {
    clearTrailingRefresh();
    lastReconnectRefreshMs = nowMs();
    coordinator.push({ type: "event-source:reconnected", source: "reconnect" });
  }

  function requestCatchUp(): void {
    const remainingMs = lastReconnectRefreshMs + MIN_RECONNECT_REFRESH_SPACING_MS - nowMs();
    if (remainingMs <= 0) {
      pushCatchUp();
      return;
    }
    if (trailingRefresh) return;
    trailingRefresh = setTimeout(pushCatchUp, remainingMs);
    trailingRefresh.unref();
  }

  function update(change: Partial<EventSourceStatus>): void {
    status = Object.freeze({ ...status, ...change });
    params.onStatusChange();
  }

  function onActiveChange(active: boolean): void {
    if (!started) return;
    const wasReconnecting = status.state === "reconnecting";
    params.onActiveChange(active);
    update({ state: active ? "connected" : "reconnecting" });
    if (active && wasReconnecting) requestCatchUp();
  }

  function onError(err: unknown, retrying = false): void {
    if (!started) return;
    const raw = err instanceof Error ? err.message : String(err);
    const lastError = scrubToken(raw, params.token).slice(0, MAX_ERROR_CHARS);
    params.onActiveChange(false);
    update({
      state: retrying ? "reconnecting" : "error",
      reconnectCount: status.reconnectCount + Number(retrying),
      lastError,
    });
    params.log?.(`automation-console: event-source error=${JSON.stringify(lastError)}`);
  }

  const start = async (): Promise<void> => {
    if (!source || started) return;
    started = true;
    update({ state: "connecting" });
    try {
      await source.start({
        onEvent: (event) => {
          if (!started) return;
          update({ lastEventAt: new Date(nowMs()).toISOString() });
          coordinator.push(event);
        },
        onActiveChange,
        onError,
      });
    } catch (err) {
      onError(err);
      return;
    }
    if (!started) stop();
    else if (source.isActive() && status.state === "connecting") onActiveChange(true);
  };

  const stop = (): void => {
    started = false;
    clearTrailingRefresh();
    coordinator.stop();
    params.onActiveChange(false);
    if (!source) return;
    update({ state: "disabled" });
    try {
      const res = source.stop();
      if (res && typeof (res as Promise<void>).catch === "function") {
        void (res as Promise<void>).catch(() => void 0);
      }
    } catch {
      void 0;
    }
  };

  return Object.freeze({
    start,
    stop,
    pushEvent: (event: IncomingDaemonEvent): void => coordinator.push(event),
    triggerRepoRefresh: (repo: string, reason = "hil-mutation") =>
      onTargetedRefresh([repo], reason),
    status: () => status,
  });
}
