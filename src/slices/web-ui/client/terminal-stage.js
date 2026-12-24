import { mk, tryRun, ZOOM_KEYS } from "./terminal-workspace-helpers.js";
import { createMountedXterm } from "./terminal-xterm.js";

/**
 * @typedef {{
 *   cols: number;
 *   rows: number;
 *   options: { fontSize?: number };
 *   write(t: string): void;
 *   onData(fn: (d: string) => void): void;
 *   attachCustomKeyEventHandler(fn: (e: KeyboardEvent) => boolean): void;
 *   dispose(): void;
 * }} XtermLike
 * @typedef {{
 *   readonly readyState: number;
 *   onmessage: ((ev: any) => void) | null;
 *   onclose: ((ev?: any) => void) | null;
 *   send(data: string): void;
 *   close(): void;
 * }} SocketLike
 * @typedef {{
 *   readonly sessionId: string;
 *   readonly pane: HTMLDivElement;
 *   readonly xterm: XtermLike;
 *   readonly fit: { fit: () => void } | null;
 *   ws: SocketLike | null;
 *   readonly resizeObs: { observe(el: Element): void; disconnect(): void } | null;
 * }} MountedTerminal
 */

const WS_OPEN = 1;
const WS_CONNECTING = 0;

/**
 * @param {MountedTerminal} entry
 */
function syncTerminalSize(entry) {
  entry.fit?.fit();
  if (entry.ws && entry.ws.readyState === WS_OPEN) {
    entry.ws.send(
      JSON.stringify({ type: "resize", cols: entry.xterm.cols, rows: entry.xterm.rows }),
    );
  }
}

/**
 * @param {{
 *   readonly createXterm?: typeof createMountedXterm;
 *   readonly createWebSocket?: (url: string, protocols: readonly string[]) => SocketLike;
 *   readonly createResizeObserver?: (cb: () => void) => { observe(el: Element): void; disconnect(): void };
 *   readonly parkingParent?: HTMLElement | null;
 * }} [deps]
 */
export function createTerminalStageManager(deps = {}) {
  const makeXterm = deps.createXterm ?? createMountedXterm;
  const makeSocket =
    deps.createWebSocket ??
    ((url, protocols) =>
      /** @type {SocketLike} */ (
        /** @type {unknown} */ (new WebSocket(url, /** @type {string[]} */ ([...protocols])))
      ));
  const makeResizeObs =
    deps.createResizeObserver ??
    ((cb) => (typeof ResizeObserver === "function" ? new ResizeObserver(cb) : null));
  /** @type {Map<string, MountedTerminal>} */
  const mounted = new Map();
  /** @type {HTMLDivElement | null} */
  let parkingEl = null;

  const ensureParking = () => {
    if (parkingEl?.isConnected) return parkingEl;
    parkingEl = mk("div", "ac-term-parking");
    parkingEl.setAttribute("aria-hidden", "true");
    const parent = deps.parkingParent ?? document.body;
    parent?.appendChild(parkingEl);
    return parkingEl;
  };

  /** @param {string} sessionId */
  const disposeSession = (sessionId) => {
    const entry = mounted.get(sessionId);
    if (!entry) return;
    mounted.delete(sessionId);
    entry.resizeObs?.disconnect();
    const sock = entry.ws;
    entry.ws = null;
    if (sock) tryRun(() => sock.close());
    tryRun(() => entry.xterm.dispose());
    entry.pane.remove();
  };

  const parkAll = () => {
    if (mounted.size === 0) return;
    const park = ensureParking();
    for (const entry of mounted.values()) {
      if (entry.pane.parentNode !== park) park.appendChild(entry.pane);
    }
  };

  /** @param {ReadonlySet<string>} runningIds */
  const pruneToRunning = (runningIds) => {
    for (const id of [...mounted.keys()]) {
      if (!runningIds.has(id)) disposeSession(id);
    }
  };

  /** @param {number} fontSize */
  const setFontSize = (fontSize) => {
    for (const entry of mounted.values()) {
      entry.xterm.options.fontSize = fontSize;
      syncTerminalSize(entry);
    }
  };

  /**
   * @param {HTMLElement} stageHost
   * @param {string} sessionId
   * @param {{
   *   readonly fontSize: number;
   *   readonly profile: { readonly drawBoldTextInBrightColors?: boolean; readonly theme?: Record<string, string> } | null;
   *   readonly csrf: string;
   *   readonly onZoom: (delta: number, reset: boolean) => void;
   *   readonly onFrame: (sessionId: string, msg: Record<string, unknown>) => void;
   *   readonly onClose: (sessionId: string) => void;
   * }} opts
   */
  const mountFreshPane = (stageHost, sessionId, opts) => {
    const pane = mk("div", "ac-term-pane");
    stageHost.replaceChildren(pane);
    const created = makeXterm(pane, opts.fontSize, opts.profile);
    if (!created) return;
    const xterm = /** @type {XtermLike} */ (created.xterm);
    xterm.attachCustomKeyEventHandler((ev) => {
      const k =
        ev.ctrlKey && !ev.altKey && !ev.metaKey && ev.type === "keydown"
          ? ZOOM_KEYS.get(ev.key)
          : undefined;
      if (!k) return true;
      ev.preventDefault();
      opts.onZoom(k[0], k[1]);
      return false;
    });
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws/terminal/${encodeURIComponent(sessionId)}?cols=${xterm.cols}&rows=${xterm.rows}`;
    const protocols = opts.csrf ? ["ac-terminal.v1", `ac-token.${opts.csrf}`] : ["ac-terminal.v1"];
    const sock = makeSocket(url, protocols);
    /** @type {MountedTerminal} */
    const entry = { sessionId, pane, xterm, fit: created.fit, ws: sock, resizeObs: null };
    const obs = makeResizeObs(() => syncTerminalSize(entry));
    /** @type {{ resizeObs: typeof obs }} */ (entry).resizeObs = obs;
    obs?.observe(pane);
    sock.onmessage = (/** @type {{ readonly data: unknown }} */ ev) =>
      tryRun(() => {
        const msg = JSON.parse(String(ev.data));
        if (msg?.type === "output" && typeof msg.data === "string") {
          xterm.write(msg.data);
          return;
        }
        opts.onFrame(sessionId, msg);
      });
    sock.onclose = () => {
      if (entry.ws !== sock) return;
      entry.ws = null;
      disposeSession(sessionId);
      opts.onClose(sessionId);
    };
    xterm.onData((data) => {
      if (entry.ws && entry.ws.readyState === WS_OPEN) {
        entry.ws.send(JSON.stringify({ type: "input", data }));
      }
    });
    mounted.set(sessionId, entry);
  };

  /** @param {string} keepId */
  const parkOtherPanes = (keepId) => {
    const park = ensureParking();
    for (const [id, other] of mounted) {
      if (id !== keepId && other.pane.parentNode !== park) park.appendChild(other.pane);
    }
  };

  /**
   * @param {HTMLElement} stageHost
   * @param {MountedTerminal} entry
   */
  const revealMountedPane = (stageHost, entry) => {
    if (entry.pane.parentNode !== stageHost) stageHost.replaceChildren(entry.pane);
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(() => syncTerminalSize(entry));
    } else {
      syncTerminalSize(entry);
    }
  };

  /**
   * @param {HTMLElement} stageHost
   * @param {string} sessionId
   * @param {{
   *   readonly fontSize: number;
   *   readonly profile: { readonly drawBoldTextInBrightColors?: boolean; readonly theme?: Record<string, string> } | null;
   *   readonly csrf: string;
   *   readonly onZoom: (delta: number, reset: boolean) => void;
   *   readonly onFrame: (sessionId: string, msg: Record<string, unknown>) => void;
   *   readonly onClose: (sessionId: string) => void;
   * }} opts
   * @returns {{ readonly reused: boolean }}
   */
  const attachOrReveal = (stageHost, sessionId, opts) => {
    parkOtherPanes(sessionId);
    const existing = mounted.get(sessionId);
    const state = existing?.ws?.readyState;
    if (existing && (state === WS_OPEN || state === WS_CONNECTING)) {
      revealMountedPane(stageHost, existing);
      return { reused: true };
    }
    if (existing) disposeSession(sessionId);
    mountFreshPane(stageHost, sessionId, opts);
    return { reused: false };
  };

  return {
    attachOrReveal,
    parkAll,
    disposeSession,
    pruneToRunning,
    setFontSize,
    isMounted: (/** @type {string} */ sessionId) => mounted.has(sessionId),
    size: () => mounted.size,
  };
}
