import { createHash } from "node:crypto";
import type http from "node:http";
import type { Duplex } from "node:stream";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_FRAGMENTS = 256;
const DEFAULT_COALESCE_WINDOW_MS = 4;
const DEFAULT_COALESCE_MAX_BYTES = 16 * 1024;

/** Active RFC 6455 WebSocket connection wrapper over a Node Duplex socket. */
export interface WebSocketConnection {
  readonly onMessage: (fn: (text: string) => void) => void;
  readonly onClose: (fn: (code: number) => void) => void;
  readonly sendText: (str: string) => boolean;
  readonly sendJson: (obj: unknown) => boolean;
  readonly close: (code?: number, reason?: string) => void;
}

/** Burst coalescer batching high-frequency PTY output chunks within time and byte budgets. */
export interface PtyOutputCoalescer {
  readonly push: (text: string) => void;
  readonly flush: () => void;
  readonly dispose: () => void;
}

/** Compute the RFC 6455 Sec-WebSocket-Accept header value for a client key. */
export function computeWebSocketAccept(key: string): string {
  return createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");
}

/** Encode a single unmasked server-to-client RFC 6455 WebSocket frame. */
export function encodeWebSocketFrame(opcode: number, payloadInput: Buffer | string): Buffer {
  const payload = Buffer.isBuffer(payloadInput) ? payloadInput : Buffer.from(payloadInput, "utf8");
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65_536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

type FrameParseOutcome =
  | { readonly kind: "need-more" }
  | { readonly kind: "error"; readonly code: number; readonly reason: string }
  | {
      readonly kind: "frame";
      readonly fin: boolean;
      readonly opcode: number;
      readonly payload: Buffer;
      readonly consumed: number;
    };

function readExtendedLength(
  buffer: Buffer,
  initialLen: number,
):
  | { readonly kind: "ok"; readonly payloadLen: number; readonly offset: number }
  | { readonly kind: "need-more" }
  | { readonly kind: "too-large" } {
  if (initialLen < 126) return { kind: "ok", payloadLen: initialLen, offset: 2 };
  if (initialLen === 126) {
    if (buffer.length < 4) return { kind: "need-more" };
    return { kind: "ok", payloadLen: buffer.readUInt16BE(2), offset: 4 };
  }
  if (buffer.length < 10) return { kind: "need-more" };
  const bigLen = buffer.readBigUInt64BE(2);
  if (bigLen > BigInt(MAX_FRAME_BYTES)) return { kind: "too-large" };
  return { kind: "ok", payloadLen: Number(bigLen), offset: 10 };
}

function parseClientFrame(buffer: Buffer): FrameParseOutcome {
  if (buffer.length < 2) return { kind: "need-more" };
  const b0 = buffer[0] ?? 0;
  const b1 = buffer[1] ?? 0;
  const masked = (b1 & 0x80) !== 0;
  if (!masked) return { kind: "error", code: 1002, reason: "Client frames must be masked" };

  const lengthInfo = readExtendedLength(buffer, b1 & 0x7f);
  if (lengthInfo.kind === "need-more") return { kind: "need-more" };
  if (lengthInfo.kind === "too-large" || lengthInfo.payloadLen > MAX_FRAME_BYTES) {
    return { kind: "error", code: 1009, reason: "Frame too large" };
  }

  const totalNeeded = lengthInfo.offset + 4 + lengthInfo.payloadLen;
  if (buffer.length < totalNeeded) return { kind: "need-more" };

  const maskKey = buffer.subarray(lengthInfo.offset, lengthInfo.offset + 4);
  const maskedPayload = buffer.subarray(lengthInfo.offset + 4, totalNeeded);
  const payload = Buffer.allocUnsafe(lengthInfo.payloadLen);
  for (let i = 0; i < lengthInfo.payloadLen; i += 1) {
    payload[i] = (maskedPayload[i] ?? 0) ^ (maskKey[i & 3] ?? 0);
  }
  return {
    kind: "frame",
    fin: (b0 & 0x80) !== 0,
    opcode: b0 & 0x0f,
    payload,
    consumed: totalNeeded,
  };
}

function writeHandshakeSuccess(socket: Duplex, accept: string, protocol?: string): void {
  const lines = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    ...(protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : []),
    "",
    "",
  ];
  socket.write(lines.join("\r\n"));
  if ("setNoDelay" in socket && typeof socket.setNoDelay === "function") {
    socket.setNoDelay(true);
  }
}

/** Accept an HTTP Upgrade request and return a framed RFC 6455 WebSocket connection. */
export function acceptWebSocketUpgrade(
  req: http.IncomingMessage,
  socket: Duplex,
  head: Buffer,
  options?: { readonly protocol?: string | undefined },
): WebSocketConnection | null {
  const key = req.headers["sec-websocket-key"];
  const version = req.headers["sec-websocket-version"];
  if (typeof key !== "string" || !key.trim() || version !== "13") {
    socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return null;
  }

  writeHandshakeSuccess(socket, computeWebSocketAccept(key.trim()), options?.protocol);

  const messageListeners: Array<(text: string) => void> = [];
  const closeListeners: Array<(code: number) => void> = [];
  let buffer: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
  let closed = false;
  let fragOpcode: number | null = null;
  let fragChunks: Buffer[] = [];
  let fragBytes = 0;

  function emitClose(code = 1000): void {
    if (closed) return;
    closed = true;
    for (const fn of closeListeners) {
      try {
        fn(code);
      } catch {
        void 0;
      }
    }
  }

  function sendRaw(opcode: number, data: Buffer): boolean {
    if (closed || socket.destroyed) return false;
    try {
      socket.write(encodeWebSocketFrame(opcode, data));
      return true;
    } catch {
      return false;
    }
  }

  function sendText(str: string): boolean {
    return sendRaw(0x1, Buffer.from(str, "utf8"));
  }

  function sendJson(obj: unknown): boolean {
    return sendText(JSON.stringify(obj));
  }

  function close(code = 1000, reason = ""): void {
    if (closed) return;
    const reasonBuf = Buffer.from(reason, "utf8").subarray(0, 123);
    const body = Buffer.allocUnsafe(2 + reasonBuf.length);
    body.writeUInt16BE(code, 0);
    reasonBuf.copy(body, 2);
    sendRaw(0x8, body);
    socket.end();
    emitClose(code);
  }

  function dispatchDataFrame(opcode: number, payload: Buffer): void {
    if (opcode !== 0x1) return;
    const text = payload.toString("utf8");
    for (const fn of messageListeners) fn(text);
  }

  function resetFragments(): void {
    fragOpcode = null;
    fragChunks = [];
    fragBytes = 0;
  }

  function handleContinuation(frame: Extract<FrameParseOutcome, { readonly kind: "frame" }>): void {
    if (fragOpcode === null) {
      close(1002, "Unexpected continuation frame");
      return;
    }
    fragBytes += frame.payload.length;
    if (fragBytes > MAX_FRAME_BYTES || fragChunks.length >= MAX_FRAGMENTS) {
      resetFragments();
      close(1009, "Fragmented message too large");
      return;
    }
    fragChunks.push(frame.payload);
    if (!frame.fin) return;
    const op = fragOpcode;
    const full = Buffer.concat(fragChunks);
    resetFragments();
    dispatchDataFrame(op, full);
  }

  function handleControlFrame(
    frame: Extract<FrameParseOutcome, { readonly kind: "frame" }>,
  ): boolean {
    if (frame.opcode === 0x8) {
      close(frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1000);
      return true;
    }
    if (frame.opcode === 0x9) {
      sendRaw(0x0a, frame.payload);
      return true;
    }
    return frame.opcode === 0x0a;
  }

  function handleParsedFrame(frame: Extract<FrameParseOutcome, { readonly kind: "frame" }>): void {
    if (handleControlFrame(frame)) return;
    if (frame.opcode === 0x0) {
      handleContinuation(frame);
      return;
    }
    if (fragOpcode !== null) {
      close(1002, "Interleaved data frame during fragmented message");
      return;
    }
    if (frame.fin) {
      dispatchDataFrame(frame.opcode, frame.payload);
    } else {
      fragOpcode = frame.opcode;
      fragChunks = [frame.payload];
      fragBytes = frame.payload.length;
    }
  }

  function drainFrames(): void {
    while (!closed) {
      const outcome = parseClientFrame(buffer);
      if (outcome.kind === "need-more") return;
      if (outcome.kind === "error") {
        close(outcome.code, outcome.reason);
        return;
      }
      buffer = buffer.subarray(outcome.consumed);
      handleParsedFrame(outcome);
    }
  }

  socket.on("data", (chunk: Buffer) => {
    buffer = buffer.length > 0 ? Buffer.concat([buffer, chunk]) : chunk;
    drainFrames();
  });
  socket.on("end", () => {
    emitClose(1006);
    socket.end();
  });
  socket.on("close", () => emitClose(1006));
  socket.on("error", () => emitClose(1006));

  if (buffer.length > 0) queueMicrotask(drainFrames);

  return Object.freeze({
    onMessage: (fn: (text: string) => void) => {
      messageListeners.push(fn);
    },
    onClose: (fn: (code: number) => void) => {
      closeListeners.push(fn);
    },
    sendText,
    sendJson,
    close,
  });
}

/** Create a 4ms / 16 KiB burst coalescer for high-throughput PTY output streams. */
export function createPtyOutputCoalescer(
  onFlush: (text: string) => void,
  options: { readonly windowMs?: number | undefined; readonly maxBytes?: number | undefined } = {},
): PtyOutputCoalescer {
  const windowMs = Math.max(1, options.windowMs ?? DEFAULT_COALESCE_WINDOW_MS);
  const maxBytes = Math.max(256, options.maxBytes ?? DEFAULT_COALESCE_MAX_BYTES);
  let buf = "";
  let bytes = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function clearTimer(): void {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  }

  function flush(): void {
    clearTimer();
    if (!buf) return;
    const out = buf;
    buf = "";
    bytes = 0;
    onFlush(out);
  }

  function push(text: string): void {
    if (!text) return;
    buf += text;
    bytes += Buffer.byteLength(text, "utf8");
    if (bytes >= maxBytes) {
      flush();
      return;
    }
    if (timer === null) {
      timer = setTimeout(flush, windowMs);
    }
  }

  function dispose(): void {
    clearTimer();
    buf = "";
    bytes = 0;
  }

  return Object.freeze({ push, flush, dispose });
}
