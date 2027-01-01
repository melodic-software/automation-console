export type Listener = (ev: Record<string, unknown>) => void;

export class FakeNode {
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

export class FakeDialog extends FakeNode {}

class FakeParser {
  parseFromString(): { querySelector: () => null; body: FakeNode; title: string } {
    return { querySelector: () => null, body: new FakeNode("body"), title: "" };
  }
}

export interface FakePage {
  readonly doc: FakeNode;
  readonly win: FakeNode;
  readonly ids: Map<string, FakeNode>;
  readonly storage: Map<string, string>;
  readonly timers: Map<number, () => void>;
}

export async function withFakePage(run: (page: FakePage) => void | Promise<void>): Promise<void> {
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

export const load = (name: string) => import(new URL(`./client/${name}`, import.meta.url).href);

export const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

export const jsonResponse = (payload: unknown) => ({
  ok: true,
  status: 200,
  headers: { get: () => "application/json" },
  json: () => Promise.resolve(payload),
});

export const rejectOnAbort = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

export function clickTarget(selector: string, attrs: Record<string, string> = {}): FakeNode {
  const node = new FakeNode("button");
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.matches.set(`closest:${selector}`, [node]);
  return node;
}
