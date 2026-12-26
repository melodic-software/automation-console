import { mk, mkBtn } from "./terminal-workspace-helpers.js";

/** @param {string} rawUrl */
function isSafeHttpUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username !== "" || parsed.password !== "") return false;
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * @param {{
 *   iframe: HTMLIFrameElement;
 *   emptyBox: HTMLElement;
 *   emptyTitle: HTMLElement;
 *   emptyHint: HTMLElement;
 *   newTabLink: HTMLAnchorElement;
 * }} refs
 * @param {string} url
 * @param {boolean} canEmbed
 */
function syncStageFrame(refs, url, canEmbed) {
  if (canEmbed) {
    if (refs.iframe.getAttribute("src") !== url) refs.iframe.src = url;
    refs.iframe.hidden = false;
    refs.emptyBox.hidden = true;
  } else {
    refs.iframe.removeAttribute("src");
    refs.iframe.hidden = true;
    refs.emptyBox.hidden = false;
    refs.emptyTitle.textContent = url
      ? "External preview opens in a new tab"
      : "No live preview URL detected";
    refs.emptyHint.textContent = url
      ? "This preview link is unverified or outside the embedded frame allowlist. Confirm the host and use Sign in / Open in New Tab."
      : "Deploy a hosted or local preview to inspect it live here.";
  }
  if (url) {
    refs.newTabLink.href = url;
    refs.newTabLink.hidden = false;
  } else {
    refs.newTabLink.removeAttribute("href");
    refs.newTabLink.hidden = true;
  }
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
const CANVAS_WIDTH = 1000;
const CANVAS_HEIGHT = 600;

/** @param {CanvasRenderingContext2D} g @param {readonly { readonly points: readonly { x: number; y: number }[] }[]} strokes */
function paintStrokes(g, strokes) {
  g.lineWidth = 3;
  g.lineCap = "round";
  g.lineJoin = "round";
  g.strokeStyle = "#f97316";
  for (const stroke of strokes) {
    const first = stroke.points[0];
    if (!first || stroke.points.length < 2) continue;
    g.beginPath();
    g.moveTo((first.x / 100) * CANVAS_WIDTH, (first.y / 100) * CANVAS_HEIGHT);
    for (let i = 1; i < stroke.points.length; i += 1) {
      const pt = stroke.points[i];
      if (!pt) continue;
      g.lineTo((pt.x / 100) * CANVAS_WIDTH, (pt.y / 100) * CANVAS_HEIGHT);
    }
    g.stroke();
  }
}

/** @param {CanvasRenderingContext2D} g @param {readonly { x: number; y: number; n: number }[]} pins */
function paintPins(g, pins) {
  g.font = "bold 16px sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  for (const pin of pins) {
    const px = (pin.x / 100) * CANVAS_WIDTH;
    const py = (pin.y / 100) * CANVAS_HEIGHT;
    g.beginPath();
    g.arc(px, py, 16, 0, Math.PI * 2);
    g.fillStyle = "#10b981";
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = "#0b1120";
    g.stroke();
    g.fillStyle = "#0b1120";
    g.fillText(String(pin.n), px, py);
  }
}

/** @param {HTMLCanvasElement} canvas @param {PointerEvent} ev */
function toPercentPoint(canvas, ev) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return { x: 50, y: 50 };
  const x = Math.max(0, Math.min(100, Math.round(((ev.clientX - rect.left) / rect.width) * 100)));
  const y = Math.max(0, Math.min(100, Math.round(((ev.clientY - rect.top) / rect.height) * 100)));
  return { x, y };
}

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
  let viewport = "fit";
  let mode = "interact";
  let currentUrl = "";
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
  emptyBox.append(emptyTitle, emptyHint);

  const canvas = /** @type {HTMLCanvasElement} */ (mk("canvas", "proto-canvas"));
  canvas.width = CANVAS_WIDTH;
  canvas.height = CANVAS_HEIGHT;
  canvas.dataset.mode = mode;
  canvas.setAttribute("aria-label", "Transparent prototype annotation canvas");
  viewportBox.append(iframe, emptyBox, canvas);

  const pinChips = mk("div", "chip-group");
  const statusEl = mk("span", "muted", "Interact mode · 0 pins · 0 strokes");
  statusEl.setAttribute("role", "status");

  const redraw = () => {
    const g = canvas.getContext?.("2d");
    if (g) {
      g.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      paintStrokes(g, strokes);
      paintPins(g, pins);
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
    const pt = toPercentPoint(canvas, ev);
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
    activeStroke.points.push(toPercentPoint(canvas, ev));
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
  const fsBtn = mkBtn("Fullscreen", "btn btn-ghost btn-sm", () => {
    const isFs = shell.dataset.fullscreen === "true";
    shell.dataset.fullscreen = String(!isFs);
    fsBtn.textContent = isFs ? "Fullscreen" : "Exit fullscreen";
  });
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

  const setUrl = (/** @type {string} */ url, /** @type {boolean} */ embeddable = false) => {
    currentUrl = url || "";
    const canEmbed = Boolean(embeddable) && isSafeHttpUrl(currentUrl);
    syncStageFrame({ iframe, emptyBox, emptyTitle, emptyHint, newTabLink }, currentUrl, canEmbed);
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
