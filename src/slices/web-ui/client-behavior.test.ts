import assert from "node:assert/strict";
import test from "node:test";

interface HilValidationModule {
  readonly normalizePositiveInt: (raw: unknown) => number | null;
  readonly workflowDescription: (workflowId: unknown) => string;
  readonly signalLabelDescription: (label: unknown) => string;
  readonly isCsrfRejection: (
    res: { readonly status: number },
    data: { readonly code?: string; readonly error?: string } | null,
  ) => boolean;
}

interface OverlaysModule {
  readonly openOverlay: (entry: {
    readonly id: string;
    readonly el: FakeElement;
    readonly modal?: boolean;
    readonly trigger?: FakeElement;
  }) => void;
  readonly closeOverlay: (id: string) => boolean;
  readonly closeTopOverlay: () => boolean;
  readonly isOverlayOpen: (id: string) => boolean;
  readonly setMobileNavOpen: (open: boolean) => void;
}

interface SparklineTooltipModule {
  readonly parseSparklinePoints: (raw: string | null) => readonly number[] | null;
}

const hilMod = (await import(
  new URL("./client/hil-validation.js", import.meta.url).href
)) as HilValidationModule;
const overlaysMod = (await import(
  new URL("./client/overlays.js", import.meta.url).href
)) as OverlaysModule;
const sparkMod = (await import(
  new URL("./client/sparkline-tooltip.js", import.meta.url).href
)) as SparklineTooltipModule;

class FakeClassList {
  #set = new Set<string>();
  add(name: string): void {
    this.#set.add(name);
  }
  remove(name: string): void {
    this.#set.delete(name);
  }
  toggle(name: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.#set.has(name)) {
        this.#set.delete(name);
        return false;
      }
      this.#set.add(name);
      return true;
    }
    if (force) this.#set.add(name);
    else this.#set.delete(name);
    return force;
  }
  contains(name: string): boolean {
    return this.#set.has(name);
  }
}

class FakeElement {
  id = "";
  hidden = false;
  inert = false;
  isConnected = true;
  focused = false;
  dataset: Record<string, string | undefined> = {};
  attrs = new Map<string, string>();
  classList = new FakeClassList();
  #listeners = new Map<string, Set<() => void>>();

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  focus(): void {
    this.focused = true;
  }
  closest(): FakeElement | null {
    return null;
  }
  querySelectorAll(): FakeElement[] {
    return [];
  }
  addEventListener(type: string, fn: () => void, opts?: { signal?: AbortSignal }): void {
    let set = this.#listeners.get(type);
    if (!set) {
      set = new Set();
      this.#listeners.set(type, set);
    }
    set.add(fn);
    opts?.signal?.addEventListener("abort", () => set?.delete(fn), { once: true });
  }
  dispatchEvent(type: string): void {
    for (const fn of [...(this.#listeners.get(type) ?? [])]) fn();
  }
}

class FakeDialogElement extends FakeElement {
  open = false;
  showModal(): void {
    this.open = true;
  }
  close(): void {
    this.open = false;
  }
}

function withFakeDom(
  fn: (env: {
    byIdMap: Map<string, FakeElement>;
    backdrop: FakeElement;
    shell: FakeElement;
  }) => void,
): void {
  const g = globalThis as Record<string, unknown>;
  const saved = {
    HTMLElement: g.HTMLElement,
    HTMLDialogElement: g.HTMLDialogElement,
    document: g.document,
    window: g.window,
  };
  const byIdMap = new Map<string, FakeElement>();
  const backdrop = new FakeElement();
  const shell = new FakeElement();
  const docEl = new FakeElement();
  g.HTMLElement = FakeElement;
  g.HTMLDialogElement = FakeDialogElement;
  g.window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    matchMedia: () => ({ matches: false }),
  };
  g.document = {
    documentElement: docEl,
    activeElement: null,
    getElementById: (id: string) => byIdMap.get(id) ?? null,
    querySelector: (sel: string) => (sel === ".rail-backdrop" ? backdrop : null),
    querySelectorAll: (sel: string) => (sel.includes(".shell") ? [shell] : []),
  };
  try {
    fn({ byIdMap, backdrop, shell });
  } finally {
    g.HTMLElement = saved.HTMLElement;
    g.HTMLDialogElement = saved.HTMLDialogElement;
    g.document = saved.document;
    g.window = saved.window;
  }
}

test("hil-validation helpers normalize integers, describe workflows/labels, and detect CSRF rejections", () => {
  const { isCsrfRejection, normalizePositiveInt, signalLabelDescription, workflowDescription } =
    hilMod;
  assert.equal(normalizePositiveInt("42"), 42);
  assert.equal(normalizePositiveInt("  #184 "), 184);
  assert.equal(normalizePositiveInt("0"), null);
  assert.equal(normalizePositiveInt("-5"), null);
  assert.equal(normalizePositiveInt("12.3"), null);
  assert.equal(normalizePositiveInt("abc"), null);
  assert.equal(normalizePositiveInt(""), null);

  assert.match(workflowDescription(".github/workflows/on-pull-request-review.yml"), /verdict/iu);
  assert.equal(workflowDescription("custom.yml"), "Dispatch custom.yml via GitHub Actions.");
  assert.equal(workflowDescription(""), "");

  assert.match(signalLabelDescription("owner-approved"), /owner approval/iu);
  assert.equal(signalLabelDescription("custom-tag"), "Apply or remove label custom-tag.");
  assert.equal(signalLabelDescription(""), "");

  assert.equal(isCsrfRejection({ status: 403 }, { code: "FORBIDDEN_CSRF" }), true);
  assert.equal(isCsrfRejection({ status: 403 }, { error: "Invalid CSRF token" }), true);
  assert.equal(isCsrfRejection({ status: 403 }, { error: "Repository not allowed" }), false);
  assert.equal(isCsrfRejection({ status: 400 }, { code: "FORBIDDEN_CSRF" }), false);
});

test("parseSparklinePoints rejects invalid or partial non-finite arrays instead of shifting indices", () => {
  const { parseSparklinePoints } = sparkMod;
  assert.deepEqual(parseSparklinePoints("[1, 2.5, 4]"), [1, 2.5, 4]);
  assert.equal(parseSparklinePoints("[1]"), null);
  assert.equal(parseSparklinePoints('[null, "x"]'), null);
  assert.equal(parseSparklinePoints("[1, null]"), null);
  assert.equal(parseSparklinePoints("[1, null, 3]"), null);
  assert.equal(parseSparklinePoints("not-json"), null);
  assert.equal(parseSparklinePoints(null), null);
});

test("overlays stack restores trigger focus, keeps mobile nav mounted on Escape, and cancels stale exit transitions", () => {
  const { closeOverlay, closeTopOverlay, isOverlayOpen, openOverlay, setMobileNavOpen } =
    overlaysMod;
  withFakeDom(({ byIdMap, backdrop, shell }) => {
    const trigger = new FakeElement();
    const drawer = new FakeElement();
    drawer.hidden = true;
    const modal = new FakeDialogElement();

    openOverlay({ id: "drawer-test", el: drawer, modal: true, trigger });
    assert.equal(isOverlayOpen("drawer-test"), true);
    assert.equal(drawer.hidden, false);
    assert.equal(shell.inert, true);

    openOverlay({ id: "modal-test", el: modal, modal: true });
    assert.equal(modal.open, true);
    assert.equal(closeTopOverlay(), true);
    assert.equal(modal.open, false);
    assert.equal(isOverlayOpen("drawer-test"), true);

    closeOverlay("drawer-test");
    assert.equal(drawer.dataset.transitioning, "exiting");
    assert.equal(trigger.focused, true);
    assert.equal(shell.inert, false);

    openOverlay({ id: "drawer-test", el: drawer, modal: true, trigger });
    drawer.dispatchEvent("transitionend");
    assert.equal(drawer.hidden, false);
    assert.equal(isOverlayOpen("drawer-test"), true);
    closeOverlay("drawer-test");

    const nav = new FakeElement();
    const navToggle = new FakeElement();
    byIdMap.set("topics", nav);
    byIdMap.set("mobile-nav-toggle", navToggle);

    setMobileNavOpen(true);
    assert.equal(nav.dataset.open, "true");
    assert.equal(nav.classList.contains("open"), true);
    assert.equal(backdrop.dataset.open, "true");
    assert.equal(closeTopOverlay(), true);
    assert.equal(nav.dataset.open, "false");
    assert.equal(nav.classList.contains("open"), false);
    assert.equal(nav.hidden, false);

    setMobileNavOpen(true);
    assert.equal(nav.hidden, false);
    assert.equal(nav.dataset.open, "true");
    setMobileNavOpen(false);
  });
});
