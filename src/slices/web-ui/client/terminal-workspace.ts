import { matchRepoLocationPath } from "./terminal-fs-picker.js";
import { openNewSessionModal } from "./terminal-session-modal.js";
import { createTerminalStageManager } from "./terminal-stage.js";
import { buildTerminalToolbar } from "./terminal-toolbar.js";
import {
  apiJson,
  closeActivePopover,
  describeSessionEnd,
  errMsg,
  mk,
  mkBtn,
  mountInspectorActions,
  requestNavigation,
  showInlineError,
  tryRun,
} from "./terminal-workspace-helpers.js";
import { loadAssetsAndFonts } from "./terminal-xterm.js";

type SessionRec = {
  readonly id: string;
  readonly tmuxName?: string;
  readonly title: string;
  readonly state: string;
  readonly parked: boolean;
  readonly itemId?: string;
  readonly itemUrl?: string;
  readonly lastErrorOutput?: string;
};
type ProfileData = {
  readonly fontSizePx?: number;
  readonly drawBoldTextInBrightColors?: boolean;
  readonly theme?: Record<string, string>;
  readonly fonts?: Record<string, string | null | undefined>;
};
type HarnessDescriptor = {
  readonly id: string;
  readonly label: string;
  readonly available: boolean;
  readonly supportsPluginProfiles?: boolean;
  readonly environments?: readonly { id: string; label: string; available: boolean }[];
  readonly options?: readonly {
    id: string;
    type: "toggle" | "select" | "text";
    label: string;
    placeholder?: string;
    danger?: boolean;
    choices?: readonly { value: string; label: string }[];
  }[];
};

const ZOOM_KEY = "ac_term_font_offset";
const clampFontPx = (px: number) => Math.max(10, Math.min(28, px));

function createWorkspaceController() {
  let csrf = "";
  let tmuxSocket = "ac-console";
  let profile: ProfileData | null = null;
  let harnesses: readonly HarnessDescriptor[] = [];
  let pluginProfiles: readonly { readonly id: string; readonly label?: string }[] = [];
  let sessions: SessionRec[] = [];
  let activeId: string | null = null;
  let detachedId: string | null = null;
  let detachedReason = "";
  let bannerText = "";
  let fontOffset = Number(window.localStorage.getItem(ZOOM_KEY) || "0") || 0;
  let hostRoot: HTMLElement | null = null;
  const stageMgr = createTerminalStageManager();

  const baseSize = () => Math.max(12, Math.min(18, Number(profile?.fontSizePx) || 16));
  const currentFontPx = () => clampFontPx(baseSize() + fontOffset);
  const adjustZoom = (delta: number, reset = false) => {
    const base = baseSize();
    const next = reset ? base : clampFontPx(base + fontOffset + delta);
    fontOffset = next - base;
    tryRun(() => window.localStorage.setItem(ZOOM_KEY, String(fontOffset)));
    stageMgr.setFontSize(next);
  };
  const clearDetached = () => {
    bannerText = detachedReason = "";
    detachedId = null;
  };
  const selectSession = (sid: string | null) => {
    activeId = sid;
    clearDetached();
  };
  const rerender = () => {
    if (hostRoot?.isConnected) render(hostRoot);
  };
  const parkIfDisconnected = () => {
    if (!hostRoot || hostRoot.isConnected) return;
    closeActivePopover();
    stageMgr.parkAll();
    hostRoot = null;
  };
  const reload = async () => {
    const res = await apiJson<{ tmuxSocket?: string; sessions: SessionRec[] }>("/api/sessions");
    if (res.tmuxSocket) tmuxSocket = res.tmuxSocket;
    sessions = res.sessions ?? [];
    const runningIds = new Set(sessions.filter((s) => s.state === "running").map((s) => s.id));
    stageMgr.pruneToRunning(runningIds);
    rerender();
  };
  const postReload = (
    url: string,
    body: unknown,
    method = "POST",
    errBox?: HTMLElement | null,
    disposeId?: string,
  ) => {
    void apiJson(url, method, body, csrf)
      .then(() => {
        if (disposeId) stageMgr.disposeSession(disposeId);
        bannerText = "";
        closeActivePopover();
        return reload();
      })
      .catch((e: unknown) => showInlineError(errBox ?? hostRoot, errMsg(e)));
  };

  const handleStageFrame = (sessionId: string, m: Record<string, unknown>) => {
    if (m.type === "detached") {
      stageMgr.disposeSession(sessionId);
      detachedId = sessionId;
      detachedReason = typeof m.message === "string" ? m.message : "Detached by another tab";
      rerender();
      return;
    }
    if (m.type !== "error" && m.type !== "state") return;
    const detail = describeSessionEnd(m);
    if (detail) {
      bannerText = detail;
      showInlineError(hostRoot, detail);
    }
    if (m.state !== "running") {
      stageMgr.disposeSession(sessionId);
      void reload().catch((e: unknown) => showInlineError(hostRoot, errMsg(e)));
    }
  };

  const renderStage = (stage: HTMLElement, active: SessionRec | null) => {
    if (active?.state === "running" && detachedId !== active.id) {
      stageMgr.attachOrReveal(stage, active.id, {
        fontSize: currentFontPx(),
        profile,
        csrf,
        onZoom: adjustZoom,
        onFrame: handleStageFrame,
        onClose: (sid) => {
          detachedId = sid;
          detachedReason = detachedReason || "Connection closed";
          rerender();
        },
      });
      return;
    }
    stageMgr.parkAll();
    if (!active) {
      stage.appendChild(mk("p", "ac-term-empty", "No active terminal sessions."));
      return;
    }
    if (active.state === "running") {
      stage.append(
        mk("p", "ac-term-detached-note", detachedReason || "Detached by another tab"),
        mkBtn("Reattach", "btn btn-primary", () => {
          clearDetached();
          rerender();
        }),
      );
      return;
    }
    if (active.lastErrorOutput) {
      stage.appendChild(mk("pre", "ac-term-error-tail", active.lastErrorOutput));
    }
    stage.appendChild(
      mkBtn("Resume session", "btn btn-primary", () => {
        clearDetached();
        postReload(`/api/sessions/${encodeURIComponent(active.id)}/resume`, {});
      }),
    );
  };

  const openNewModal = () =>
    openNewSessionModal({
      harnesses,
      pluginProfiles,
      csrf,
      onCreated: (sid) => {
        selectSession(sid || null);
        return reload();
      },
    });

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
          closeActivePopover();
          selectSession(s.id);
          render(root);
        }),
      );
    }
    stageMgr.parkAll();
    const stage = mk("div", "ac-term-stage");
    const toolbar = buildTerminalToolbar(active, historyItems, {
      tmuxSocket,
      csrf,
      hostRoot,
      openNewModal,
      selectSession,
      rerender,
      postReload,
    });
    root.replaceChildren(toolbar, tabs, stage);
    if (bannerText) showInlineError(root, bannerText);
    renderStage(stage, active);
  };

  const mountSessions = async (root: HTMLElement) => {
    hostRoot = root;
    try {
      const [sInfo, prof, hRes, pRes, sRes] = await Promise.all([
        apiJson<{ csrfToken?: string }>("/api/session").catch(() => ({ csrfToken: "" })),
        apiJson<ProfileData>("/api/terminal-profile"),
        apiJson<{ harnesses: HarnessDescriptor[] }>("/api/harnesses"),
        apiJson<{ profiles: typeof pluginProfiles }>("/api/plugin-profiles").catch(() => ({
          profiles: [],
        })),
        apiJson<{ tmuxSocket?: string; sessions: SessionRec[] }>("/api/sessions"),
      ]);
      csrf = sInfo.csrfToken || "";
      profile = prof;
      harnesses = hRes.harnesses ?? [];
      pluginProfiles = pRes.profiles ?? [];
      if (sRes.tmuxSocket) tmuxSocket = sRes.tmuxSocket;
      sessions = sRes.sessions ?? [];
      await loadAssetsAndFonts(prof);
      if (root.isConnected) render(root);
    } catch (e) {
      root.replaceChildren(mk("p", "terminal-disabled-note", errMsg(e)));
    }
  };

  const openInspectorLaunchModal = async (prefill: {
    readonly repo?: string;
    readonly itemId?: string;
    readonly itemTitle?: string;
    readonly itemUrl?: string;
    readonly title?: string;
    readonly initialPrompt?: string;
  }) => {
    const [sInfo, hRes, locs, pRes] = await Promise.all([
      apiJson<{ csrfToken?: string }>("/api/session").catch(() => ({ csrfToken: csrf })),
      harnesses.length > 0
        ? Promise.resolve({ harnesses })
        : apiJson<{ harnesses: HarnessDescriptor[] }>("/api/harnesses"),
      apiJson<import("./terminal-fs-picker.js").LocationsData>("/api/locations").catch(() => null),
      apiJson<{ profiles: typeof pluginProfiles }>("/api/plugin-profiles").catch(() => ({
        profiles: pluginProfiles,
      })),
    ]);
    csrf = sInfo.csrfToken || csrf;
    harnesses = hRes.harnesses ?? harnesses;
    pluginProfiles = pRes.profiles ?? pluginProfiles;
    const matchedCwd = matchRepoLocationPath(locs, prefill.repo);
    const preferredHarness = harnesses.find((h) => h.id === "claude" && h.available)?.id;
    openNewSessionModal({
      harnesses,
      pluginProfiles,
      csrf,
      ...(locs ? { locations: locs } : {}),
      prefill: {
        ...prefill,
        ...(matchedCwd ? { cwd: matchedCwd } : {}),
        ...(preferredHarness ? { harnessId: preferredHarness } : {}),
      },
      onCreated: (sid) => {
        if (sid) selectSession(sid);
        const href = prefill.repo
          ? `/?view=sessions&repo=${encodeURIComponent(prefill.repo)}`
          : "/?view=sessions";
        requestNavigation(href);
      },
    });
  };

  return {
    mountSessions,
    mountInspectorActions: (el: HTMLElement) =>
      mountInspectorActions(el, (prefill) => openInspectorLaunchModal(prefill)),
    parkIfDisconnected,
  };
}

/** Initialize and auto-mount the terminal workspace and inspector actions on SPA fragment swaps. */
export function initTerminalWorkspace(): void {
  const ctrl = createWorkspaceController();
  const mount = () => {
    ctrl.parkIfDisconnected();
    for (const [id, fn] of [
      ["sessions-workspace-root", ctrl.mountSessions],
      ["inspector-actions-root", ctrl.mountInspectorActions],
    ] as const) {
      const el = document.getElementById(id);
      if (!el || el.dataset.mounted === "1") continue;
      if (id === "sessions-workspace-root" && el.dataset.terminalEnabled === "false") continue;
      el.dataset.mounted = "1";
      void fn(el);
    }
  };
  mount();
  window.addEventListener("ac:fragment-swapped", mount);
}
