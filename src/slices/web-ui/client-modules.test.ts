import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_HIL_LABEL_POLICIES } from "./hil-allowlists.ts";

type Listener = (ev: Record<string, unknown>) => void;

class FakeNode {
  tagName: string;
  id = "";
  className = "";
  textContent = "";
  value = "";
  hidden = false;
  isConnected = true;
  style: Record<string, string> = {};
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
  insertBefore(node: FakeNode, ref: FakeNode | null): void {
    this.children.splice(ref ? this.children.indexOf(ref) : this.children.length, 0, node);
  }
  replaceChildren(...nodes: FakeNode[]): void {
    this.children = nodes;
  }
  get childNodes(): FakeNode[] {
    return this.children;
  }
  get allText(): string {
    return [this.textContent, ...this.children.map((c) => c.allText)].join(" ");
  }
  get descendants(): FakeNode[] {
    return this.children.flatMap((c) => [c, ...c.descendants]);
  }
  contains(node: FakeNode | null): boolean {
    return node === this || this.descendants.some((c) => c === node);
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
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

class FakeParser {
  parseFromString(): { querySelector: () => null; body: FakeNode; title: string } {
    return { querySelector: () => null, body: new FakeNode("body"), title: "" };
  }
}

interface FakePage {
  readonly doc: FakeNode;
  readonly win: FakeNode;
  readonly ids: Map<string, FakeNode>;
  readonly storage: Map<string, string>;
  readonly timers: Map<number, () => void>;
}

async function withFakePage(run: (page: FakePage) => void | Promise<void>): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  const ids = new Map<string, FakeNode>();
  const storage = new Map<string, string>();
  const timers = new Map<number, () => void>();
  let lastTimerId = 0;
  const doc = new FakeNode("#document");
  const win = new FakeNode("#window");
  Object.assign(doc, {
    documentElement: new FakeNode("html"),
    body: new FakeNode("body"),
    activeElement: null,
    createElement: (tag: string) => new FakeNode(tag),
    createDocumentFragment: () => new FakeNode("#fragment"),
    createTextNode: (text: string) => Object.assign(new FakeNode("#text"), { textContent: text }),
    getElementById: (id: string) => ids.get(id) ?? null,
  });
  Object.assign(win, {
    location: { search: "?accent=cyan&density=relaxed", origin: "http://127.0.0.1:1" },
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
    },
    setTimeout: (fn: () => void) => {
      lastTimerId += 1;
      timers.set(lastTimerId, fn);
      return lastTimerId;
    },
    clearTimeout: (id: number) => timers.delete(id),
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
    HTMLSelectElement: FakeDialog,
    HTMLButtonElement: FakeDialog,
    DOMParser: FakeParser,
    CSS: { escape: (raw: string) => raw },
    fetch: globalThis.fetch,
  };
  const saved = new Map(Object.keys(fakes).map((k) => [k, g[k]]));
  Object.assign(g, fakes);
  try {
    await run({ doc, win, ids, storage, timers });
  } finally {
    Object.assign(g, Object.fromEntries(saved));
  }
}

const load = (name: string) => import(new URL(`./client/${name}`, import.meta.url).href);

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

const jsonResponse = (payload: unknown) => ({
  ok: true,
  status: 200,
  headers: { get: () => "application/json" },
  json: () => Promise.resolve(payload),
});

const rejectOnAbort = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

function clickTarget(selector: string, attrs: Record<string, string> = {}): FakeNode {
  const node = new FakeNode("button");
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.matches.set(`closest:${selector}`, [node]);
  return node;
}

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
      '{"theme":"auto","accent":"cyan","signals":"monochrome","density":"spacious","size":"50","savedPresets":[]}',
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
    assert.deepEqual(hrefs, ["/?view=system&tab=pulls"]);
  });
});

test("a replaced navigation leaves the progress bar to the navigation that replaced it", async () => {
  const { initNavigation, navigateTo } = await load("navigation.js");
  await withFakePage(async ({ doc, win, ids, timers }) => {
    win.dispatchEvent = () => true;
    const bar = new FakeNode();
    bar.hidden = true;
    ids.set("nav-progress", bar);
    ids.set("main", new FakeNode("main"));
    const fireTimers = () => {
      for (const [id, fn] of [...timers]) {
        timers.delete(id);
        fn();
      }
    };
    const link = Object.assign(new FakeDialog("a"), { href: "http://127.0.0.1:1/?view=pulls" });
    link.matches.set("closest:a.rail-link, a.tab-btn", [link]);
    initNavigation();
    globalThis.fetch = (async () => jsonResponse({ html: "<p>x</p>" })) as never;
    doc.emit("pointerenter", { target: link });
    fireTimers();
    await settle();

    globalThis.fetch = ((_url: string, init: { signal: AbortSignal }) =>
      rejectOnAbort(init.signal)) as never;
    const first = navigateTo("/?view=live", { pushState: false });
    globalThis.fetch = (async (_url: string, init: { signal: AbortSignal }) => ({
      ...jsonResponse(null),
      json: () => rejectOnAbort(init.signal),
    })) as never;
    const second = navigateTo("/?view=trace", { pushState: false });
    await first;
    fireTimers();
    assert.equal(bar.hidden, false);

    await navigateTo(link.href, { pushState: false });
    await second;
    assert.equal(bar.hidden, true);
  });
});

test("a run card is redrawn when only its harness problem count changes", async () => {
  const { initLiveSse } = await load("live-sse.js");
  await withFakePage(async ({ doc, ids }) => {
    const list = new FakeNode();
    ids.set("runs-list", list);
    const run: Record<string, unknown> = { runId: "run-1", status: "completed" };
    globalThis.fetch = (async () => jsonResponse({ runs: [{ ...run }] })) as never;
    initLiveSse();
    await settle();
    assert.doesNotMatch(list.allText, /harness problem/u);
    const refresh = () =>
      doc.emit("click", { target: clickTarget("#refresh-runs-btn, #live-refresh-runs") });
    run.harnessProblemsCount = 2;
    refresh();
    await settle();
    assert.match(list.allText, /2 harness problems/u);
    run.harnessProblems = ["a", "b", "c"];
    refresh();
    await settle();
    assert.match(list.allText, /3 harness problems/u);
  });
});

function mountInspector(ids: Map<string, FakeNode>): (id: string) => FakeNode {
  for (const id of ["body", "title", "copy-btn", "tab-transcript", "tab-result"]) {
    ids.set(`inspector-${id}`, new FakeNode());
  }
  ids.set("run-inspector-drawer", new FakeNode());
  return (id) => ids.get(`inspector-${id}`) ?? assert.fail(`no inspector-${id}`);
}

const inspectRun = (doc: FakeNode, runId: string) =>
  doc.emit("click", { target: clickTarget("[data-inspect-run]", { "data-inspect-run": runId }) });

test("opening another run drops the previous transcript for filters and copy while it loads", async () => {
  const { initInspector } = await load("inspector.js");
  await withFakePage(async ({ doc, ids }) => {
    const el = mountInspector(ids);
    const toasts: string[] = [];
    initInspector({ showToast: (msg: string) => toasts.push(msg) });
    globalThis.fetch = (async () =>
      jsonResponse({ transcript: [{ kind: "message", text: "from run A" }] })) as never;
    inspectRun(doc, "run-a");
    await settle();
    assert.match(el("body").allText, /from run A/u);

    globalThis.fetch = (async () => ({
      ...jsonResponse({ error: "run B failed" }),
      ok: false,
      status: 500,
    })) as never;
    inspectRun(doc, "run-b");
    await settle();
    doc.emit("click", { target: clickTarget("[data-tx-kind]", { "data-tx-kind": "message" }) });
    el("copy-btn").emit("click");
    await settle();
    assert.match(el("body").allText, /run B failed/u);
    assert.deepEqual(toasts, []);
  });
});

test("switching inspector tabs quickly keeps the newer request's loading skeleton", async () => {
  const { initInspector } = await load("inspector.js");
  await withFakePage(async ({ doc, ids, timers }) => {
    const el = mountInspector(ids);
    initInspector();
    globalThis.fetch = ((_url: string, init: { signal: AbortSignal }) =>
      rejectOnAbort(init.signal)) as never;
    inspectRun(doc, "run-c");
    el("tab-result").emit("click");
    await settle();
    for (const fire of timers.values()) fire();
    assert.equal(el("body").children[0]?.className, "skeleton-stack");
    assert.deepEqual(
      ["tab-transcript", "tab-result"].map((id) => [
        el(id).getAttribute("aria-selected"),
        el(id).getAttribute("tabindex"),
      ]),
      [
        ["false", "-1"],
        ["true", "0"],
      ],
    );
    assert.equal(el("body").getAttribute("aria-labelledby"), "inspector-tab-result");
  });
});

test("text typed in the search box just before another run opens does not filter that run", async () => {
  const { initInspector } = await load("inspector.js");
  await withFakePage(async ({ doc, ids, timers }) => {
    const el = mountInspector(ids);
    const search = Object.assign(new FakeDialog("input"), { value: "" });
    ids.set("inspector-search", search);
    initInspector();
    globalThis.fetch = (async (url: string) =>
      jsonResponse({ transcript: [{ kind: "message", text: `lines of ${url}` }] })) as never;
    inspectRun(doc, "run-d");
    await settle();
    search.value = "no such text";
    search.emit("input", { target: search });
    inspectRun(doc, "run-e");
    await settle();
    for (const fire of [...timers.values()]) fire();
    assert.equal(search.value, "");
    assert.match(el("body").allText, /lines of \/api\/runs\/run-e/u);
  });
});

test("syncRailBadges updates, adds, and removes rail badge counts and health dot on fragment swaps", async () => {
  const { syncRailBadges } = await load("shortcuts.js");
  await withFakePage(({ doc }) => {
    const nyLink = new FakeNode("a");
    const sysLink = new FakeNode("a");
    const existingIncBadge = Object.assign(new FakeNode("span"), {
      className: "nav-count danger",
      textContent: "5",
    });
    sysLink.matches.set(".nav-count", [existingIncBadge]);
    doc.matches.set('#topics a[data-hub="needs-you"]', [nyLink]);
    doc.matches.set('#topics a[data-hub="system"]', [sysLink]);

    const badgeData = new FakeNode("div");
    badgeData.dataset = { navNeedsYou: "3", navIncidents: "0", navHealthRed: "true" };
    syncRailBadges(badgeData);

    assert.equal(nyLink.children.length, 1);
    assert.equal(nyLink.children[0]?.textContent, "3");
    assert.equal(existingIncBadge.isConnected, false, "zero count removes existing badge");
    assert.equal(sysLink.children.length, 1);
    assert.equal(sysLink.children[0]?.className, "nav-dot danger");
    assert.equal(sysLink.dataset.systemAlert, "true");

    const dot = sysLink.children[0];
    assert.ok(dot);
    sysLink.matches.set(".nav-dot", [dot]);
    badgeData.dataset = { navNeedsYou: "3", navIncidents: "0", navHealthRed: "false" };
    syncRailBadges(badgeData);
    assert.equal(dot.isConnected, false, "healthy main removes red dot");
    assert.equal(sysLink.dataset.systemAlert, "false");
  });
});

test("syncSystemStatusFreshness degrades cached HTML when completedAt exceeds 15m and rail summary targets data-rail-summary", async () => {
  const { syncSystemStatusFreshness } = await load("prefs.js");
  const { navigateTo } = await load("navigation.js");
  await withFakePage(async ({ doc, win, ids }) => {
    (doc.documentElement as FakeNode).dataset.frozenNow = "2026-12-24T08:30:00Z";
    const trigger = new FakeNode("button");
    trigger.setAttribute("data-completed-at", "2026-12-24T08:00:00Z");
    trigger.setAttribute("data-base-tone", "ok");
    const dot = Object.assign(new FakeNode("span"), { className: "nav-dot ok" });
    trigger.matches.set(".nav-dot", [dot]);
    ids.set("system-status-trigger", trigger);
    const freshEl = new FakeNode("span");
    let warnToggled = false;
    freshEl.classList = {
      toggle: (...args: unknown[]) => {
        warnToggled = Boolean(args[1]);
        return warnToggled;
      },
      remove: () => void 0,
      contains: () => false,
    };
    doc.matches.set("[data-freshness-el]", [freshEl]);

    syncSystemStatusFreshness(doc);
    assert.equal(dot.className, "nav-dot warn");
    assert.equal(trigger.getAttribute("aria-label"), "Collector: Notice");
    assert.equal(warnToggled, true);

    const mainEl = new FakeNode("main");
    ids.set("main", mainEl);
    const popoverSmall = Object.assign(new FakeNode("small"), {
      textContent: "Host & collector health",
    });
    const summarySmall = Object.assign(new FakeNode("small"), { textContent: "1 repos · 0 open" });
    doc.matches.set(".rail-footer small", [popoverSmall]);
    doc.matches.set(".rail-footer [data-rail-summary]", [summarySmall]);
    Object.assign(win.location as Record<string, unknown>, {
      href: "http://127.0.0.1:1/",
      pathname: "/",
      search: "",
    });
    globalThis.fetch = (async () =>
      jsonResponse({
        html: "<main id='main'>next</main>",
        title: "Needs You",
        hub: "needs-you",
        railSummary: "2 repos · 5 open PRs",
      })) as never;
    await navigateTo("/?view=needs-you", { pushState: false });
    assert.equal(summarySmall.textContent, "2 repos · 5 open PRs");
    assert.equal(popoverSmall.textContent, "Host & collector health");
  });
});

test("syncSystemStatusFromDoc clears stale dot on newer snapshot and legacy presets migrate to canonical hubs", async () => {
  const { initPrefs, syncSystemStatusFreshness, syncSystemStatusFromDoc } = await load("prefs.js");
  await withFakePage(({ doc, ids, storage }) => {
    doc.adoptNode = (n: FakeNode) => n;
    (doc.documentElement as FakeNode).dataset.frozenNow = "2026-12-24T08:30:00Z";
    const trigger = new FakeNode("button");
    trigger.setAttribute("data-completed-at", "2026-12-24T08:00:00Z");
    trigger.setAttribute("data-base-tone", "ok");
    const dot = Object.assign(new FakeNode("span"), { className: "nav-dot ok" });
    trigger.matches.set(".nav-dot", [dot]);
    ids.set("system-status-trigger", trigger);
    const curPop = Object.assign(new FakeNode("div"), { hidden: true });
    ids.set("system-status-popover", curPop);

    syncSystemStatusFreshness(doc);
    assert.equal(dot.className, "nav-dot warn");

    const nextBadge = new FakeNode("div");
    nextBadge.setAttribute("data-completed-at", "2026-12-24T08:28:00Z");
    nextBadge.setAttribute("data-base-tone", "ok");
    const nextPop = new FakeNode("div");
    nextPop.appendChild(Object.assign(new FakeNode("span"), { textContent: "Cycle #4" }));
    const parsedDoc = new FakeNode("#document");
    parsedDoc.matches.set("#nav-badge-data", [nextBadge]);
    parsedDoc.matches.set("#system-status-popover", [nextPop]);

    syncSystemStatusFromDoc(parsedDoc, doc);
    assert.equal(dot.className, "nav-dot ok");
    assert.equal(trigger.getAttribute("aria-label"), "Collector: OK");
    assert.match(curPop.allText, /Cycle #4/u);

    const activeNav = new FakeNode("a");
    activeNav.setAttribute("data-hub", "incidents");
    doc.matches.set('#topics a[aria-current="page"]', [activeNav]);
    const presetList = new FakeNode("div");
    doc.matches.set("[data-preset-list]", [presetList]);
    storage.set(
      "automation-console.prefs",
      JSON.stringify({
        savedPresets: [
          { label: "Legacy PRs", href: "/?view=pulls", hub: "pulls" },
          { label: "Legacy Overview", href: "/?view=overview", hub: "overview" },
        ],
      }),
    );
    initPrefs();
    assert.match(presetList.allText, /Legacy PRs/u);
    assert.doesNotMatch(presetList.allText, /Legacy Overview/u);
  });
});

test("scoped g-chords preserve repo, row menu populates actions, and open-only helpers preserve scroll", async () => {
  const { closeOverlay } = await load("overlays.js");
  const { initShortcuts, isOnlyOpenChanged, restoreScrollAndFocus } = await load("shortcuts.js");
  await withFakePage(({ doc, win, ids }) => {
    closeOverlay("run-inspector");
    const navigated: string[] = [];
    const navEvents: string[] = [];
    win.dispatchEvent = (ev: CustomEvent) => {
      const detail = ev.detail as { href?: string } | undefined;
      if (detail?.href) navEvents.push(detail.href);
    };
    Object.assign(win.location as Record<string, unknown>, {
      search: "?view=needs-you&repo=acme%2Falpha",
      origin: "http://127.0.0.1:1",
    });

    const menu = Object.assign(new FakeNode("div"), { style: {} as Record<string, string> });
    ids.set("row-action-menu", menu);
    initShortcuts({ navigateTo: (href: string) => navigated.push(href) });

    doc.emit("keydown", { key: "g", preventDefault: () => void 0 });
    doc.emit("keydown", { key: "p", preventDefault: () => void 0 });
    assert.equal(navEvents[0], "/?view=system&tab=pulls&repo=acme%2Falpha");

    const trigger = Object.assign(new FakeNode("button"), {
      getBoundingClientRect: () => ({ right: 300, bottom: 120 }),
    });
    trigger.setAttribute("data-menu-href", "/?view=incidents&open=acme/alpha%2310");
    trigger.setAttribute("data-menu-repo", "acme/alpha");
    trigger.setAttribute("data-menu-short-repo", "alpha");
    trigger.setAttribute("data-menu-ref", "acme/alpha#10");
    trigger.setAttribute("data-menu-url", "https://github.com/acme/alpha/pull/10");
    trigger.matches.set("closest:[data-row-menu-trigger]", [trigger]);
    doc.emit("click", {
      target: trigger,
      preventDefault: () => void 0,
      stopPropagation: () => void 0,
    });
    assert.match(menu.allText, /Inspect details/u);
    assert.match(menu.allText, /Launch Terminal Session/u);
    assert.match(menu.allText, /Filter to alpha/u);
    assert.match(menu.allText, /Open on GitHub/u);
    menu.children[0]?.emit("click");
    assert.equal(navigated[0], "/?view=incidents&open=acme/alpha%2310");

    assert.equal(
      isOnlyOpenChanged(
        new URL("http://127.0.0.1:1/?view=needs-you&q=auth"),
        new URL("http://127.0.0.1:1/?view=needs-you&q=auth&open=acme/alpha%231"),
      ),
      true,
    );
    assert.equal(
      isOnlyOpenChanged(
        new URL("http://127.0.0.1:1/?view=needs-you"),
        new URL("http://127.0.0.1:1/?view=incidents&open=acme/alpha%231"),
      ),
      false,
    );

    const scrolls: number[] = [];
    win.scrollTo = (_x: number, y: number) => scrolls.push(y);
    const main = new FakeNode("main");
    restoreScrollAndFocus(
      new URL("http://127.0.0.1:1/?view=needs-you&open=1"),
      main,
      { pushState: true },
      true,
    );
    assert.deepEqual(scrolls, [], "open-only swap must preserve scroll position");
    restoreScrollAndFocus(
      new URL("http://127.0.0.1:1/?view=incidents"),
      main,
      { pushState: true },
      false,
    );
    assert.deepEqual(scrolls, [0], "view switch scrolls to top");
  });
});

test("refreshSystemStatusInPlace preserves snapshot-stale-pill, edited poll select, and open popover", async () => {
  const { refreshSystemStatusInPlace } = await load("main.js");
  await withFakePage(async ({ doc, win, ids }) => {
    doc.adoptNode = (n: FakeNode) => n;
    (doc.documentElement as FakeNode).dataset.frozenNow = "2026-12-24T08:30:00Z";
    Object.assign(win.location as Record<string, unknown>, {
      href: "http://127.0.0.1:1/?view=needs-you",
    });

    const stalePill = Object.assign(new FakeNode("button"), { hidden: false });
    ids.set("snapshot-stale-pill", stalePill);
    const pollSelect = Object.assign(new FakeNode("select"), { value: "300" });
    ids.set("poll-interval-select", pollSelect);
    const trigger = new FakeNode("button");
    trigger.setAttribute("data-completed-at", "2026-12-24T08:00:00Z");
    trigger.setAttribute("data-base-tone", "ok");
    const dot = Object.assign(new FakeNode("span"), { className: "nav-dot warn" });
    trigger.matches.set(".nav-dot", [dot]);
    ids.set("system-status-trigger", trigger);
    const openPop = Object.assign(new FakeNode("div"), { hidden: false });
    openPop.appendChild(Object.assign(new FakeNode("span"), { textContent: "Open popover kept" }));
    ids.set("system-status-popover", openPop);
    const summaryEl = Object.assign(new FakeNode("small"), { textContent: "1 repos · 1 open PRs" });
    doc.matches.set(".rail-footer [data-rail-summary]", [summaryEl]);

    const parsedDoc = new FakeNode("#document");
    const freshTrigger = new FakeNode("button");
    freshTrigger.setAttribute("data-completed-at", "2026-12-24T08:29:00Z");
    freshTrigger.setAttribute("data-base-tone", "ok");
    const freshSummary = Object.assign(new FakeNode("small"), {
      textContent: "2 repos · 4 open PRs",
    });
    const freshPop = new FakeNode("div");
    freshPop.appendChild(Object.assign(new FakeNode("span"), { textContent: "Replaced popover" }));
    parsedDoc.matches.set("#system-status-trigger", [freshTrigger]);
    parsedDoc.matches.set(".rail-footer [data-rail-summary]", [freshSummary]);
    parsedDoc.matches.set("#system-status-popover", [freshPop]);

    const origParser = globalThis.DOMParser;
    globalThis.DOMParser = class {
      parseFromString() {
        return parsedDoc;
      }
    } as never;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      text: async () => "<html></html>",
    })) as never;
    try {
      await refreshSystemStatusInPlace();
    } finally {
      globalThis.DOMParser = origParser;
    }

    assert.equal(stalePill.hidden, false, "snapshot-stale-pill must stay visible");
    assert.equal(pollSelect.value, "300", "unsaved poll interval select must keep edited value");
    assert.equal(dot.className, "nav-dot ok", "newer completedAt restores healthy dot in place");
    assert.equal(summaryEl.textContent, "2 repos · 4 open PRs");
    assert.match(openPop.allText, /Open popover kept/u, "open popover replacement is deferred");
  });
});

test("overlays handles ac:overlay-open and ac:overlay-close events with inert background and focus restore", async () => {
  const overlays = await load("overlays.js?ac-overlay-events");
  await withFakePage(async ({ doc, win }) => {
    const shell = Object.assign(new FakeNode("div"), { inert: false });
    doc.matches.set(".shell, header.topbar", [shell]);
    let triggerFocused = 0;
    const trigger = new FakeNode("button");
    trigger.focus = () => {
      triggerFocused += 1;
    };
    doc.activeElement = trigger;

    let modalFocused = 0;
    const modal = Object.assign(new FakeNode("div"), { hidden: false });
    modal.focus = () => {
      modalFocused += 1;
    };
    modal.matches.set(
      "a[href], button:not([disabled]), input:not([disabled]):not([type='hidden']), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
      [modal],
    );

    overlays.initOverlays();
    let onCloseCalls = 0;
    const openEv = new CustomEvent("ac:overlay-open", {
      cancelable: true,
      detail: {
        id: "ac-term-modal",
        el: modal,
        modal: true,
        keepMounted: true,
        onClose: () => {
          onCloseCalls += 1;
        },
      },
    });
    for (const fn of (win.listeners as Map<string, Listener[]>).get("ac:overlay-open") ?? []) {
      fn(openEv as unknown as Record<string, unknown>);
    }

    assert.equal(openEv.defaultPrevented, true);
    assert.equal(overlays.isOverlayOpen("ac-term-modal"), true);
    assert.equal(overlays.hasModalOverlay(), true);
    assert.equal(shell.inert, true);
    assert.equal(modalFocused, 1);

    const closeEv = new CustomEvent("ac:overlay-close", {
      cancelable: true,
      detail: { id: "ac-term-modal", options: { immediate: true } },
    });
    for (const fn of (win.listeners as Map<string, Listener[]>).get("ac:overlay-close") ?? []) {
      fn(closeEv as unknown as Record<string, unknown>);
    }

    assert.equal(closeEv.defaultPrevented, true);
    assert.equal(overlays.isOverlayOpen("ac-term-modal"), false);
    assert.equal(overlays.hasModalOverlay(), false);
    assert.equal(shell.inert, false);
    assert.equal(onCloseCalls, 1);
    assert.equal(triggerFocused, 1);
  });
});

test("the new session form disables its submit button until the create request settles", async () => {
  await withFakePage(async ({ doc, win }) => {
    const created: FakeNode[] = [];
    Object.assign(doc, {
      createElement: (tag: string) => {
        const node = Object.assign(new FakeNode(tag), {
          style: {},
          contains: () => true,
          prepend: () => void 0,
        });
        created.push(node);
        return node;
      },
    });
    Object.assign(win, { dispatchEvent: () => true });
    let failRequest = (_err: Error): void => void 0;
    Object.assign(globalThis, {
      fetch: () =>
        new Promise((_, reject) => {
          failRequest = reject;
        }),
    });
    const { openNewSessionModal } = await load("terminal-session-modal.js");
    openNewSessionModal({ harnesses: [], pluginProfiles: [], csrf: "t", onCreated: () => void 0 });
    const submit = created.find((n) => n.type === "submit");
    const form = created.find((n) => n.tagName === "FORM");
    assert.ok(submit && form);
    (form.onsubmit as (ev: unknown) => void)({ preventDefault: () => void 0 });
    assert.equal(submit.disabled, true);
    failRequest(new Error("offline"));
    await settle();
    assert.equal(submit.disabled, false);
  });
});

test("the signal form offers run:implement for an issue only and says that it starts an agent", async () => {
  const { loadSession, syncHilRepoScope } = await load("hil.js");
  await withFakePage(async ({ ids }) => {
    const addField = (id: string, value: string) => {
      const field = Object.assign(new FakeDialog("select"), { id, value });
      Object.defineProperty(field, "options", { get: () => field.children });
      ids.set(id, field);
      return field;
    };
    for (const id of ["hil-controls", "hil-signal-label-hint"]) ids.set(id, new FakeNode());
    addField("hil-signal-repo", "acme/web");
    addField("hil-signal-action", "add-label");
    const kind = addField("hil-signal-kind", "issue");
    const label = addField("hil-signal-label", "run:implement");
    globalThis.fetch = (async () =>
      jsonResponse({
        csrfToken: "token",
        capabilities: { dispatch: false, signal: true },
        allowedRepositories: ["acme/web"],
        allowedLabelsByRepo: { "acme/web": DEFAULT_HIL_LABEL_POLICIES },
      })) as never;
    const offered = () => label.children.map((option) => option.value);

    await loadSession();
    assert.ok(offered().includes("run:implement"));
    assert.equal(
      ids.get("hil-signal-label-hint")?.textContent,
      "Start an agent that builds this issue.",
    );

    kind.value = "pull_request";
    syncHilRepoScope("acme/web");
    assert.ok(offered().includes("needs-exploration"));
    assert.equal(offered().includes("run:implement"), false);
  });
});

const ENTITY_API: Record<string, unknown> = {
  "/api/session": {
    csrfToken: "token",
    allowedRepositories: ["acme/api", "acme/web"],
    allowedLabelsByRepo: {
      "acme/web": [
        { name: "review", allowedTargets: ["issue", "pull_request"] },
        { name: "merge", allowedTargets: ["pull_request"] },
        { name: "plan", allowedTargets: ["issue"] },
      ],
    },
  },
  "/api/inventory/acme%2Fweb": {
    labels: [{ name: "review", role: "command", description: "Start a review" }],
    workflows: [{ name: "Manual", fileName: "manual.yml", dispatchable: true, inputs: [] }],
  },
  "/api/entity/pr": { entity: { labels: [{ name: "merge" }, { name: " " }] } },
  "/api/entity/issues": { issues: [{ number: 7, title: "Bug", author: "octocat" }] },
  "/api/hil/issue": { issue: { number: 9, repository: "acme/web" } },
};

async function withEntityPage(
  run: (page: FakePage & { readonly hrefs: string[]; readonly urls: string[] }) => Promise<void>,
): Promise<void> {
  await withFakePage(async (page) => {
    const hrefs: string[] = [];
    const urls: string[] = [];
    page.win.dispatchEvent = (ev: CustomEvent<{ href?: string }>) => {
      if (ev.type === "ac:navigate") hrefs.push(ev.detail.href ?? "");
      return !ev.cancelable;
    };
    globalThis.fetch = (async (url: string) => {
      urls.push(url);
      return jsonResponse(ENTITY_API[url.split("?")[0] ?? ""]);
    }) as never;
    await run({ ...page, hrefs, urls });
  });
}

const byTag = (root: FakeNode, tag: string) => root.descendants.filter((n) => n.tagName === tag);
const labelChips = (root: FakeNode) =>
  root.descendants
    .filter((n) => n.className === "ac-label-chip")
    .map((n) => [n.textContent, n.title, n.getAttribute("aria-pressed")]);

test("the new issue modal offers issue labels only and opens the issue it created", async () => {
  const { openNewIssueModal } = await load("entity-issue-modals.js");
  await withEntityPage(async ({ doc, hrefs }) => {
    const body = doc.body as FakeNode;
    await openNewIssueModal("acme/web");
    await settle();
    assert.equal(byTag(body, "SELECT")[0]?.value, "acme/web");
    assert.deepEqual(
      byTag(body, "OPTION").map((o) => o.value),
      ["acme/api", "acme/web"],
    );
    assert.deepEqual(labelChips(body), [
      ["review", "command: Start a review", "false"],
      ["plan", undefined, "false"],
    ]);
    const form = byTag(body, "FORM")[0];
    assert.ok(form);
    (form.onsubmit as (ev: unknown) => void)({ preventDefault: () => void 0 });
    await settle();
    assert.deepEqual(hrefs, ["/?open=acme%2Fweb%23issue-9"]);
  });
});

test("the issue modals ask for a repository when the preferred one is not enabled", async () => {
  const { openBrowseIssuesModal, openNewIssueModal } = await load("entity-issue-modals.js");
  await withEntityPage(async ({ doc }) => {
    for (const open of [openBrowseIssuesModal, openNewIssueModal]) {
      const body = new FakeNode("body");
      doc.body = body;
      await open("other/repo");
      assert.deepEqual(
        byTag(body, "OPTION")
          .slice(0, 3)
          .map((o) => [o.value, o.textContent]),
        [
          ["", "Select an enabled repository…"],
          ["acme/api", "acme/api"],
          ["acme/web", "acme/web"],
        ],
      );
      assert.equal(byTag(body, "SELECT")[0]?.value, "");
      assert.match(body.allText, /"other\/repo" is not enabled for HIL/u);
    }
  });
});

test("Inspect in the issue browser opens that issue", async () => {
  const { openBrowseIssuesModal } = await load("entity-issue-modals.js");
  await withEntityPage(async ({ doc, hrefs }) => {
    const body = doc.body as FakeNode;
    await openBrowseIssuesModal("acme/web");
    await settle();
    const inspect = byTag(body, "BUTTON").find((b) => b.textContent === "Inspect");
    assert.ok(inspect);
    (inspect.onclick as () => void)();
    assert.deepEqual(hrefs, ["/?open=acme%2Fweb%23issue-7"]);
  });
});

test("the inspector pickers mark applied labels and load the workflow data in parallel", async () => {
  const { initEntityInspector } = await load("entity-inspector.js");
  await withEntityPage(async ({ doc, ids, urls }) => {
    initEntityInspector();
    const open = (name: string) => {
      const panel = Object.assign(new FakeNode(), { hidden: true });
      ids.set(`${name}-picker-panel`, panel);
      const trigger = clickTarget(`#${name}-picker-trigger`);
      trigger.dataset = { itemRepo: "acme/web", itemNumber: "3", itemKind: "pull_request" };
      doc.emit("click", { target: trigger, preventDefault: () => void 0 });
      return panel;
    };
    const workflows = open("workflow");
    assert.deepEqual(urls, ["/api/session", "/api/inventory/acme%2Fweb"]);
    await settle();
    assert.deepEqual(
      byTag(workflows, "OPTION").map((o) => o.textContent),
      ["Manual (manual.yml)"],
    );
    const labels = open("label");
    await settle();
    assert.deepEqual(labelChips(labels), [
      ["review", "command: Start a review", "false"],
      ["merge", undefined, "true"],
    ]);
  });
});
