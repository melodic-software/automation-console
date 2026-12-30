export interface FakeEl {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  checked: boolean;
  disabled: boolean;
  hidden: boolean;
  href: string;
  target: string;
  rel: string;
  title: string;
  dataset: Record<string, string>;
  attrs: Map<string, string>;
  children: FakeEl[];
  listeners: Map<string, Array<(ev: Record<string, unknown>) => void>>;
  focused: boolean;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  appendChild: (c: FakeEl) => FakeEl;
  append: (...cs: FakeEl[]) => void;
  replaceChildren: (...cs: FakeEl[]) => void;
  addEventListener: (t: string, fn: (ev: Record<string, unknown>) => void) => void;
  click: () => void;
  onclick?: (() => void) | undefined;
  focus: () => void;
}

export function makeFakeEl(tagName: string): FakeEl {
  const attrs = new Map<string, string>();
  const listeners = new Map<string, Array<(ev: Record<string, unknown>) => void>>();
  const el: FakeEl = {
    tagName: tagName.toUpperCase(),
    id: "",
    className: "",
    textContent: "",
    value: "",
    type: "",
    checked: false,
    disabled: false,
    hidden: false,
    href: "",
    target: "",
    rel: "",
    title: "",
    dataset: {},
    attrs,
    children: [],
    listeners,
    focused: false,
    setAttribute(k, v) {
      attrs.set(k, v);
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    appendChild(c) {
      el.children.push(c);
      return c;
    },
    append(...cs) {
      el.children.push(...cs);
    },
    replaceChildren(...cs) {
      el.children = [...cs];
    },
    addEventListener(t, fn) {
      const list = listeners.get(t) ?? [];
      list.push(fn);
      listeners.set(t, list);
    },
    click() {
      el.onclick?.();
      for (const fn of listeners.get("click") ?? []) fn({});
    },
    focus() {
      el.focused = true;
    },
  };
  return el;
}

export function walkFakeEls(root: FakeEl, pred: (e: FakeEl) => boolean): FakeEl[] {
  const out: FakeEl[] = pred(root) ? [root] : [];
  for (const child of root.children) out.push(...walkFakeEls(child, pred));
  return out;
}
