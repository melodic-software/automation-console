interface XtermLike {
  cols: number;
  rows: number;
  options: { fontSize?: number };
  loadAddon(a: unknown): void;
  open(el: HTMLElement): void;
  write(t: string): void;
  onData(fn: (d: string) => void): void;
  attachCustomKeyEventHandler(fn: (e: KeyboardEvent) => boolean): void;
  dispose(): void;
}
type SessionRec = {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly parked: boolean;
  readonly itemId?: string;
  readonly itemUrl?: string;
};
type ProfileData = {
  readonly fontSizePx?: number;
  readonly drawBoldTextInBrightColors?: boolean;
  readonly theme?: Record<string, string>;
  readonly fonts?: Record<string, string | null | undefined>;
};
type Ctor<T = unknown> = new (...args: unknown[]) => T;

const ZOOM_KEY = "ac_term_font_offset";
const ZOOM_KEYS = new Map<string, [number, boolean]>([
  ["+", [1, false]],
  ["=", [1, false]],
  ["-", [-1, false]],
  ["0", [0, true]],
]);
const tryRun = (fn: () => void) => {
  try {
    fn();
  } catch {
    void 0;
  }
};

const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") =>
  Object.assign(
    document.createElement(tag),
    cls && { className: cls },
    text && { textContent: text },
  );
const mkBtn = (label: string, cls: string, onclick: () => void) =>
  Object.assign(mk("button", cls, label), { type: "button", onclick });
const mkSel = (items: ReadonlyArray<readonly [string, string]>) => {
  const s = mk("select");
  for (const [value, text] of items)
    s.appendChild(Object.assign(mk("option", "", text), { value }));
  return s;
};

function loadTag(tag: "link" | "script", attrs: Record<string, string>): Promise<void> {
  const q = tag === "link" ? `link[href="${attrs.href}"]` : `script[src="${attrs.src}"]`;
  if (document.querySelector(q)) return Promise.resolve();
  return new Promise((res, rej) => {
    document.head.appendChild(
      Object.assign(mk(tag), attrs, { onload: () => res(), onerror: () => rej(new Error(tag)) }),
    );
    if (tag === "link") res();
  });
}

async function loadAssetsAndFonts(profile: ProfileData | null): Promise<void> {
  await loadTag("link", { rel: "stylesheet", href: "/vendor/xterm.min.css" });
  for (const f of ["xterm", "addon-fit", "addon-webgl", "addon-web-links"]) {
    await loadTag("script", { src: `/vendor/${f}.min.js` });
  }
  const fonts = profile?.fonts;
  if (!fonts || typeof FontFace === "undefined" || !document.fonts) return;
  const specs = [
    ["TerminalNerdRegular", fonts.regularUrl, "normal"],
    ["TerminalNerdRegular", fonts.italicUrl, "italic"],
    ["TerminalNerdFallback", fonts.fallbackRegularUrl, "normal"],
  ] as const;
  await Promise.allSettled(
    specs
      .filter(([, u]) => Boolean(u))
      .map(async ([fam, u, style]) => {
        const face = await new FontFace(fam, `url("${u}")`, {
          style,
          weight: "400 700",
          display: "block",
        }).load();
        document.fonts.add(face);
      }),
  );
  await Promise.allSettled([
    document.fonts.load('16px "TerminalNerdRegular"'),
    document.fonts.load('16px "TerminalNerdFallback"'),
  ]);
}

async function apiJson<T>(url: string, method = "GET", body?: unknown, csrf = ""): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const csrfEl = document.querySelector('input[name="_csrf"]');
  const token = csrf || (csrfEl instanceof HTMLInputElement ? csrfEl.value : "");
  if (token && method !== "GET") headers["X-Console-Token"] = token;
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) throw new Error(String(json?.error || `Request failed (${res.status})`));
  return json as T;
}

function openPopover(anchor: HTMLElement, children: readonly HTMLElement[]): void {
  document.querySelector(".ac-term-popover")?.remove();
  const pop = mk("div", "ac-term-popover");
  const r = anchor.getBoundingClientRect();
  pop.setAttribute("role", "dialog");
  pop.style.cssText = `position:fixed;top:${Math.round(r.bottom + 6)}px;left:${Math.max(12, Math.round(r.left))}px`;
  pop.append(...children);
  document.body.appendChild(pop);
}

function createWorkspaceController() {
  let csrf = "";
  let profile: ProfileData | null = null;
  let harnesses: readonly { id: string; label: string; available: boolean }[] = [];
  let pluginProfiles: readonly { id: string }[] = [];
  let sessions: SessionRec[] = [];
  let activeId: string | null = null;
  let fontOffset = Number(window.localStorage.getItem(ZOOM_KEY) || "0") || 0;
  let term: XtermLike | null = null;
  let fitAddon: { fit: () => void } | null = null;
  let ws: WebSocket | null = null;
  let resizeObs: ResizeObserver | null = null;
  let hostRoot: HTMLElement | null = null;

  const baseSize = () => Math.max(12, Math.min(18, Number(profile?.fontSizePx) || 16));
  const sendResize = () => {
    fitAddon?.fit();
    if (term && ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
    }
  };
  const adjustZoom = (delta: number, reset = false) => {
    const base = baseSize();
    const next = reset ? base : Math.max(10, Math.min(28, base + fontOffset + delta));
    fontOffset = next - base;
    tryRun(() => window.localStorage.setItem(ZOOM_KEY, String(fontOffset)));
    if (!term) return;
    term.options.fontSize = next;
    sendResize();
  };
  const detach = () => {
    resizeObs?.disconnect();
    ws?.close();
    term?.dispose();
    resizeObs = ws = term = fitAddon = null;
  };
  const reload = async () => {
    sessions = (await apiJson<{ sessions: SessionRec[] }>("/api/sessions")).sessions ?? [];
    if (hostRoot) render(hostRoot);
  };
  const postReload = (url: string, body: unknown, method = "POST") => {
    void apiJson(url, method, body, csrf).then(() => {
      document.querySelector(".ac-term-popover")?.remove();
      return reload();
    });
  };

  const attach = (stage: HTMLElement, session: SessionRec) => {
    detach();
    stage.replaceChildren();
    const g = window as unknown as Record<string, Record<string, Ctor> | Ctor | undefined>;
    const TermCtor = g.Terminal as Ctor<XtermLike> | undefined;
    if (!TermCtor) return;
    const xterm = new TermCtor({
      fontFamily: '"TerminalNerdRegular", "TerminalNerdFallback", monospace',
      fontSize: Math.max(10, Math.min(28, baseSize() + fontOffset)),
      lineHeight: 1.0,
      customGlyphs: true,
      allowProposedApi: true,
      drawBoldTextInBrightColors: profile?.drawBoldTextInBrightColors ?? true,
      theme: profile?.theme ?? { background: "#0C0C0C", foreground: "#CCCCCC" },
      cursorBlink: true,
    });
    const getAddon = (ns: string) => (g[ns] as Record<string, Ctor> | undefined)?.[ns];
    const FitCtor = getAddon("FitAddon") as Ctor<{ fit: () => void }> | undefined;
    const fit = FitCtor ? new FitCtor() : null;
    if (fit) xterm.loadAddon(fit);
    const LinksCtor = getAddon("WebLinksAddon");
    if (LinksCtor) xterm.loadAddon(new LinksCtor());
    xterm.open(stage);
    const WebglCtor = getAddon("WebglAddon");
    if (WebglCtor) tryRun(() => xterm.loadAddon(new WebglCtor()));
    fit?.fit();
    xterm.attachCustomKeyEventHandler((ev) => {
      const k =
        ev.ctrlKey && !ev.altKey && !ev.metaKey && ev.type === "keydown"
          ? ZOOM_KEYS.get(ev.key)
          : undefined;
      if (!k) return true;
      ev.preventDefault();
      adjustZoom(k[0], k[1]);
      return false;
    });
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws/terminal/${encodeURIComponent(session.id)}?cols=${xterm.cols}&rows=${xterm.rows}`;
    const sock = new WebSocket(url);
    sock.onmessage = (ev) =>
      tryRun(() => {
        const m = JSON.parse(String(ev.data)) as { type?: string; data?: string };
        if (m.type === "output" && typeof m.data === "string") xterm.write(m.data);
      });
    xterm.onData((data) => {
      if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: "input", data }));
    });
    term = xterm;
    fitAddon = fit;
    ws = sock;
    resizeObs = new ResizeObserver(sendResize);
    resizeObs.observe(stage);
  };

  const openNewModal = () => {
    document.querySelector(".ac-term-modal-backdrop")?.remove();
    const backdrop = mk("div", "ac-term-modal-backdrop");
    const modal = mk("div", "ac-term-modal");
    modal.style.maxWidth = "720px";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    const form = mk("form", "ac-term-modal-form");
    const hSel = mkSel(harnesses.filter((x) => x.available).map((h) => [h.id, h.label]));
    const eSel = mkSel([
      ["wsl", "WSL"],
      ["windows", "Windows"],
    ]);
    const pSel = mkSel([
      ["", "Default plugin profile"],
      ...pluginProfiles.map((p) => [p.id, p.id] as const),
    ]);
    const cwdIn = Object.assign(mk("input"), { placeholder: "Workspace directory" });
    const titleIn = Object.assign(mk("input"), { placeholder: "Optional session title" });
    const details = mk("details", "ac-term-options-details");
    details.append(mk("summary", "", "Startup options & details"), titleIn);
    const go = Object.assign(mk("button", "btn btn-primary", "Start terminal"), { type: "submit" });
    const cancel = mkBtn("Cancel", "btn btn-ghost", () => backdrop.remove());
    form.append(mk("h3", "", "New terminal session"), hSel, eSel, pSel, cwdIn, details, cancel, go);
    form.onsubmit = (ev) => {
      ev.preventDefault();
      const body = {
        harnessId: hSel.value || "shell",
        environment: eSel.value || "wsl",
        ...(pSel.value ? { profileId: pSel.value } : {}),
        ...(cwdIn.value.trim() ? { cwd: cwdIn.value.trim() } : {}),
        ...(titleIn.value.trim() ? { title: titleIn.value.trim() } : {}),
      };
      void apiJson<{ session: SessionRec }>("/api/sessions", "POST", body, csrf).then((res) => {
        backdrop.remove();
        activeId = res.session.id;
        return reload();
      });
    };
    modal.appendChild(form);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
  };

  const buildToolbar = (active: SessionRec | null, historyCount: number) => {
    const bar = mk("div", "ac-term-toolbar");
    bar.appendChild(mkBtn("+ New session", "btn btn-primary btn-sm", openNewModal));
    if (active) {
      if (active.itemId && active.itemUrl) {
        const a = Object.assign(mk("a", "btn btn-ghost btn-sm", "View item"), {
          href: active.itemUrl,
          target: "_blank",
          rel: "noopener noreferrer",
        });
        bar.appendChild(a);
      }
      const id = encodeURIComponent(active.id);
      const ren = mkBtn("Rename", "btn btn-ghost btn-sm", () => {
        const inp = Object.assign(mk("input"), { value: active.title });
        const save = mkBtn("Save", "btn btn-primary btn-sm", () =>
          postReload(`/api/sessions/${id}`, { title: inp.value.trim() }, "PATCH"),
        );
        openPopover(ren, [inp, save]);
      });
      const stp = mkBtn("Stop", "btn btn-ghost btn-sm", () => {
        const ok = mkBtn("Stop session", "btn btn-danger btn-sm", () =>
          postReload(`/api/sessions/${id}/stop`, {}),
        );
        openPopover(stp, [mk("span", "", "Stop and keep in History?"), ok]);
      });
      bar.append(ren, stp);
    }
    const hist = mkBtn(`History (${historyCount})`, "btn btn-ghost btn-sm", () => {
      const clr = mkBtn("Clear finished", "btn btn-ghost btn-sm", () =>
        postReload("/api/sessions/cleanup", { mode: "purge-finished" }),
      );
      openPopover(hist, [clr]);
    });
    bar.appendChild(hist);
    return bar;
  };

  const render = (root: HTMLElement) => {
    const openTabs = sessions.filter(
      (s) => (!s.parked && s.state === "running") || s.id === activeId,
    );
    const active = openTabs.find((s) => s.id === activeId) ?? openTabs[0] ?? null;
    activeId = active?.id ?? null;
    const tabs = mk("div", "ac-term-tabs");
    for (const s of openTabs) {
      const cls = s.id === active?.id ? "ac-term-tab active" : "ac-term-tab";
      tabs.appendChild(
        mkBtn(s.title, cls, () => {
          activeId = s.id;
          render(root);
        }),
      );
    }
    const stage = mk("div", "ac-term-stage");
    root.replaceChildren(buildToolbar(active, sessions.length - openTabs.length), tabs, stage);
    if (active?.state === "running") attach(stage, active);
    else if (active) {
      const url = `/api/sessions/${encodeURIComponent(active.id)}/resume`;
      stage.appendChild(mkBtn("Resume session", "btn btn-primary", () => postReload(url, {})));
    } else {
      detach();
      stage.appendChild(mk("p", "ac-term-empty", "No active terminal sessions."));
    }
  };

  const mountSessions = async (root: HTMLElement) => {
    hostRoot = root;
    try {
      const [sInfo, prof, hRes, pRes, sRes] = await Promise.all([
        apiJson<{ csrfToken?: string }>("/api/session").catch(() => ({ csrfToken: "" })),
        apiJson<ProfileData>("/api/terminal-profile"),
        apiJson<{ harnesses: typeof harnesses }>("/api/harnesses"),
        apiJson<{ profiles: typeof pluginProfiles }>("/api/plugin-profiles").catch(() => ({
          profiles: [],
        })),
        apiJson<{ sessions: SessionRec[] }>("/api/sessions"),
      ]);
      [csrf, profile, harnesses, pluginProfiles, sessions] = [
        sInfo.csrfToken || "",
        prof,
        hRes.harnesses ?? [],
        pRes.profiles ?? [],
        sRes.sessions ?? [],
      ];
      await loadAssetsAndFonts(prof);
      render(root);
    } catch (err) {
      root.replaceChildren(
        mk("p", "terminal-disabled-note", err instanceof Error ? err.message : String(err)),
      );
    }
  };
  const mountInspectorActions = async (root: HTMLElement) => {
    if (!root.dataset.repo) return;
    try {
      const inv = await apiJson<{ workflows: readonly { dispatchable: boolean }[] }>(
        `/api/inventory/${encodeURIComponent(root.dataset.repo)}`,
      );
      const n = (inv.workflows ?? []).filter((w) => w.dispatchable).length;
      root.replaceChildren(mk("span", "ac-inspector-meta", `${n} dispatchable workflows`));
    } catch {
      void 0;
    }
  };
  return { mountSessions, mountInspectorActions };
}

/** Initialize and auto-mount the terminal workspace and inspector actions when mount points appear. */
export function initTerminalWorkspace(): void {
  const ctrl = createWorkspaceController();
  const mount = () => {
    for (const [id, fn] of [
      ["sessions-workspace-root", ctrl.mountSessions],
      ["inspector-actions-root", ctrl.mountInspectorActions],
    ] as const) {
      const el = document.getElementById(id);
      if (el && el.dataset.mounted !== "1") {
        el.dataset.mounted = "1";
        void fn(el);
      }
    }
  };
  mount();
  window.addEventListener("ac:navigate", mount);
}
