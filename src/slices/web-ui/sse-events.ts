/**
 * Bounded real-time SSE hub for `/api/events`.
 * Streams secret-scrubbed `lifecycle-event.v1.jsonl` records and programmatic transitions,
 * supports `Last-Event-ID` replay from a 200-event ring buffer, enforces a 32-subscriber cap,
 * emits periodic heartbeat comments, and cleans up on every disconnect path.
 */

import type http from "node:http";

import type { LifecycleEvent, SseEventEnvelope, SseEventPublisher } from "./console-types.ts";
import { scrubSecrets } from "./secret-scrub.ts";
import { createJsonlFileTailer } from "./sse-tail.ts";

export const MAX_SSE_SUBSCRIBERS = 32;
export const MAX_EVENT_RING_BUFFER = 200;
const MAX_SSE_SUBSCRIBER_PENDING_BYTES = 1_048_576;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_TAIL_POLL_INTERVAL_MS = 250;
const MAX_SEEN_EVENT_IDS = 1000;
const MAX_INITIAL_REPLAY = 50;

export interface SseHubOptions {
  readonly lifecycleEventsPath?: string | undefined;
  readonly maxSubscribers?: number | undefined;
  readonly maxRingBuffer?: number | undefined;
  readonly maxPendingBytes?: number | undefined;
  readonly heartbeatIntervalMs?: number | undefined;
  readonly tailPollIntervalMs?: number | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly cspHeader?: string | undefined;
}

export interface SseEventHub extends SseEventPublisher {
  readonly handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    signal?: AbortSignal,
  ) => void;
  readonly publishSnapshotUpdated: (
    observedAt: string,
    cycleCount?: number,
  ) => SseEventEnvelope | null;
  readonly pollNow: () => void;
  readonly getSubscriberCount: () => number;
  readonly getBufferedEvents: () => readonly SseEventEnvelope[];
  readonly close: () => void;
}

interface SubscriberEntry {
  readonly res: http.ServerResponse;
  readonly cleanup: () => void;
}

function getPendingWriteBytes(res: http.ServerResponse): number {
  const resLen =
    typeof res.writableLength === "number" && res.writableLength > 0 ? res.writableLength : 0;
  const sock = (res as { readonly socket?: { readonly writableLength?: unknown } }).socket;
  const sockLen =
    sock && typeof sock.writableLength === "number" && sock.writableLength > 0
      ? sock.writableLength
      : 0;
  return Math.max(resLen, sockLen);
}

function evictBackpressuredSubscriber(sub: SubscriberEntry): void {
  sub.cleanup();
  try {
    sub.res.destroy?.();
  } catch {
    void 0;
  }
}

function writeBoundedSseChunk(
  sub: SubscriberEntry,
  chunk: string,
  maxPendingBytes: number,
): boolean {
  try {
    if (sub.res.writableEnded || sub.res.destroyed) {
      sub.cleanup();
      return false;
    }
    const pendingBefore = getPendingWriteBytes(sub.res);
    if (pendingBefore + Buffer.byteLength(chunk, "utf8") > maxPendingBytes) {
      evictBackpressuredSubscriber(sub);
      return false;
    }
    sub.res.write(chunk);
    if (getPendingWriteBytes(sub.res) > maxPendingBytes) {
      evictBackpressuredSubscriber(sub);
      return false;
    }
    return true;
  } catch {
    sub.cleanup();
    return false;
  }
}

function sanitizeSseField(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[\r\n\0]/gu, "").trim();
  return cleaned || fallback;
}

function formatSseFrame(envelope: SseEventEnvelope, includeId = true): string {
  const safeEvent = sanitizeSseField(envelope.eventName, "message");
  const idLine = includeId && envelope.id ? `id: ${sanitizeSseField(envelope.id, "0")}\n` : "";
  return `${idLine}event: ${safeEvent}\ndata: ${JSON.stringify(envelope.data)}\n\n`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function broadcastChunk(
  subscribers: ReadonlySet<SubscriberEntry>,
  chunk: string,
  maxPendingBytes: number,
): void {
  for (const sub of [...subscribers]) {
    writeBoundedSseChunk(sub, chunk, maxPendingBytes);
  }
}

function parsePositiveNumericId(raw: string): number | null {
  if (!/^\d+$/u.test(raw)) return null;
  const numericId = Number(raw);
  return Number.isSafeInteger(numericId) && numericId >= 0 ? numericId : null;
}

function replayAfterNumericId(
  trimmed: string,
  ringBuffer: readonly SseEventEnvelope[],
): readonly SseEventEnvelope[] {
  const numericId = parsePositiveNumericId(trimmed);
  if (numericId === null) return [];
  const firstNumeric = ringBuffer.find((e) => parsePositiveNumericId(e.id) !== null);
  if (firstNumeric && numericId < Number(firstNumeric.id)) return [...ringBuffer];
  return ringBuffer.filter((e) => {
    const entryNum = parsePositiveNumericId(e.id);
    return entryNum !== null && entryNum > numericId;
  });
}

function writeSseError(
  res: http.ServerResponse,
  error: string,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  res.writeHead(503, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify({ error }));
}

function buildSseHeaders(cspHeader: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
    "x-content-type-options": "nosniff",
    "x-accel-buffering": "no",
    "x-frame-options": "DENY",
  };
  if (cspHeader) headers["content-security-policy"] = cspHeader;
  return headers;
}

function attachSubscriberLifecycle(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  subscribers: Set<SubscriberEntry>,
  signal?: AbortSignal,
): { readonly entry: SubscriberEntry; readonly isCleaned: () => boolean } {
  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    subscribers.delete(entry);
    req.off("close", cleanup);
    res.off("close", cleanup);
    res.off("error", cleanup);
    signal?.removeEventListener("abort", cleanup);
    if (res.writableEnded) return;
    try {
      res.end();
    } catch {
      void 0;
    }
  };
  const entry: SubscriberEntry = { res, cleanup };
  req.on("close", cleanup);
  res.on("close", cleanup);
  res.on("error", cleanup);
  if (signal?.aborted) {
    cleanup();
  } else {
    signal?.addEventListener("abort", cleanup, { once: true });
  }
  return { entry, isCleaned: () => cleaned };
}

function resolveInitialReplayCount(reqUrl: string | undefined): number {
  if (!reqUrl) return 0;
  const qIdx = reqUrl.indexOf("?");
  if (qIdx < 0) return 0;
  const raw = new URLSearchParams(reqUrl.slice(qIdx + 1)).get("replay");
  if (!raw || !/^\d{1,3}$/u.test(raw.trim())) return 0;
  const count = Number(raw.trim());
  return Number.isSafeInteger(count) && count > 0 ? Math.min(count, MAX_INITIAL_REPLAY) : 0;
}

/**
 * Create a bounded SSE event hub with `Last-Event-ID` ring buffer and optional JSONL file tailing.
 */
export function createSseEventHub(options: SseHubOptions = {}): SseEventHub {
  const maxSubscribers = Math.max(1, options.maxSubscribers ?? MAX_SSE_SUBSCRIBERS);
  const maxRingBuffer = Math.max(1, options.maxRingBuffer ?? MAX_EVENT_RING_BUFFER);
  const maxPendingBytes = Math.max(
    1024,
    options.maxPendingBytes ?? MAX_SSE_SUBSCRIBER_PENDING_BYTES,
  );
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const tailPollIntervalMs = options.tailPollIntervalMs ?? DEFAULT_TAIL_POLL_INTERVAL_MS;
  const nowIso = options.nowIso ?? (() => new Date().toISOString());

  const subscribers = new Set<SubscriberEntry>();
  const ringBuffer: SseEventEnvelope[] = [];
  const evictedIds = new Set<string>();
  const seenIds: string[] = [];
  const seenIdSet = new Set<string>();

  let nextSeq = 0;
  let closed = false;

  const trackSeenId = (id: string): boolean => {
    if (seenIdSet.has(id)) return false;
    seenIdSet.add(id);
    seenIds.push(id);
    if (seenIds.length > MAX_SEEN_EVENT_IDS) {
      const removed = seenIds.shift();
      if (removed !== undefined) seenIdSet.delete(removed);
    }
    return true;
  };

  const pushToRingBuffer = (envelope: SseEventEnvelope): void => {
    ringBuffer.push(envelope);
    if (ringBuffer.length > maxRingBuffer) {
      const dropped = ringBuffer.shift();
      if (dropped) {
        evictedIds.add(dropped.id);
        if (evictedIds.size > MAX_SEEN_EVENT_IDS) {
          const oldest = evictedIds.values().next().value;
          if (oldest !== undefined) evictedIds.delete(oldest);
        }
      }
    }
  };

  const assignPersistedId = (rawEventId: string | undefined): string | null => {
    nextSeq += 1;
    const id = sanitizeSseField(rawEventId ?? String(nextSeq), String(nextSeq));
    return rawEventId !== undefined && !trackSeenId(id) ? null : id;
  };

  const recordEnvelope = (
    rawEvent: Record<string, unknown> | LifecycleEvent,
    opts?: { readonly eventName?: string; readonly id?: string; readonly persist?: boolean },
    broadcast = true,
  ): SseEventEnvelope | null => {
    if (closed || !isPlainObject(rawEvent)) return null;
    const scrubbed = scrubSecrets({ ...rawEvent }) as Record<string, unknown>;
    const persist = opts?.persist ?? true;
    const id = persist ? assignPersistedId(opts?.id ?? nonEmptyString(scrubbed.eventId)) : "";
    if (id === null) return null;

    const rawEventName = opts?.eventName ?? nonEmptyString(scrubbed.eventType) ?? "message";
    const envelope: SseEventEnvelope = Object.freeze({
      id,
      eventName: sanitizeSseField(rawEventName, "message"),
      data: Object.freeze(scrubbed),
    });

    if (persist) pushToRingBuffer(envelope);
    if (broadcast) broadcastChunk(subscribers, formatSseFrame(envelope, persist), maxPendingBytes);
    return envelope;
  };

  const tailer = createJsonlFileTailer(options.lifecycleEventsPath, (record, broadcast) => {
    recordEnvelope(record, undefined, broadcast);
  });
  tailer.poll(false);

  const heartbeatTimer =
    heartbeatIntervalMs > 0
      ? setInterval(() => {
          if (closed || subscribers.size === 0) return;
          broadcastChunk(subscribers, `: heartbeat ${nowIso()}\n\n`, maxPendingBytes);
        }, heartbeatIntervalMs)
      : null;
  heartbeatTimer?.unref?.();

  const tailTimer =
    options.lifecycleEventsPath && tailPollIntervalMs > 0
      ? setInterval(() => {
          if (!closed) tailer.poll(true);
        }, tailPollIntervalMs)
      : null;
  tailTimer?.unref?.();

  const resolveReplayEvents = (lastEventId: string): readonly SseEventEnvelope[] => {
    const trimmed = lastEventId.trim();
    if (!trimmed) return [];
    const idx = ringBuffer.findIndex((entry) => entry.id === trimmed);
    if (idx >= 0) return ringBuffer.slice(idx + 1);
    if (evictedIds.has(trimmed)) return [...ringBuffer];
    return replayAfterNumericId(trimmed, ringBuffer);
  };

  const selectReplayItems = (req: http.IncomingMessage): readonly SseEventEnvelope[] => {
    const rawLastId = nonEmptyString(req.headers["last-event-id"]);
    if (rawLastId) return resolveReplayEvents(rawLastId);
    const count = resolveInitialReplayCount(req.url);
    return count > 0 ? ringBuffer.slice(-count) : [];
  };

  const handleRequest = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    signal?: AbortSignal,
  ): void => {
    if (closed) {
      writeSseError(res, "SSE hub is closed");
      return;
    }
    if (subscribers.size >= maxSubscribers) {
      writeSseError(res, "Too Many Subscribers", { "retry-after": "5" });
      return;
    }

    req.setTimeout?.(0);
    res.setTimeout?.(0);
    res.writeHead(200, buildSseHeaders(options.cspHeader));

    const { entry, isCleaned } = attachSubscriberLifecycle(req, res, subscribers, signal);
    if (isCleaned()) return;
    if (!writeBoundedSseChunk(entry, `: connected ${nowIso()}\n\n`, maxPendingBytes)) return;

    for (const item of selectReplayItems(req)) {
      if (!writeBoundedSseChunk(entry, formatSseFrame(item), maxPendingBytes)) return;
    }
    if (!isCleaned()) subscribers.add(entry);
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (tailTimer) clearInterval(tailTimer);
    for (const sub of [...subscribers]) sub.cleanup();
    subscribers.clear();
  };

  return Object.freeze({
    handleRequest,
    publishEvent: (
      event: Record<string, unknown> | LifecycleEvent,
      opts?: { readonly eventName?: string; readonly id?: string },
    ) => recordEnvelope(event, opts, true),
    publishSnapshotUpdated: (observedAt: string, cycleCount?: number) =>
      recordEnvelope(
        {
          schemaVersion: 1,
          eventType: "snapshot.updated",
          observedAt,
          ...(cycleCount === undefined ? {} : { cycleCount }),
        },
        { eventName: "snapshot.updated", persist: false },
        true,
      ),
    pollNow: () => {
      if (!closed) tailer.poll(true);
    },
    getSubscriberCount: () => subscribers.size,
    getBufferedEvents: () => Object.freeze([...ringBuffer]),
    close,
  });
}
