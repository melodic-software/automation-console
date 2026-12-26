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
  matchesSelector(): boolean {
    return false;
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

interface NavModule {
  readonly navigateTo: (
    rawHref: string,
    options?: { readonly pushState?: boolean },
  ) => Promise<void>;
}

const navMod = (await import(new URL("./client/navigation.js", import.meta.url).href)) as NavModule;

test("navigateTo skips redundant same-route swaps and updates [data-scope-clear] href on SPA navigation", async () => {
  const g = globalThis as Record<string, unknown>;
  const ids = new Map<string, FakeDomNode>();
  const doc = new FakeDomNode("#document");
  const win = new FakeDomNode("#window");
  const mainEl = new FakeDomNode("main");
  const clearLink = new FakeAnchor("a");
  clearLink.setAttribute("href", "/?view=sessions");
  ids.set("main", mainEl);
  doc.matches.set("[data-scope-clear]", [clearLink]);
  const location = {
    origin: "http://127.0.0.1:1",
    href: "http://127.0.0.1:1/?view=sessions&repo=acme%2Fweb",
    pathname: "/",
    search: "?view=sessions&repo=acme%2Fweb",
  };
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
    scrollTo: () => void 0,
    setTimeout: () => 1,
    clearTimeout: () => void 0,
    matchMedia: () => ({ matches: true }),
    history: {
      state: null,
      replaceState: () => void 0,
      pushState: (_s: unknown, _t: string, nextHref?: string) => {
        if (!nextHref) return;
        const parsed = new URL(nextHref, location.origin);
        location.href = parsed.href;
        location.pathname = parsed.pathname;
        location.search = parsed.search;
      },
    },
  });

  let fetches = 0;
  const fakes: Record<string, unknown> = {
    document: doc,
    window: win,
    Element: FakeDomNode,
    HTMLElement: FakeDomNode,
    HTMLAnchorElement: FakeAnchor,
    HTMLSelectElement: FakeAnchor,
    HTMLDialogElement: FakeAnchor,
    DOMParser: FakeDomParser,
    CSS: { escape: (raw: string) => raw },
    fetch: async () => {
      fetches += 1;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => ({
          html: "<main id='main'>inbox</main>",
          title: "Inbox",
          hub: "needs-you",
          repo: "acme/web",
        }),
      };
    },
  };
  const saved = new Map(Object.keys(fakes).map((k) => [k, g[k]]));
  Object.assign(g, fakes);

  try {
    await navMod.navigateTo("/?view=sessions&tab=workspace&repo=acme%2Fweb");
    assert.equal(fetches, 0, "same canonical route pushState navigation should not refetch");

    await navMod.navigateTo("/?view=sessions&repo=acme%2Fweb", { pushState: false });
    assert.equal(fetches, 1, "explicit pushState:false refresh must still refetch");

    await navMod.navigateTo("/?view=needs-you&repo=acme%2Fweb&open=pr:7");
    assert.equal(fetches, 2);
    assert.equal(clearLink.hidden, false);
    assert.equal(clearLink.getAttribute("href"), "/?view=needs-you");

    let deferredSignal: AbortSignal | undefined;
    let resolveDeferred: (() => void) | undefined;
    const progressEl = new FakeDomNode("div");
    progressEl.hidden = true;
    ids.set("nav-progress", progressEl);
    g.fetch = (_url: string, init?: { signal?: AbortSignal }) => {
      deferredSignal = init?.signal;
      return new Promise((resolve) => {
        resolveDeferred = () =>
          resolve({
            ok: true,
            status: 200,
            headers: new Headers({ "content-type": "application/json" }),
            json: async () => ({
              html: "<main id='main'>system</main>",
              title: "System",
              hub: "system",
              repo: "acme/web",
            }),
          });
      });
    };

    const pendingSystem = navMod.navigateTo("/?view=system&repo=acme%2Fweb");
    await navMod.navigateTo("/?view=needs-you&repo=acme%2Fweb&open=pr:7");
    assert.equal(deferredSignal?.aborted, true, "same-route click must abort pending navigation");
    assert.equal(progressEl.hidden, true, "same-route click must clear progress indicator");
    resolveDeferred?.();
    await pendingSystem;
    assert.equal(
      location.search,
      "?view=needs-you&repo=acme%2Fweb&open=pr:7",
      "aborted System response must not overwrite current route",
    );
  } finally {
    Object.assign(g, Object.fromEntries(saved));
  }
});
