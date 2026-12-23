import assert from "node:assert/strict";
import test from "node:test";

type Listener = (ev: Record<string, unknown>) => void;

class FakeNode {
  tagName: string;
  id = "";
  className = "";
  textContent = "";
  value = "";
  hidden = false;
  isConnected = true;
  dataset: Record<string, string | undefined> = {};
  attrs = new Map<string, string>();
  children: FakeNode[] = [];
  matches = new Map<string, FakeNode[]>();
  listeners = new Map<string, Listener[]>();
  classList = { toggle: () => true, remove: () => void 0, contains: () => false };
  [key: string]: unknown;

  constructor(tagName = "div") {
    this.tagName = tagName.toUpperCase();
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  append(...nodes: FakeNode[]): void {
    this.children.push(...nodes);
  }
  appendChild(node: FakeNode): FakeNode {
    this.children.push(node);
    return node;
  }
  querySelector(sel: string): FakeNode | null {
    return this.matches.get(sel)?.[0] ?? null;
  }
  querySelectorAll(sel: string): FakeNode[] {
    return this.matches.get(sel) ?? [];
  }
  closest(sel: string): FakeNode | null {
    return this.matches.get(`closest:${sel}`)?.[0] ?? null;
  }
  addEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  emit(type: string, ev: Record<string, unknown> = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }
  focus(): void {}
  remove(): void {
    this.isConnected = false;
  }
}

class FakeDialog extends FakeNode {}

interface FakePage {
  readonly doc: FakeNode;
  readonly win: FakeNode;
  readonly ids: Map<string, FakeNode>;
  readonly storage: Map<string, string>;
}

async function withFakePage(run: (page: FakePage) => void | Promise<void>): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  const ids = new Map<string, FakeNode>();
  const storage = new Map<string, string>();
  const doc = new FakeNode("#document");
  const win = new FakeNode("#window");
  Object.assign(doc, {
    documentElement: new FakeNode("html"),
    body: new FakeNode("body"),
    activeElement: null,
    createElement: (tag: string) => new FakeNode(tag),
    getElementById: (id: string) => ids.get(id) ?? null,
  });
  Object.assign(win, {
    location: { search: "?accent=cyan&density=relaxed", origin: "http://127.0.0.1:1" },
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
    },
    setTimeout: () => 1,
    clearTimeout: () => void 0,
    matchMedia: () => ({ matches: true }),
  });
  const fakes: Record<string, unknown> = {
    document: doc,
    window: win,
    Element: FakeNode,
    HTMLElement: FakeNode,
    HTMLInputElement: FakeDialog,
    HTMLAnchorElement: FakeDialog,
    HTMLDialogElement: FakeDialog,
  };
  const saved = new Map(Object.keys(fakes).map((k) => [k, g[k]]));
  Object.assign(g, fakes);
  try {
    await run({ doc, win, ids, storage });
  } finally {
    Object.assign(g, Object.fromEntries(saved));
  }
}

const load = (name: string) => import(new URL(`./client/${name}`, import.meta.url).href);

test("showToast builds the message, link, action, and dismiss controls", async () => {
  const { showToast } = await load("main.js");
  await withFakePage(({ ids }) => {
    const stack = new FakeNode();
    ids.set("toast-stack", stack);
    let undone = 0;
    showToast("Saved", "danger", {
      url: "https://example.test/run",
      action: { label: "Undo", onClick: () => (undone += 1) },
    });
    const card = stack.children[0];
    assert.ok(card);
    assert.equal(card.className, "toast toast-danger");
    assert.equal(card.getAttribute("role"), "alert");
    assert.deepEqual(
      card.children.map((c) => [c.tagName, c.className, c.textContent]),
      [
        ["SPAN", "", "Saved"],
        ["A", "action-link", "Open"],
        ["BUTTON", "btn btn-ghost btn-sm toast-undo-btn", "Undo"],
        ["BUTTON", "btn btn-ghost btn-sm", "×"],
      ],
    );
    const [, link, undo, dismiss] = card.children;
    assert.deepEqual(
      [link?.href, link?.target, link?.rel],
      ["https://example.test/run", "_blank", "noopener noreferrer"],
    );
    assert.equal(dismiss?.type, "button");
    assert.equal(dismiss?.getAttribute("aria-label"), "Dismiss notification");
    undo?.emit("click");
    assert.equal(undone, 1);
    assert.equal(card.isConnected, false);
  });
});

test("formatRelativeTimes prints the local clock time, or UTC when the clock is frozen", async () => {
  const { formatRelativeTimes } = await load("main.js");
  await withFakePage(({ doc }) => {
    const iso = "2026-12-20T15:04:05Z";
    const el = new FakeNode("time");
    el.setAttribute("datetime", iso);
    const root = new FakeNode();
    root.matches.set("time[datetime]", [el]);
    formatRelativeTimes(root);
    const local = new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    assert.ok(el.textContent.endsWith(` ago · ${local}`));
    const html = doc.documentElement as FakeNode;
    html.dataset.frozenNow = "2026-12-20T15:05:05Z";
    formatRelativeTimes(root);
    assert.equal(el.textContent, "1m ago · 15:04 UTC");
  });
});

test("prefs normalize stored and URL values and persist only allowed updates in a stable key order", async () => {
  const { initPrefs, updatePref } = await load("prefs.js");
  await withFakePage(({ storage }) => {
    const key = "automation-console.prefs";
    storage.set(key, JSON.stringify({ size: "50", theme: "neon", accent: "amber" }));
    initPrefs();
    updatePref("hiddenWidgets", "x");
    updatePref(null, "x");
    assert.equal(JSON.parse(storage.get(key) ?? "{}").theme, "neon");
    updatePref("signals", "monochrome");
    updatePref("size", "999");
    assert.equal(
      storage.get(key),
      '{"theme":"auto","accent":"cyan","signals":"monochrome","density":"spacious","size":"50","hiddenWidgets":[],"widgetOrder":[],"savedPresets":[]}',
    );
  });
});

test("clicking an overlay's backdrop closes that overlay", async () => {
  const { initOverlays, isOverlayOpen, openOverlay } = await load("overlays.js");
  await withFakePage(({ doc }) => {
    initOverlays();
    const backdrop = new FakeNode();
    backdrop.id = "drawer-backdrop";
    openOverlay({ id: "run-inspector", el: new FakeNode(), backdrop, modal: true });
    doc.emit("click", { target: new FakeNode() });
    assert.equal(isOverlayOpen("run-inspector"), true);
    doc.emit("click", { target: backdrop });
    assert.equal(isOverlayOpen("run-inspector"), false);
    assert.equal(backdrop.hidden, true);
  });
});

test("closing the mobile nav overlay resets the nav, toggle, and backdrop state", async () => {
  const { closeOverlay, setMobileNavOpen } = await load("overlays.js");
  await withFakePage(({ doc, ids }) => {
    const [nav, toggle, backdrop] = [new FakeNode("nav"), new FakeNode("button"), new FakeNode()];
    ids.set("topics", nav);
    ids.set("mobile-nav-toggle", toggle);
    doc.matches.set(".rail-backdrop", [backdrop]);
    const navState = () => [
      nav.dataset.open,
      backdrop.dataset.open,
      toggle.getAttribute("aria-expanded"),
    ];
    setMobileNavOpen(true);
    assert.deepEqual(navState(), ["true", "true", "true"]);
    assert.equal(closeOverlay("mobile-nav"), true);
    assert.deepEqual(navState(), ["false", "false", "false"]);
    setMobileNavOpen(true);
    setMobileNavOpen(false);
    assert.deepEqual(navState(), ["false", "false", "false"]);
    assert.equal(closeOverlay("mobile-nav"), false);
  });
});

test("the g chord arms one hub shortcut and then disarms", async () => {
  const { initShortcuts } = await load("shortcuts.js");
  await withFakePage(({ doc, win }) => {
    const hrefs: unknown[] = [];
    win.dispatchEvent = (ev: CustomEvent) => hrefs.push(ev.detail.href);
    initShortcuts();
    const press = (key: string) =>
      doc.emit("keydown", { key, target: null, preventDefault: () => void 0 });
    press("p");
    press("g");
    press("p");
    press("p");
    assert.deepEqual(hrefs, ["/?view=pulls"]);
  });
});
