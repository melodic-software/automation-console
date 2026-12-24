import { isFrozenMotion, makeBtn, makeEl } from "./overlays.js";

const STORAGE_KEY = "automation-console.prefs";
const PREF_VALUES = Object.freeze({
  theme: new Set(["auto", "dark", "light"]),
  accent: new Set(["emerald", "cyan", "violet", "amber", "slate"]),
  signals: new Set(["semantic", "monochrome"]),
  density: new Set(["compact", "comfortable", "spacious"]),
  size: new Set(["10", "12", "15", "24", "25", "50", "100"]),
});

const DEFAULT_PREFS = Object.freeze({
  theme: "auto",
  accent: "emerald",
  signals: "semantic",
  density: "comfortable",
  size: "24",
  hiddenWidgets: [],
  widgetOrder: [],
  savedPresets: [],
});

let prefsHooks = {};
let currentPrefs = { ...DEFAULT_PREFS, hiddenWidgets: [], widgetOrder: [], savedPresets: [] };

function pickAllowed(value, allowed, fallback) {
  return typeof value === "string" && allowed.has(value) ? value : fallback;
}

function normalizeStringList(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((v) => typeof v === "string" && v.trim() !== ""))];
}

const SAFE_RELATIVE_HREF_RE = /^\/(?![/\\])[\x21-\x7e]*$/u;

function isSafeRelativeHref(href) {
  if (typeof href !== "string" || !SAFE_RELATIVE_HREF_RE.test(href)) return false;
  const origin = typeof window === "undefined" ? undefined : window.location?.origin;
  if (!origin) return true;
  try {
    return new URL(href, origin).origin === origin;
  } catch {
    return false;
  }
}

function resolveCurrentHub() {
  const activeLink = document.querySelector('#topics a[aria-current="page"]');
  const fromNav = activeLink?.getAttribute("data-hub");
  if (fromNav) return fromNav;
  return new URLSearchParams(window.location.search).get("view") ?? "needs-you";
}

function normalizePresets(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (p) =>
        p && typeof p === "object" && typeof p.label === "string" && isSafeRelativeHref(p.href),
    )
    .slice(0, 24)
    .map((p) => ({
      label: p.label.trim().slice(0, 48),
      href: p.href,
      hub: typeof p.hub === "string" ? p.hub.trim() : "",
    }));
}

function readStoredPrefs() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeStoredPrefs(prefs) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    void 0;
  }
}

function readUrlOverrides() {
  const params = new URLSearchParams(window.location.search);
  const densityRaw = params.get("density") ?? params.get("spacing");
  const densityMap = { regular: "comfortable", relaxed: "spacious" };
  const mappedDensity = densityRaw ? (densityMap[densityRaw] ?? densityRaw) : null;
  const signalsRaw = params.get("signals");
  const mappedSignals = signalsRaw === "palette" ? "monochrome" : signalsRaw;
  return {
    theme: params.get("theme"),
    accent: params.get("accent"),
    signals: mappedSignals,
    density: mappedDensity,
    size: params.get("size"),
  };
}

function applyDataset(prefs) {
  const root = document.documentElement;
  root.dataset.theme = prefs.theme;
  root.dataset.accent = prefs.accent;
  root.dataset.signals = prefs.signals;
  root.dataset.density = prefs.density;
}

export function resolveEffectiveTheme(theme) {
  if (theme === "light" || theme === "dark") return theme;
  const light =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: light)").matches;
  return light ? "light" : "dark";
}

function syncControls(prefs) {
  for (const el of document.querySelectorAll("[data-pref-key]")) {
    const key = el.getAttribute("data-pref-key");
    if (!key || !(key in prefs)) continue;
    const val = String(prefs[key]);
    if (el instanceof HTMLSelectElement) {
      el.value = val;
    } else {
      const btnVal = el.getAttribute("data-pref-value");
      const active = btnVal === val;
      el.setAttribute("aria-pressed", String(active));
      el.classList.toggle("is-active", active);
    }
  }
  const railLabel =
    typeof document.getElementById === "function"
      ? document.getElementById("rail-theme-label")
      : null;
  if (railLabel) {
    railLabel.textContent =
      resolveEffectiveTheme(prefs.theme) === "light" ? "Obsidian theme" : "Daylight theme";
  }
}

export function syncPrefControls() {
  syncControls(currentPrefs);
}

function captureWidgetTops(widgets, animateFlip) {
  const tops = new Map();
  if (!animateFlip || isFrozenMotion()) return tops;
  for (const w of widgets) tops.set(w, w.getBoundingClientRect().top);
  return tops;
}

function animateWidgetFlip(beforeTops) {
  for (const [node, prevTop] of beforeTops) {
    if (node.hidden || typeof node.animate !== "function") continue;
    const deltaY = prevTop - node.getBoundingClientRect().top;
    if (Math.abs(deltaY) < 1) continue;
    node.animate([{ transform: `translateY(${deltaY}px)` }, { transform: "translateY(0)" }], {
      duration: 200,
      easing: "cubic-bezier(0.16, 1, 0.3, 1)",
    });
  }
}

function syncWidgetToggles(hiddenSet) {
  for (const cb of document.querySelectorAll("[data-widget-toggle]")) {
    const checked = !hiddenSet.has(cb.getAttribute("data-widget-toggle") ?? "");
    if (cb instanceof HTMLInputElement) cb.checked = checked;
    else cb.setAttribute("aria-checked", String(checked));
  }
}

export function applyOverviewWidgetPrefs(root = document, animateFlip = false) {
  const container = root.querySelector("[data-overview-widgets]");
  if (!container) return;
  const hiddenSet = new Set(currentPrefs.hiddenWidgets);
  const widgets = [...container.querySelectorAll("[data-widget-id]")].filter(
    (el) => el instanceof HTMLElement,
  );
  const beforeTops = captureWidgetTops(widgets, animateFlip);

  const byId = new Map(widgets.map((w) => [w.getAttribute("data-widget-id"), w]));
  for (const id of currentPrefs.widgetOrder) {
    const node = byId.get(id);
    if (node) container.appendChild(node);
  }
  for (const w of widgets) {
    w.hidden = hiddenSet.has(w.getAttribute("data-widget-id") ?? "");
  }
  syncWidgetToggles(hiddenSet);
  animateWidgetFlip(beforeTops);
}

function removePresetWithUndo(globalIndex) {
  const removed = currentPrefs.savedPresets[globalIndex];
  if (!removed) return;
  currentPrefs.savedPresets = currentPrefs.savedPresets.filter((_, idx) => idx !== globalIndex);
  writeStoredPrefs(currentPrefs);
  renderPresetList();
  prefsHooks.showToast?.(`Removed preset "${removed.label}".`, "info", {
    durationMs: 8500,
    action: {
      label: "Undo",
      onClick: () => {
        const next = [...currentPrefs.savedPresets];
        next.splice(Math.min(globalIndex, next.length), 0, removed);
        currentPrefs.savedPresets = next.slice(-24);
        writeStoredPrefs(currentPrefs);
        renderPresetList();
      },
    },
  });
}

function renderPresetList() {
  const hub = resolveCurrentHub();
  for (const list of document.querySelectorAll("[data-preset-list]")) {
    list.replaceChildren();
    const scoped = currentPrefs.savedPresets
      .map((preset, index) => ({ preset, index }))
      .filter(({ preset }) => !preset.hub || preset.hub === hub);
    if (scoped.length === 0) {
      list.appendChild(makeEl("span", "note", "No saved presets for this view."));
      continue;
    }
    for (const { preset, index } of scoped) {
      const chip = makeEl("span", "preset-chip");
      const link = Object.assign(makeEl("a", "", preset.label), { href: preset.href });
      const del = makeBtn("×", "btn btn-ghost btn-sm", {
        "aria-label": `Remove preset ${preset.label}`,
      });
      del.addEventListener("click", () => removePresetWithUndo(index));
      chip.append(link, del);
      list.appendChild(chip);
    }
  }
}

function syncCustomizeWidgetRows(order) {
  const popover = document.querySelector("#customize-popover");
  if (!popover) return;
  const rows = [...popover.querySelectorAll("[data-widget-toggle]")]
    .map((input) => ({
      id: input.getAttribute("data-widget-toggle") ?? "",
      row: input.closest(".between"),
    }))
    .filter((entry) => entry.id && entry.row);
  const parent = rows[0]?.row?.parentElement;
  if (!parent) return;
  const byId = new Map(rows.map((entry) => [entry.id, entry.row]));
  const placed = new Set();
  for (const id of order) {
    const row = byId.get(id);
    if (!row || placed.has(id)) continue;
    parent.appendChild(row);
    placed.add(id);
  }
  for (const entry of rows) {
    if (!placed.has(entry.id)) parent.appendChild(entry.row);
  }
}

function mergeWidgetOrder(savedOrder, domIds) {
  const seen = new Set();
  const out = [];
  for (const id of [...savedOrder, ...domIds]) {
    if (!id || seen.has(id) || !domIds.includes(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function moveWidget(id, delta) {
  const container = document.querySelector("[data-overview-widgets]");
  const domIds = container
    ? [...container.querySelectorAll("[data-widget-id]")].map(
        (w) => w.getAttribute("data-widget-id") ?? "",
      )
    : [...document.querySelectorAll("#customize-popover [data-widget-toggle]")].map(
        (w) => w.getAttribute("data-widget-toggle") ?? "",
      );
  const order = container ? domIds : mergeWidgetOrder(currentPrefs.widgetOrder, domIds);
  const idx = order.indexOf(id);
  const next = idx + delta;
  if (idx < 0 || next < 0 || next >= order.length) return;
  [order[idx], order[next]] = [order[next], order[idx]];
  currentPrefs.widgetOrder = order;
  writeStoredPrefs(currentPrefs);
  syncCustomizeWidgetRows(order);
  if (container) applyOverviewWidgetPrefs(document, true);
}

export function updatePref(key, value) {
  if (!Object.hasOwn(PREF_VALUES, key)) return;
  currentPrefs = {
    ...currentPrefs,
    [key]: pickAllowed(value, PREF_VALUES[key], currentPrefs[key]),
  };
  writeStoredPrefs(currentPrefs);
  applyDataset(currentPrefs);
  syncControls(currentPrefs);
}

function saveCurrentPreset(triggerBtn) {
  const scope = triggerBtn.closest(".preset-popover") ?? document;
  const labelInput = scope.querySelector("[data-preset-label]");
  const label =
    labelInput instanceof HTMLInputElement && labelInput.value.trim()
      ? labelInput.value.trim().slice(0, 48)
      : document.title.split("·")[0]?.trim() || "Saved view";
  const href = `${window.location.pathname}${window.location.search}`;
  const hub = resolveCurrentHub();
  currentPrefs.savedPresets = [...currentPrefs.savedPresets.slice(-23), { label, href, hub }];
  writeStoredPrefs(currentPrefs);
  if (labelInput instanceof HTMLInputElement) labelInput.value = "";
  renderPresetList();
  prefsHooks.showToast?.(`Saved preset "${label}".`, "ok");
}

function handleCustomizeClick(ev) {
  const target = ev.target instanceof Element ? ev.target : null;
  if (!target) return;
  const prefBtn = target.closest("button[data-pref-key]");
  if (prefBtn) {
    updatePref(prefBtn.getAttribute("data-pref-key"), prefBtn.getAttribute("data-pref-value"));
    return;
  }
  const moveBtn = target.closest("button[data-widget-move]");
  if (moveBtn) {
    const id = moveBtn.getAttribute("data-widget-id") ?? "";
    const dir = moveBtn.getAttribute("data-widget-move") === "up" ? -1 : 1;
    moveWidget(id, dir);
    return;
  }
  const saveBtn = target.closest("button[data-save-preset]");
  if (saveBtn) saveCurrentPreset(saveBtn);
}

function handleCustomizeChange(ev) {
  const target = ev.target;
  if (target instanceof HTMLSelectElement && target.hasAttribute("data-pref-key")) {
    updatePref(target.getAttribute("data-pref-key"), target.value);
    return;
  }
  if (target instanceof HTMLInputElement && target.hasAttribute("data-widget-toggle")) {
    const id = target.getAttribute("data-widget-toggle") ?? "";
    const set = new Set(currentPrefs.hiddenWidgets);
    if (target.checked) set.delete(id);
    else set.add(id);
    currentPrefs.hiddenWidgets = [...set];
    writeStoredPrefs(currentPrefs);
    applyOverviewWidgetPrefs(document, false);
  }
}

export function initPrefs(hooks = {}) {
  prefsHooks = hooks;
  const stored = readStoredPrefs();
  const overrides = readUrlOverrides();
  const scalarPrefs = Object.fromEntries(
    Object.entries(PREF_VALUES).map(([key, allowed]) => [
      key,
      pickAllowed(overrides[key] ?? stored[key], allowed, DEFAULT_PREFS[key]),
    ]),
  );
  currentPrefs = {
    ...DEFAULT_PREFS,
    ...scalarPrefs,
    hiddenWidgets: normalizeStringList(stored.hiddenWidgets),
    widgetOrder: normalizeStringList(stored.widgetOrder),
    savedPresets: normalizePresets(stored.savedPresets),
  };
  applyDataset(currentPrefs);
  syncControls(currentPrefs);
  syncCustomizeWidgetRows(currentPrefs.widgetOrder);
  applyOverviewWidgetPrefs(document, false);
  renderPresetList();
  document.addEventListener("click", handleCustomizeClick);
  document.addEventListener("change", handleCustomizeChange);
  window.addEventListener("ac:fragment-swapped", (ev) => {
    const hub = ev instanceof CustomEvent ? ev.detail?.hub : "";
    if (!hub || hub === "overview") applyOverviewWidgetPrefs(document, false);
    renderPresetList();
  });
}
