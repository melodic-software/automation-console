import { createReconnectBackoff, OPEN_TIMEOUT_MS } from "./event-reconnect.ts";
import {
  MAX_EVENT_BYTES,
  parseStreamFrame,
  STREAM_DISCONNECTED,
  STREAM_READY,
} from "./event-source-port.ts";

const NodeWebSocket = WebSocket as typeof WebSocket & {
  new (url: URL, init: { headers: Record<string, string> }): WebSocket;
};

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const FULL_REFRESH = "refresh";

function bridgeEndpoint(raw: string, token: string): URL {
  const url = URL.parse(raw);
  if (!url || !["ws:", "wss:"].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new RangeError(
      "event-bridge requires --url with a ws:// or wss:// endpoint without credentials or fragment",
    );
  }
  if (token && url.protocol !== "wss:" && !LOOPBACK.has(url.hostname)) {
    throw new RangeError("event-bridge requires wss:// for authenticated non-loopback connections");
  }
  if (/[^!-~]/u.test(token)) throw new RangeError("Invalid event bridge token");
  return url;
}

function forwardMessage(data: unknown, token: string, write: (line: string) => boolean): boolean {
  if (typeof data !== "string" || Buffer.byteLength(data) > MAX_EVENT_BYTES) return true;
  for (const line of data.split("\n")) {
    const frame = parseStreamFrame(line);
    if (frame?.kind !== "event") continue;
    const { type, repository, observedAt } = frame.event;
    if (!repository && type !== FULL_REFRESH) continue;
    const output = JSON.stringify({ type, repository, observedAt });
    if (token && output.includes(token)) continue;
    if (!write(`${output}\n`)) return false;
  }
  return true;
}

/** Only the local socket lifecycle may assert readiness. Never echo peer errors or close reasons. */
export function startWebSocketEventBridge(options: {
  readonly url: string;
  readonly token?: string | undefined;
  readonly write: (line: string) => boolean;
}): () => void {
  const token = options.token?.trim() ?? "";
  const url = bridgeEndpoint(options.url, token);
  const backoff = createReconnectBackoff();
  let current: WebSocket | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  function reconnect(): void {
    clearTimeout(timer);
    current = undefined;
    if (stopped) return;
    options.write(`${JSON.stringify({ type: STREAM_DISCONNECTED, reconnecting: true })}\n`);
    timer = setTimeout(connect, backoff.nextDelay());
  }

  function connect(): void {
    if (stopped) return;
    let socket: WebSocket;
    try {
      socket = token
        ? new NodeWebSocket(url, { headers: { Authorization: `Bearer ${token}` } })
        : new WebSocket(url);
    } catch {
      reconnect();
      return;
    }
    current = socket;
    const disconnect = () => {
      if (current !== socket) return;
      reconnect();
      socket.close();
    };
    timer = setTimeout(disconnect, OPEN_TIMEOUT_MS);
    socket.onopen = () => {
      if (current !== socket) return;
      clearTimeout(timer);
      backoff.connected();
      options.write(`${JSON.stringify({ type: STREAM_READY })}\n`);
    };
    socket.onmessage = ({ data }) => {
      if (current === socket && !forwardMessage(data, token, options.write)) disconnect();
    };
    socket.onerror = disconnect;
    socket.onclose = disconnect;
  }
  connect();
  return () => {
    stopped = true;
    clearTimeout(timer);
    current?.close();
    current = undefined;
  };
}
