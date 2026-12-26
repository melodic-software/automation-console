import {
  paintStagePins,
  paintStageStrokes,
  syncStageCanvasSize,
  toStagePercentPoint,
} from "./prototype-preview-live.js";
import { mk, mkBtn } from "./terminal-workspace-helpers.js";

/** @param {string} rawUrl */
function isSafeHttpUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username !== "" || parsed.password !== "") return false;
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const selfOrigin = globalThis.window?.location?.origin;
    if (selfOrigin && parsed.origin === selfOrigin) return false;
    return true;
  } catch {
    return false;
  }
}

/** @param {string} url @param {boolean} needsClick */
function describeEmptyStage(url, needsClick) {
  if (needsClick) {
    return {
      title: "Confirm local preview before loading",
      hint: `Click Load local preview to frame ${url} on this machine.`,
    };
  }
  if (url) {
    return {
      title: "External preview opens in a new tab",
      hint: "This preview link is unverified or outside the embedded frame allowlist. Confirm the host and use Sign in / Open in New Tab.",
    };
  }
  return {
    title: "No live preview URL detected",
    hint: "Deploy a hosted or local preview to inspect it live here.",
  };
}

/**
 * @param {{
 *   iframe: HTMLIFrameElement;
 *   emptyBox: HTMLElement;
 *   emptyTitle: HTMLElement;
 *   emptyHint: HTMLElement;
 *   loadLocalBtn: HTMLButtonElement;
 *   newTabLink: HTMLAnchorElement;
 * }} refs
 * @param {{ url: string; canEmbed: boolean; awaitClick: boolean }} state
 */
function syncStageFrame(refs, state) {
  const { url, canEmbed, awaitClick } = state;
  const needsClick = canEmbed && awaitClick;
  if (canEmbed && !awaitClick) {
    if (refs.iframe.getAttribute("src") !== url) refs.iframe.src = url;
    refs.iframe.hidden = false;
    refs.emptyBox.hidden = true;
    refs.loadLocalBtn.hidden = true;
  } else {
    const copy = describeEmptyStage(url, needsClick);
    refs.iframe.removeAttribute("src");
    refs.iframe.hidden = true;
    refs.emptyBox.hidden = false;
    refs.loadLocalBtn.hidden = !needsClick;
    refs.emptyTitle.textContent = copy.title;
    refs.emptyHint.textContent = copy.hint;
  }
  refs.newTabLink.hidden = !url;
  if (url) refs.newTabLink.href = url;
  else refs.newTabLink.removeAttribute("href");
}

const VIEWPORT_PRESETS = Object.freeze([
  { id: "fit", label: "Fit" },
  { id: "desktop", label: "Desktop" },
  { id: "mobile", label: "Mobile 390px" },
]);
const INTERACTION_MODES = Object.freeze([
  { id: "interact", label: "Interact" },
  { id: "pin", label: "Drop Pin" },
  { id: "draw", label: "Draw" },
]);
const IFRAME_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups";

/**
 * @param {readonly { id: string; label: string }[]} items
 * @param {string} ariaLabel
 * @param {() => string} getActive
 * @param {(id: string) => void} onSelect
 */
function buildSegmentedGroup(items, ariaLabel, getActive, onSelect) {
  const bar = mk("div", "segmented");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", ariaLabel);
  /** @type {HTMLButtonElement[]} */
  const buttons = [];
  const sync = () => {
    const active = getActive();
    for (const btn of buttons)
      btn.setAttribute("aria-pressed", String(btn.dataset.choice === active));
  };
  for (const item of items) {
    const btn = mkBtn(item.label, "seg-btn", () => {
      onSelect(item.id);
      sync();
    });
    btn.dataset.choice = item.id;
    buttons.push(btn);
    bar.appendChild(btn);
  }
  sync();
  return { bar, sync };
}

/**
 * Create a live embedded prototype stage with sandboxed `<iframe>`, viewport/layout/fullscreen
 * controls, Access new-tab fallback, and transparent `<canvas>` draw + pin overlay.
 * @param {{ readonly onToggleLayout: () => "split" | "stacked" }} opts
 */
export function createPrototypeStage(opts) {
  const shell = mk("div", "proto-stage-shell");
  shell.dataset.fullscreen = "false";
  shell.tabIndex = -1;
  let viewport = "fit";
  let mode = "interact";
  let currentUrl = "";
  let currentEmbeddable = false;
  let drawing = false;
  /** @type {Array<{ x: number; y: number; n: number }>} */
  const pins = [];
  /** @type {Array<{ readonly points: Array<{ x: number; y: number }> }>} */
  const strokes = [];
  /** @type {Array<{ kind: "pin"; ref: { x: number; y: number; n: number } } | { kind: "stroke"; ref: { readonly points: Array<{ x: number; y: number }> } }>} */
  const history = [];
  let nextPinNumber = 1;

  const viewportBox = mk("div", "proto-stage-viewport");
  viewportBox.dataset.viewport = viewport;

  const iframe = /** @type {HTMLIFrameElement} */ (mk("iframe", "proto-iframe"));
  iframe.setAttribute("sandbox", IFRAME_SANDBOX);
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("loading", "lazy");
  iframe.title = "Live prototype preview stage";
  iframe.hidden = true;

  const emptyBox = mk("div", "proto-stage-empty");
  const emptyTitle = mk("strong", "", "No live embeddable preview URL");
  const emptyHint = mk(
    "span",
    "muted",
    "Select a hosted or local preview URL, or open an external preview in a new tab.",
  );
  const loadLocalBtn = mkBtn("Load local preview", "btn btn-primary btn-sm", () => {
    syncStageFrame(
      { iframe, emptyBox, emptyTitle, emptyHint, loadLocalBtn, newTabLink },
      { url: currentUrl, canEmbed: currentEmbeddable, awaitClick: false },
    );
  });
  loadLocalBtn.hidden = true;
  emptyBox.append(emptyTitle, emptyHint, loadLocalBtn);

  const canvas = /** @type {HTMLCanvasElement} */ (mk("canvas", "proto-canvas"));
  canvas.dataset.mode = mode;
  canvas.setAttribute("aria-label", "Transparent prototype annotation canvas");
  viewportBox.append(iframe, emptyBox, canvas);

  const pinChips = mk("div", "chip-group");
  const statusEl = mk("span", "muted", "Interact mode · 0 pins · 0 strokes");
  statusEl.setAttribute("role", "status");

  const redraw = () => {
    const dim = syncStageCanvasSize(canvas, viewportBox);
    const g = canvas.getContext?.("2d");
    if (g) {
      g.clearRect(0, 0, dim.w, dim.h);
      paintStageStrokes(g, strokes, dim);
      paintStagePins(g, pins, dim);
    }
    pinChips.replaceChildren();
    for (const pin of pins) {
      pinChips.appendChild(
        mkBtn(`Pin #${pin.n} (${pin.x}%, ${pin.y}%) ×`, "chip", () => {
          const idx = pins.indexOf(pin);
          if (idx >= 0) pins.splice(idx, 1);
          const hIdx = history.findIndex((h) => h.kind === "pin" && h.ref === pin);
          if (hIdx >= 0) history.splice(hIdx, 1);
          redraw();
        }),
      );
    }
    const modeLabel = INTERACTION_MODES.find((m) => m.id === mode)?.label ?? mode;
    statusEl.textContent = `${modeLabel} mode · ${pins.length} pin(s) · ${strokes.length} stroke(s)`;
  };

  canvas.addEventListener("pointerdown", (ev) => {
    if (mode === "interact") return;
    const pt = toStagePercentPoint(canvas, ev);
    if (mode === "pin") {
      const pin = { x: pt.x, y: pt.y, n: nextPinNumber };
      nextPinNumber += 1;
      pins.push(pin);
      history.push({ kind: "pin", ref: pin });
      redraw();
      return;
    }
    drawing = true;
    canvas.setPointerCapture?.(ev.pointerId);
    const stroke = { points: [pt] };
    strokes.push(stroke);
    history.push({ kind: "stroke", ref: stroke });
    redraw();
  });
  canvas.addEventListener("pointermove", (ev) => {
    if (!drawing || mode !== "draw") return;
    const activeStroke = strokes.at(-1);
    if (!activeStroke) return;
    activeStroke.points.push(toStagePercentPoint(canvas, ev));
    redraw();
  });
  const endDraw = () => {
    drawing = false;
  };
  canvas.addEventListener("pointerup", endDraw);
  canvas.addEventListener("pointercancel", endDraw);

  const newTabLink = /** @type {HTMLAnchorElement} */ (
    mk("a", "btn btn-ghost btn-sm", "Sign in / Open in New Tab")
  );
  newTabLink.target = "_blank";
  newTabLink.rel = "noopener noreferrer";
  newTabLink.hidden = true;

  const vpGroup = buildSegmentedGroup(
    VIEWPORT_PRESETS,
    "Preview viewport preset",
    () => viewport,
    (next) => {
      viewport = next;
      viewportBox.dataset.viewport = viewport;
    },
  );
  const modeGroup = buildSegmentedGroup(
    INTERACTION_MODES,
    "Preview canvas interaction mode",
    () => mode,
    (next) => {
      mode = next;
      canvas.dataset.mode = mode;
      redraw();
    },
  );

  const layoutBtn = mkBtn("Layout: Stacked", "btn btn-ghost btn-sm", () => {
    const next = opts.onToggleLayout();
    layoutBtn.textContent = next === "split" ? "Layout: Split" : "Layout: Stacked";
  });
  const setFullscreen = (/** @type {boolean} */ next) => {
    shell.dataset.fullscreen = String(next);
    fsBtn.textContent = next ? "Exit fullscreen" : "Fullscreen";
    if (next) shell.focus?.();
    redraw();
  };
  const fsBtn = mkBtn("Fullscreen", "btn btn-ghost btn-sm", () => {
    setFullscreen(shell.dataset.fullscreen !== "true");
  });
  shell.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && shell.dataset.fullscreen === "true") {
      ev.preventDefault();
      ev.stopPropagation?.();
      setFullscreen(false);
    }
  });
  if (typeof globalThis.ResizeObserver === "function") {
    new globalThis.ResizeObserver(() => redraw()).observe(viewportBox);
  }
  const undoBtn = mkBtn("Undo", "btn btn-ghost btn-sm", () => {
    const last = history.pop();
    if (!last) return;
    if (last.kind === "pin") {
      const idx = pins.indexOf(last.ref);
      if (idx >= 0) pins.splice(idx, 1);
    } else {
      const idx = strokes.indexOf(last.ref);
      if (idx >= 0) strokes.splice(idx, 1);
    }
    redraw();
  });
  const clearBtn = mkBtn("Clear", "btn btn-ghost btn-sm", () => {
    pins.length = 0;
    strokes.length = 0;
    history.length = 0;
    nextPinNumber = 1;
    redraw();
  });

  const topBar = mk("div", "proto-toolbar");
  const rightTools = mk("div", "flex-row");
  rightTools.append(layoutBtn, fsBtn, newTabLink);
  topBar.append(vpGroup.bar, modeGroup.bar, rightTools);

  const pinControls = mk("div", "proto-pin-grid");
  const xInput = Object.assign(mk("input", "field-input"), {
    type: "number",
    min: "0",
    max: "100",
    value: "50",
  });
  const xLbl = mk("label", "");
  xLbl.append(mk("span", "", "Pin X (%)"), xInput);
  const yInput = Object.assign(mk("input", "field-input"), {
    type: "number",
    min: "0",
    max: "100",
    value: "50",
  });
  const yLbl = mk("label", "");
  yLbl.append(mk("span", "", "Pin Y (%)"), yInput);
  const parsePinCoord = (/** @type {string} */ raw) => {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed) return 50;
    const n = Number(trimmed);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 50;
  };
  const addPinBtn = mkBtn("Add pin", "btn btn-secondary btn-sm", () => {
    const x = parsePinCoord(xInput.value);
    const y = parsePinCoord(yInput.value);
    const pin = { x, y, n: nextPinNumber };
    nextPinNumber += 1;
    pins.push(pin);
    history.push({ kind: "pin", ref: pin });
    redraw();
  });
  pinControls.append(xLbl, yLbl, addPinBtn, undoBtn, clearBtn);

  const setUrl = (
    /** @type {string} */ url,
    /** @type {boolean} */ embeddable = false,
    /** @type {boolean} */ requireClick = false,
  ) => {
    currentUrl = url || "";
    currentEmbeddable = Boolean(embeddable) && isSafeHttpUrl(currentUrl);
    syncStageFrame(
      { iframe, emptyBox, emptyTitle, emptyHint, loadLocalBtn, newTabLink },
      { url: currentUrl, canEmbed: currentEmbeddable, awaitClick: Boolean(requireClick) },
    );
  };

  redraw();
  shell.append(topBar, viewportBox, statusEl, pinChips, pinControls);
  return {
    el: shell,
    setUrl,
    getPins: () => [...pins],
    getStrokeCount: () => strokes.length,
    resetAnnotations: () => {
      pins.length = 0;
      strokes.length = 0;
      history.length = 0;
      nextPinNumber = 1;
      redraw();
    },
  };
}
