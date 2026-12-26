import assert from "node:assert/strict";
import test from "node:test";

class FakeDomNode {
  tagName: string;
  id = "";
  hidden = false;
  textContent = "";
  dataset: Record<string, string | undefined> = {};
  attrs = new Map<string, string>();
  matches = new Map<string, FakeDomNode[]>();
  childNodes: FakeDomNode[] = [];
  classList = {
    toggle: () => false,
    add: () => void 0,
    remove: () => void 0,
    contains: () => false,
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  querySelector(sel: string): FakeDomNode | null {
    return this.matches.get(sel)?.[0] ?? null;
  }
  querySelectorAll(sel: string): FakeDomNode[] {
    return this.matches.get(sel) ?? [];
  }
  replaceChildren(...nodes: FakeDomNode[]): void {
    this.childNodes = [...nodes];
  }
  addEventListener(): void {}
  dispatchEvent(): boolean {
    return true;
  }
  focus(): void {}
}

class FakeAnchor extends FakeDomNode {}

class FakeDomParser {
  parseFromString(): { querySelector: () => null; body: FakeDomNode; title: string } {
    return { querySelector: () => null, body: new FakeDomNode("body"), title: "" };
  }
}

interface ToastOpts {
  readonly action?: { readonly label: string; readonly onClick: () => void };
}

interface NavModule {
  readonly initNavigation: (
    onSwap?: null,
    hooks?: { readonly showToast?: (msg: string, tone: string, opts?: ToastOpts) => void },
  ) => void;
  readonly navigateTo: (
    rawHref: string,
    options?: { readonly pushState?: boolean; readonly restoreScrollY?: number | null },
  ) => Promise<void>;
}

const navMod = (await import(new URL("./client/navigation.js", import.meta.url).href)) as NavModule;

function jsonReply(hub: string, repo = "acme/web") {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => ({
      html: `<main id='main'>${hub}</main>`,
      title: hub,
      hub,
      repo,
    }),
  };
}

function createNavEnv(initialSearch: string) {
  const ids = new Map<string, FakeDomNode>();
  const doc = new FakeDomNode("#document");
  const win = new FakeDomNode("#window");
  const mainEl = new FakeDomNode("main");
  const progressEl = new FakeDomNode("div");
  progressEl.hidden = true;
  const clearLink = new FakeAnchor("a");
  clearLink.setAttribute("href", "/?view=sessions");
  ids.set("main", mainEl);
  ids.set("nav-progress", progressEl);
  doc.matches.set("[data-scope-clear]", [clearLink]);
  const location = {
    origin: "http://127.0.0.1:1",
    href: `http://127.0.0.1:1/${initialSearch}`,
    pathname: "/",
    search: initialSearch,
  };
  let pushCalls = 0;
  let lastScrollTo: number | null = null;
  let lastToast: ToastOpts | undefined;
  Object.assign(doc, {
    documentElement: new FakeDomNode("html"),
    body: new FakeDomNode("body"),
    activeElement: null,
    getElementById: (id: string) => ids.get(id) ?? null,
    adoptNode: (n: FakeDomNode) => n,
  });
  Object.assign(win, {
    location,
    scrollY: 0,
    scrollTo: (_x: number, y: number) => {
      lastScrollTo = y;
    },
    setTimeout: () => 1,
    clearTimeout: () => void 0,
    matchMedia: () => ({ matches: true }),
    history: {
      state: null,
      replaceState: () => void 0,
      pushState: (_s: unknown, _t: string, nextHref?: string) => {
        pushCalls += 1;
        if (!nextHref) return;
        const parsed = new URL(nextHref, location.origin);
        location.href = parsed.href;
        location.pathname = parsed.pathname;
        location.search = parsed.search;
      },
    },
  });
  const setLocation = (search: string) => {
    location.search = search;
    location.href = `${location.origin}/${search}`;
  };
  return {
    doc,
    win,
    clearLink,
    progressEl,
    location,
    setLocation,
    getPushCalls: () => pushCalls,
    getLastScrollTo: () => lastScrollTo,
    getLastToast: () => lastToast,
    setLastToast: (t: ToastOpts | undefined) => {
      lastToast = t;
    },
  };
}

function installNavGlobals(env: ReturnType<typeof createNavEnv>, fetchFn: unknown) {
  const g = globalThis as Record<string, unknown>;
  const fakes: Record<string, unknown> = {
    document: env.doc,
    window: env.win,
    Element: FakeDomNode,
    HTMLElement: FakeDomNode,
    HTMLAnchorElement: FakeAnchor,
    HTMLSelectElement: FakeAnchor,
    HTMLDialogElement: FakeAnchor,
    DOMParser: FakeDomParser,
    CSS: { escape: (raw: string) => raw },
    fetch: fetchFn,
  };
  const saved = new Map(Object.keys(fakes).map((k) => [k, g[k]]));
  Object.assign(g, fakes);
  return () => Object.assign(g, Object.fromEntries(saved));
}

test("navigateTo skips same-route swaps, cancels pending nav, and updates [data-scope-clear]", async () => {
  const env = createNavEnv("?view=sessions&repo=acme%2Fweb");
  let fetches = 0;
  const restore = installNavGlobals(env, async () => {
    fetches += 1;
    return jsonReply("needs-you");
  });
  try {
    navMod.initNavigation(null, { showToast: (_m, _t, opts) => env.setLastToast(opts) });

    await navMod.navigateTo("/?view=sessions&tab=workspace&repo=acme%2Fweb");
    assert.equal(fetches, 0);

    await navMod.navigateTo("/?view=sessions&repo=acme%2Fweb", { pushState: false });
    assert.equal(fetches, 1);

    await navMod.navigateTo("/?view=needs-you&repo=acme%2Fweb&open=pr:7");
    assert.equal(fetches, 2);
    assert.equal(env.clearLink.hidden, false);
    assert.equal(env.clearLink.getAttribute("href"), "/?view=needs-you");

    let deferredSignal: AbortSignal | undefined;
    let resolveDeferred: (() => void) | undefined;
    (globalThis as Record<string, unknown>).fetch = (
      _u: string,
      init?: { signal?: AbortSignal },
    ) => {
      deferredSignal = init?.signal;
      return new Promise((resolve) => {
        resolveDeferred = () => resolve(jsonReply("system"));
      });
    };
    const pendingSystem = navMod.navigateTo("/?view=system&repo=acme%2Fweb");
    await navMod.navigateTo("/?view=needs-you&repo=acme%2Fweb&open=pr:7");
    assert.equal(deferredSignal?.aborted, true);
    assert.equal(env.progressEl.hidden, true);
    resolveDeferred?.();
    await pendingSystem;
    assert.equal(env.location.search, "?view=needs-you&repo=acme%2Fweb&open=pr:7");
  } finally {
    restore();
  }
});

test("failed popstate Retry and same-URL click during pending popstate still fetch rendered route", async () => {
  const env = createNavEnv("?view=needs-you&repo=acme%2Fweb");
  let calls = 0;
  let shouldFail = true;
  const restore = installNavGlobals(env, async () => {
    calls += 1;
    if (shouldFail) {
      return { ok: false, status: 503, headers: new Headers(), json: async () => ({}) };
    }
    return jsonReply("system");
  });
  try {
    navMod.initNavigation(null, { showToast: (_m, _t, opts) => env.setLastToast(opts) });

    env.setLocation("?view=system&repo=acme%2Fweb");
    const pushBefore = env.getPushCalls();
    await navMod.navigateTo(env.location.href, { pushState: false, restoreScrollY: 120 });
    assert.equal(calls, 1);
    assert.ok(env.getLastToast()?.action?.onClick, "failed popstate should surface Retry action");

    shouldFail = false;
    env.getLastToast()?.action?.onClick();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(calls, 2, "Retry must refetch even though location already equals destination");
    assert.equal(env.getPushCalls(), pushBefore, "popstate Retry must keep pushState:false");
    assert.equal(env.getLastScrollTo(), 120);

    let pendingPopSignal: AbortSignal | undefined;
    let resolvePendingPop: (() => void) | undefined;
    let runsFetches = 0;
    (globalThis as Record<string, unknown>).fetch = (
      _u: string,
      init?: { signal?: AbortSignal },
    ) => {
      runsFetches += 1;
      if (runsFetches === 1) {
        pendingPopSignal = init?.signal;
        return new Promise((resolve) => {
          resolvePendingPop = () => resolve(jsonReply("runs"));
        });
      }
      return Promise.resolve(jsonReply("runs"));
    };

    env.setLocation("?view=runs&repo=acme%2Fweb");
    const pendingPop = navMod.navigateTo(env.location.href, {
      pushState: false,
      restoreScrollY: 0,
    });
    await navMod.navigateTo("/?view=runs&repo=acme%2Fweb");
    assert.equal(pendingPopSignal?.aborted, true);
    assert.equal(runsFetches, 2, "clicking destination during pending popstate must fetch it");
    resolvePendingPop?.();
    await pendingPop;

    let retryFail = true;
    (globalThis as Record<string, unknown>).fetch = async () =>
      retryFail
        ? { ok: false, status: 503, headers: new Headers(), json: async () => ({}) }
        : jsonReply("sessions");
    env.setLocation("?view=sessions&repo=acme%2Fweb");
    await navMod.navigateTo(env.location.href, { pushState: false, restoreScrollY: 50 });
    const staleRetry = env.getLastToast()?.action?.onClick;
    assert.ok(staleRetry);
    retryFail = false;
    await navMod.navigateTo("/?view=needs-you&repo=acme%2Fweb");
    const pushesBeforeStaleRetry = env.getPushCalls();
    staleRetry();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(
      env.getPushCalls(),
      pushesBeforeStaleRetry + 1,
      "stale Retry toast after navigating elsewhere must push URL",
    );
    assert.equal(env.location.search, "?view=sessions&repo=acme%2Fweb");
  } finally {
    restore();
  }
});
