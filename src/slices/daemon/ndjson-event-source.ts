import { type ChildProcess, spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

import { BRIDGE_WATCHDOG_MS, createReconnectBackoff } from "./event-reconnect.ts";
import {
  EVENT_TOKEN_ENV,
  type EventSourceHandlers,
  type EventSourcePort,
  MAX_EVENT_BYTES,
  parseStreamFrame,
} from "./event-source-port.ts";
import { parseTokenCommand, scrubToken } from "./token-provider.ts";

const MIN_LINE_BYTES = 1024;
const MAX_LOG_CHARS = 240;
const STOP_KILL_GRACE_MS = 1500;
const EXIT_DRAIN_GRACE_MS = 250;

/** Minimal spawn signature injectable for deterministic unit tests. */
export type EventProcessSpawnImpl = (
  command: string,
  args: readonly string[],
  options: { readonly shell: false; readonly stdio: ["ignore", "pipe", "pipe"] },
) => Pick<ChildProcess, "stdout" | "stderr" | "kill" | "on" | "once" | "removeAllListeners">;

/** Configuration for an NDJSON child-process EventSourcePort adapter. */
export interface NdjsonCommandEventSourceOptions {
  readonly command: string;
  readonly readiness?: "explicit" | "auto";
  readonly name?: string | undefined;
  readonly spawnImpl?: EventProcessSpawnImpl | undefined;
  readonly maxLineBytes?: number | undefined;
  readonly token?: string | null | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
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
  const bin = parts[0] ?? "";
  if (!bin) {
    throw new RangeError("--event-cmd must not be empty");
  }
  const args = Object.freeze(parts.slice(1));
  const name = options.name?.trim() || `ndjson-cmd:${bin}`;
  const maxLineBytes = Math.max(
    MIN_LINE_BYTES,
    Math.trunc(options.maxLineBytes ?? MAX_EVENT_BYTES),
  );
  const spawnProc: EventProcessSpawnImpl =
    options.spawnImpl ??
    ((command, spawnArgs, spawnOpts) =>
      spawn(command, [...spawnArgs], { shell: spawnOpts.shell, stdio: spawnOpts.stdio }));

  type Child = ReturnType<EventProcessSpawnImpl>;
  let child: Child | null = null;
  let handlers: EventSourceHandlers | undefined;
  let active = false;
  let restart: NodeJS.Timeout | undefined;
  let watchingBridge = false;
  let backoff = createReconnectBackoff();

  function setActive(next: boolean): void {
    if (active === next) return;
    active = next;
    handlers?.onActiveChange?.(next);
  }

  function cancelRestart(): void {
    clearTimeout(restart);
    restart = undefined;
  }

  function scheduleRestart(reason: string, managed = false): void {
    setActive(false);
    if (!handlers) return;
    cancelRestart();
    watchingBridge = managed;
    const delay = managed ? BRIDGE_WATCHDOG_MS : backoff.nextDelay();
    restart = setTimeout(() => {
      restart = undefined;
      if (child) terminateChild(child);
      connect();
    }, delay);
    restart.unref();
    handlers.onError?.(new Error(reason), true);
  }

  /** Output drained after exit delivers its events but says nothing about liveness. */
  function deliverDrainedLine(line: string): void {
    const frame = parseStreamFrame(line, name);
    if (frame?.kind === "event") handlers?.onEvent(frame.event);
  }

  function acceptLine(line: string): void {
    const frame = parseStreamFrame(line, name);
    if (!frame) return;
    if (frame.kind === "disconnected") {
      if (!restart || frame.reconnecting) {
        scheduleRestart("Event stream disconnected", frame.reconnecting);
      }
      return;
    }
    if (frame.kind === "event" && !active && (restart || options.readiness === "explicit")) return;
    cancelRestart();
    backoff.connected();
    setActive(true);
    if (frame.kind === "event") handlers?.onEvent(frame.event);
  }

  function connect(): void {
    if (!handlers) return;
    let proc: Child;
    try {
      proc = spawnProc(bin, args, { shell: false, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      scheduleRestart("Event source failed to start");
      return;
    }
    child = proc;
    let exited = false;
    const decoder = createLineDecoder(maxLineBytes, (line) => {
      if (child !== proc) return;
      if (exited) deliverDrainedLine(line);
      else acceptLine(line);
    });
    proc.stdout?.on("data", decoder.push);
    proc.stderr?.on("data", (chunk: Buffer | string) => {
      const msg = String(chunk).trim();
      if (child !== proc || !msg) return;
      const eventToken = (options.env ?? process.env)[EVENT_TOKEN_ENV]?.trim();
      const clean = scrubToken(scrubToken(msg, options.token), eventToken).slice(0, MAX_LOG_CHARS);
      options.log?.(`automation-console: event-source stderr=${JSON.stringify(clean)}`);
    });
    let exitDrainTimer: ReturnType<typeof setTimeout> | null = null;
    const clearExitDrain = () => {
      if (exitDrainTimer) clearTimeout(exitDrainTimer);
      exitDrainTimer = null;
    };
    const finish = (reason: string, terminate = false) => {
      if (child !== proc) return;
      clearExitDrain();
      decoder.flush();
      if (child !== proc) return;
      child = null;
      if (terminate) terminateChild(proc);
      if (!restart || watchingBridge) scheduleRestart(reason);
    };
    proc.on("error", () => finish("Event source process error", true));
    proc.once("exit", (code, signal) => {
      if (child !== proc) return;
      exited = true;
      setActive(false);
      const reason = `Event source exited (${signal ?? code})`;
      clearExitDrain();
      exitDrainTimer = setTimeout(() => finish(reason), EXIT_DRAIN_GRACE_MS);
      exitDrainTimer.unref();
    });
    proc.once("close", () => finish("Event source closed"));
    proc.stdout?.once("end", () => finish("Event source output ended", true));
    proc.stdout?.on("error", () => finish("Event source output error", true));
  }

  function terminateChild(proc: Child): void {
    child = null;
    proc.stdout?.removeAllListeners("data");
    proc.stderr?.removeAllListeners("data");
    const kill = (signal: NodeJS.Signals) => {
      try {
        proc.kill(signal);
      } catch {
        return;
      }
    };
    const timer = setTimeout(() => kill("SIGKILL"), STOP_KILL_GRACE_MS);
    timer.unref();
    proc.once("exit", () => clearTimeout(timer));
    kill("SIGTERM");
  }

  return Object.freeze({
    name,
    start(next: EventSourceHandlers) {
      if (handlers) return;
      handlers = next;
      backoff = createReconnectBackoff();
      connect();
    },
    stop() {
      cancelRestart();
      if (child) terminateChild(child);
      setActive(false);
      handlers = undefined;
    },
    isActive: () => active,
  });
}
