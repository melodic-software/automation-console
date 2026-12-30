import assert from "node:assert/strict";
import { test } from "node:test";

import { createTerminalStageManager } from "./client/terminal-stage.js";

interface FakeEl {
  tagName: string;
  className: string;
  textContent: string;
  parentNode: FakeEl | null;
  children: FakeEl[];
  isConnected: boolean;
  attrs: Map<string, string>;
  appendChild(child: FakeEl): FakeEl;
  replaceChildren(...nodes: FakeEl[]): void;
  remove(): void;
  setAttribute(k: string, v: string): void;
}

function makeFakeEl(tag: string, connected = true): FakeEl {
  const el: FakeEl = {
    tagName: tag.toUpperCase(),
    className: "",
    textContent: "",
    parentNode: null,
    children: [],
    isConnected: connected,
    attrs: new Map(),
    appendChild(child) {
      if (child.parentNode) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = el;
      child.isConnected = el.isConnected;
      el.children.push(child);
      return child;
    },
    replaceChildren(...nodes) {
      for (const c of el.children) c.parentNode = null;
      el.children = [];
      for (const n of nodes) el.appendChild(n);
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
      el.isConnected = false;
    },
    setAttribute(k, v) {
      el.attrs.set(k, v);
    },
  };
  return el;
}

test("terminal stage manager persists live xterm and WebSocket across parkAll navigation and reload cycles", () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const body = makeFakeEl("body", true);
  Object.assign(globalThis, {
    document: { body, createElement: (tag: string) => makeFakeEl(tag, false) },
    window: {
      location: { protocol: "http:", host: "127.0.0.1:8775" },
      requestAnimationFrame: (fn: () => void) => fn(),
    },
  });
  let xtermCreates = 0;
  let wsCreates = 0;
  let wsCloses = 0;
  let xtermDisposes = 0;
  const sent: string[] = [];

  try {
    const mgr = createTerminalStageManager({
      parkingParent: body as unknown as HTMLElement,
      createXterm: () => {
        xtermCreates += 1;
        return {
          xterm: {
            cols: 120,
            rows: 36,
            options: { fontSize: 16 },
            write: () => void 0,
            onData: () => void 0,
            attachCustomKeyEventHandler: () => void 0,
            dispose: () => {
              xtermDisposes += 1;
            },
          },
          fit: { fit: () => void 0 },
        };
      },
      createWebSocket: () => {
        wsCreates += 1;
        return {
          readyState: 1,
          onmessage: null,
          onclose: null,
          send: (d: string) => sent.push(d),
          close: () => {
            wsCloses += 1;
          },
        };
      },
      createResizeObserver: () => ({ observe: () => void 0, disconnect: () => void 0 }),
    });

    const stage1 = makeFakeEl("div", true);
    const opts = {
      fontSize: 16,
      profile: null,
      csrf: "tok",
      onZoom: () => void 0,
      onFrame: () => void 0,
      onClose: () => void 0,
    };
    const first = mgr.attachOrReveal(stage1 as unknown as HTMLElement, "sess-1", opts);
    assert.equal(first.reused, false);
    assert.equal(xtermCreates, 1);
    assert.equal(wsCreates, 1);

    mgr.parkAll();
    assert.equal(wsCloses, 0);
    assert.equal(xtermDisposes, 0);
    assert.equal(mgr.isMounted("sess-1"), true);

    const stage2 = makeFakeEl("div", true);
    const second = mgr.attachOrReveal(stage2 as unknown as HTMLElement, "sess-1", opts);
    assert.equal(second.reused, true);
    assert.equal(xtermCreates, 1);
    assert.equal(wsCreates, 1);
    assert.equal(stage2.children.length, 1);
    assert.ok(sent.some((frame) => frame.includes('"type":"resize"')));

    mgr.pruneToRunning(new Set(["sess-1"]));
    assert.equal(wsCloses, 0);
    mgr.pruneToRunning(new Set());
    assert.equal(wsCloses, 1);
    assert.equal(xtermDisposes, 1);
    assert.equal(mgr.size(), 0);
  } finally {
    Object.assign(globalThis, { document: prevDoc, window: prevWin });
  }
});
