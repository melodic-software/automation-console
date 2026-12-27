import { type ChildProcess, spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

import {
  createEventRefreshCoordinator,
  type EventSourceHandlers,
  type EventSourcePort,
  type IncomingDaemonEvent,
  parseIncomingEventLine,
} from "./event-source-port.ts";
import { parseTokenCommand, scrubToken } from "./token-provider.ts";

const MAX_LINE_BYTES = 64 * 1024;
const STOP_KILL_GRACE_MS = 1500;

/** Minimal spawn signature injectable for deterministic unit tests. */
export type EventProcessSpawnImpl = (
  command: string,
  args: readonly string[],
  options: { readonly shell: false; readonly stdio: ["ignore", "pipe", "pipe"] },
) => Pick<ChildProcess, "stdout" | "stderr" | "kill" | "on" | "once" | "removeAllListeners">;

/** Configuration for an NDJSON child-process EventSourcePort adapter. */
export interface NdjsonCommandEventSourceOptions {
  readonly command: string;
  readonly name?: string | undefined;
  readonly spawnImpl?: EventProcessSpawnImpl | undefined;
  readonly maxLineBytes?: number | undefined;
  readonly token?: string | null | undefined;
  readonly log?: ((line: string) => void) | undefined;
}

function createLineDecoder(
  maxLineBytes: number,
  onLine: (line: string) => void,
): { readonly push: (chunk: Buffer | string) => void; readonly flush: () => void } {
  const utf8 = new StringDecoder("utf8");
  let buffered = "";
  let droppingOversized = false;

  const appendRemainder = (tail: string): void => {
    if (droppingOversized) return;
    buffered += tail;
    if (Buffer.byteLength(buffered, "utf8") > maxLineBytes) {
      buffered = "";
      droppingOversized = true;
    }
  };

  const finishLine = (segment: string): void => {
    if (droppingOversized) {
      droppingOversized = false;
      buffered = "";
      return;
    }
    const line = buffered + segment;
    buffered = "";
    if (Buffer.byteLength(line, "utf8") <= maxLineBytes) onLine(line);
  };

  const pushText = (text: string): void => {
    let pos = 0;
    while (pos < text.length) {
      const nl = text.indexOf("\n", pos);
      if (nl === -1) {
        appendRemainder(text.slice(pos));
        return;
      }
      finishLine(text.slice(pos, nl));
      pos = nl + 1;
    }
  };

  const push = (chunk: Buffer | string): void => {
    const text = typeof chunk === "string" ? chunk : utf8.write(chunk);
    if (text !== "") pushText(text);
  };

  const flush = (): void => {
    const tail = utf8.end();
    if (tail !== "") pushText(tail);
    if (!droppingOversized && buffered !== "") {
      const line = buffered;
      buffered = "";
      onLine(line);
    }
  };

  return { push, flush };
}

/**
 * Create an EventSourcePort backed by an NDJSON-emitting child process
 * (for example `gh event listen --follow --resource <url> --event ...`).
 * Always spawns with `shell: false`, bounds line buffering, and cleans up with SIGTERM.
 */
export function createNdjsonCommandEventSource(
  options: NdjsonCommandEventSourceOptions,
): EventSourcePort {
  const parts = parseTokenCommand(options.command.trim());
  const bin = parts[0];
  if (!bin) {
    throw new RangeError("--event-cmd must not be empty");
  }
  const args = Object.freeze(parts.slice(1));
  const name = options.name?.trim() || `ndjson-cmd:${bin}`;
  const maxLineBytes = Math.max(1024, Math.trunc(options.maxLineBytes ?? MAX_LINE_BYTES));
  const spawnProc: EventProcessSpawnImpl =
    options.spawnImpl ??
    ((command, spawnArgs, spawnOpts) =>
      spawn(command, [...spawnArgs], { shell: spawnOpts.shell, stdio: spawnOpts.stdio }));

  let child: ReturnType<EventProcessSpawnImpl> | null = null;
  let active = false;
  let stopped = false;
  let killTimer: ReturnType<typeof setTimeout> | null = null;
  let activeHandlers: EventSourceHandlers | null = null;

  const setActive = (next: boolean): void => {
    if (active === next) return;
    active = next;
    activeHandlers?.onActiveChange?.(next);
  };

  const clearKillTimer = (): void => {
    if (killTimer !== null) {
      clearTimeout(killTimer);
      killTimer = null;
    }
  };

  const handleClose = (): void => {
    clearKillTimer();
    child = null;
    setActive(false);
  };

  const start = (handlers: EventSourceHandlers): void => {
    if (child !== null) return;
    stopped = false;
    activeHandlers = handlers;
    const decoder = createLineDecoder(maxLineBytes, (line) => {
      const event = parseIncomingEventLine(line, name);
      if (event) handlers.onEvent(event);
    });
    const proc = spawnProc(bin, args, { shell: false, stdio: ["ignore", "pipe", "pipe"] });
    child = proc;
    setActive(true);
    proc.stdout?.on("data", (chunk: Buffer | string) => {
      if (!stopped) decoder.push(chunk);
    });
    proc.stderr?.on("data", (chunk: Buffer | string) => {
      const msg = (typeof chunk === "string" ? chunk : chunk.toString("utf8")).trim();
      if (msg !== "") {
        const clean = scrubToken(msg, options.token).slice(0, 240);
        options.log?.(`automation-console: event-source stderr=${JSON.stringify(clean)}`);
      }
    });
    proc.on("error", (err: unknown) => {
      handleClose();
      if (!stopped) handlers.onError?.(err);
    });
    proc.on("close", () => {
      if (!stopped) decoder.flush();
      handleClose();
    });
  };

  const stop = (): void => {
    stopped = true;
    clearKillTimer();
    const proc = child;
    child = null;
    setActive(false);
    if (!proc) return;
    proc.stdout?.removeAllListeners();
    proc.stderr?.removeAllListeners();
    proc.removeAllListeners();
    proc.on("error", () => void 0);
    let exited = false;
    proc.once("exit", () => {
      exited = true;
      clearKillTimer();
    });
    try {
      proc.kill("SIGTERM");
    } catch {
      clearKillTimer();
      return;
    }
    if (exited) return;
    killTimer = setTimeout(() => {
      killTimer = null;
      try {
        proc.kill("SIGKILL");
      } catch {
        void 0;
      }
    }, STOP_KILL_GRACE_MS);
    killTimer.unref();
  };

  return Object.freeze({
    name,
    start,
    stop,
    isActive: () => active,
  });
}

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

  const start = async (): Promise<void> => {
    if (!source || started) return;
    started = true;
    await source.start({
      onEvent: (event) => coordinator.push(event),
      onActiveChange: (active) => {
        if (started) params.onActiveChange(active);
      },
      onError: (err) => {
        const raw = err instanceof Error ? err.message : String(err);
        const clean = scrubToken(raw, params.token).slice(0, 240);
        params.log?.(`automation-console: event-source error=${JSON.stringify(clean)}`);
      },
    });
    if (!started) {
      stop();
      return;
    }
    params.onActiveChange(source.isActive());
  };

  const stop = (): void => {
    started = false;
    coordinator.stop();
    params.onActiveChange(false);
    if (!source) return;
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
    isActive: (): boolean => Boolean(source?.isActive()),
    sourceName: source?.name ?? null,
  });
}
