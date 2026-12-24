import {
  apiJson,
  createMountedXterm,
  errMsg,
  isSafeHttpUrl,
  loadAssetsAndFonts,
  mk,
  mkBtn,
  mkSel,
  openPopover,
  showInlineError,
  tryRun,
  ZOOM_KEYS,
} from "./terminal-workspace-helpers.js";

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
interface SessionRec {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly parked: boolean;
  readonly itemId?: string;
  readonly itemUrl?: string;
  readonly lastErrorOutput?: string;
}
interface ProfileData {
  readonly fontSizePx?: number;
  readonly drawBoldTextInBrightColors?: boolean;
  readonly theme?: Record<string, string>;
  readonly fonts?: Record<string, string | null | undefined>;
}
interface WsMsg {
  readonly type?: string;
  readonly data?: string;
  readonly message?: string;
  readonly lastErrorOutput?: string;
  readonly state?: string;
}

const ZOOM_KEY = "ac_term_font_offset";

function createWorkspaceController() {
  let csrf = "";
  let profile: ProfileData | null = null;
  let harnesses: readonly { id: string; label: string; available: boolean }[] = [];
  let pluginProfiles: readonly { id: string }[] = [];
  let sessions: SessionRec[] = [];
  let activeId: string | null = null;
  let detachedId: string | null = null;
  let detachedReason = "";
  let bannerText = "";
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
  const detachIfDisconnected = () => {
    if (!hostRoot || hostRoot.isConnected) return;
    detach();
    hostRoot = null;
  };
  const reload = async () => {
    sessions = (await apiJson<{ sessions: SessionRec[] }>("/api/sessions")).sessions ?? [];
    if (hostRoot?.isConnected) render(hostRoot);
  };
  const postReload = (url: string, body: unknown, method = "POST", errBox?: HTMLElement | null) => {
    void apiJson(url, method, body, csrf)
      .then(() => {
        bannerText = "";
        document.querySelector(".ac-term-popover")?.remove();
        return reload();
      })
      .catch((e: unknown) => showInlineError(errBox ?? hostRoot, errMsg(e)));
  };

  const handleStateOrErrorFrame = (m: WsMsg) => {
    const detail = m.message || m.lastErrorOutput || (m.state ? `Session ${m.state}` : "");
    if (detail) {
      bannerText = detail;
      showInlineError(hostRoot, detail);
    }
    if (m.state !== "running") {
      void reload().catch((e: unknown) => showInlineError(hostRoot, errMsg(e)));
    }
  };

  const handleWsFrame = (xterm: XtermLike, sessionId: string, raw: string) => {
    const m = JSON.parse(raw) as WsMsg;
    if (m.type === "output" && typeof m.data === "string") {
      xterm.write(m.data);
      return;
    }
    if (m.type === "detached") {
      detach();
      detachedId = sessionId;
      detachedReason = m.message || "Detached by another tab";
      if (hostRoot?.isConnected) render(hostRoot);
      return;
    }
    if (m.type === "error" || m.type === "state") handleStateOrErrorFrame(m);
  };

  const attach = (stage: HTMLElement, session: SessionRec) => {
    detach();
    stage.replaceChildren();
    const mounted = createMountedXterm(
      stage,
      Math.max(10, Math.min(28, baseSize() + fontOffset)),
      profile,
    );
    if (!mounted) return;
    const xterm = mounted.xterm as XtermLike;
    const fit = mounted.fit;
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
    const protocols = csrf ? ["ac-terminal.v1", `ac-token.${csrf}`] : ["ac-terminal.v1"];
    const sock = new WebSocket(url, protocols);
    sock.onmessage = (ev) => tryRun(() => handleWsFrame(xterm, session.id, String(ev.data)));
    xterm.onData((data) => {
      if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: "input", data }));
    });
    [term, fitAddon, ws, resizeObs] = [xterm, fit, sock, new ResizeObserver(sendResize)];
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
      void apiJson<{ session: SessionRec }>("/api/sessions", "POST", body, csrf)
        .then((res) => {
          backdrop.remove();
          bannerText = "";
          activeId = res.session.id;
          return reload();
        })
        .catch((e: unknown) => showInlineError(form, errMsg(e)));
    };
    modal.appendChild(form);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
  };

  const buildHistoryPopover = (anchor: HTMLElement, historyItems: readonly SessionRec[]) => {
    const pop = openPopover(anchor, []);
    for (const s of historyItems) {
      const row = mk("div", "ac-term-history-row");
      row.appendChild(mk("span", "", `${s.title} (${s.state})`));
      const isRun = s.state === "running";
      const label = isRun ? "Select" : "Resume";
      row.appendChild(
        mkBtn(label, "btn btn-ghost btn-sm", () => {
          activeId = s.id;
          detachedId = null;
          pop.remove();
          if (isRun) {
            if (hostRoot?.isConnected) render(hostRoot);
          } else {
            postReload(`/api/sessions/${encodeURIComponent(s.id)}/resume`, {});
          }
        }),
      );
      pop.appendChild(row);
    }
    pop.appendChild(
      mkBtn("Clear finished", "btn btn-ghost btn-sm", () =>
        postReload("/api/sessions/cleanup", { mode: "purge-finished" }, "POST", pop),
      ),
    );
  };

  const buildToolbar = (active: SessionRec | null, historyItems: readonly SessionRec[]) => {
    const bar = mk("div", "ac-term-toolbar");
    bar.appendChild(mkBtn("+ New session", "btn btn-primary btn-sm", openNewModal));
    if (active) {
      if (active.itemId && isSafeHttpUrl(active.itemUrl)) {
        bar.appendChild(
          Object.assign(mk("a", "btn btn-ghost btn-sm", "View item"), {
            href: active.itemUrl,
            target: "_blank",
            rel: "noopener noreferrer",
          }),
        );
      }
      const id = encodeURIComponent(active.id);
      const ren = mkBtn("Rename", "btn btn-ghost btn-sm", () => {
        const inp = Object.assign(mk("input"), { value: active.title });
        const pop = openPopover(ren, [inp]);
        pop.appendChild(
          mkBtn("Save", "btn btn-primary btn-sm", () =>
            postReload(`/api/sessions/${id}`, { title: inp.value.trim() }, "PATCH", pop),
          ),
        );
      });
      const stp = mkBtn("Stop", "btn btn-ghost btn-sm", () => {
        const pop = openPopover(stp, [mk("span", "", "Stop and keep in History?")]);
        pop.appendChild(
          mkBtn("Stop session", "btn btn-danger btn-sm", () =>
            postReload(`/api/sessions/${id}/stop`, {}, "POST", pop),
          ),
        );
      });
      bar.append(ren, stp);
    }
    const hist = mkBtn(`History (${historyItems.length})`, "btn btn-ghost btn-sm", () =>
      buildHistoryPopover(hist, historyItems),
    );
    bar.appendChild(hist);
    return bar;
  };

  const renderStage = (stage: HTMLElement, active: SessionRec | null) => {
    if (active?.state === "running" && detachedId !== active.id) {
      attach(stage, active);
      return;
    }
    detach();
    if (!active) {
      stage.appendChild(mk("p", "ac-term-empty", "No active terminal sessions."));
      return;
    }
    if (active.state === "running" && detachedId === active.id) {
      stage.append(
        mk("p", "ac-term-detached-note", detachedReason || "Detached by another tab"),
        mkBtn("Reattach", "btn btn-primary", () => {
          detachedId = null;
          detachedReason = "";
          if (hostRoot?.isConnected) render(hostRoot);
        }),
      );
      return;
    }
    if (active.lastErrorOutput) {
      stage.appendChild(mk("pre", "ac-term-error-tail", active.lastErrorOutput));
    }
    const url = `/api/sessions/${encodeURIComponent(active.id)}/resume`;
    stage.appendChild(mkBtn("Resume session", "btn btn-primary", () => postReload(url, {})));
  };

  const render = (root: HTMLElement) => {
    const openTabs = sessions.filter(
      (s) => (!s.parked && s.state === "running") || s.id === activeId,
    );
    const openSet = new Set(openTabs.map((s) => s.id));
    const historyItems = sessions.filter((s) => !openSet.has(s.id));
    const active = openTabs.find((s) => s.id === activeId) ?? openTabs[0] ?? null;
    activeId = active?.id ?? null;
    const tabs = mk("div", "ac-term-tabs");
    for (const s of openTabs) {
      const cls = s.id === active?.id ? "ac-term-tab active" : "ac-term-tab";
      tabs.appendChild(
        mkBtn(s.title, cls, () => {
          activeId = s.id;
          detachedId = null;
          render(root);
        }),
      );
    }
    const stage = mk("div", "ac-term-stage");
    root.replaceChildren(buildToolbar(active, historyItems), tabs, stage);
    if (bannerText) showInlineError(root, bannerText);
    renderStage(stage, active);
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
      if (root.isConnected) render(root);
    } catch (e) {
      root.replaceChildren(mk("p", "terminal-disabled-note", errMsg(e)));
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
  return { mountSessions, mountInspectorActions, detachIfDisconnected };
}

/** Initialize and auto-mount the terminal workspace and inspector actions on SPA fragment swaps. */
export function initTerminalWorkspace(): void {
  const ctrl = createWorkspaceController();
  const mount = () => {
    ctrl.detachIfDisconnected();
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
  window.addEventListener("ac:fragment-swapped", mount);
}
