const STORAGE_KEY = "automation-console.prefs";
const VALID_THEMES = new Set(["auto", "dark", "light"]);
const VALID_ACCENTS = new Set(["emerald", "cyan", "violet", "amber", "slate"]);
const VALID_SIGNALS = new Set(["semantic", "monochrome"]);
const VALID_DENSITIES = new Set(["compact", "comfortable", "spacious"]);
const VALID_SIZES = new Set(["12", "24", "50", "100"]);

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

function normalizePresets(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (p) =>
        p && typeof p === "object" && typeof p.label === "string" && isSafeRelativeHref(p.href),
    )
    .slice(0, 12)
    .map((p) => ({ label: p.label.trim().slice(0, 48), href: p.href }));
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

function syncControls(prefs) {
  for (const el of document.querySelectorAll("[data-pref-key]")) {
    const key = el.getAttribute("data-pref-key");
    if (!key || !(key in prefs)) continue;
    const val = String(prefs[key]);
    if (el.tagName === "SELECT") {
      el.value = val;
    } else {
      const btnVal = el.getAttribute("data-pref-value");
      const active = btnVal === val;
      el.setAttribute("aria-pressed", String(active));
      el.classList.toggle("is-active", active);
    }
  }
}

export function applyOverviewWidgetPrefs(root = document) {
  const container = root.querySelector("[data-overview-widgets]");
  if (!container) return;
  const hiddenSet = new Set(currentPrefs.hiddenWidgets);
  const widgets = [...container.querySelectorAll("[data-widget-id]")];
  const byId = new Map(widgets.map((w) => [w.getAttribute("data-widget-id"), w]));

  for (const id of currentPrefs.widgetOrder) {
    const node = byId.get(id);
    if (node) container.appendChild(node);
  }
  for (const w of widgets) {
    const id = w.getAttribute("data-widget-id") ?? "";
    w.hidden = hiddenSet.has(id);
  }
  for (const cb of document.querySelectorAll("[data-widget-toggle]")) {
    const id = cb.getAttribute("data-widget-toggle") ?? "";
    if (cb instanceof HTMLInputElement) cb.checked = !hiddenSet.has(id);
  }
}

function renderPresetList() {
  const list = document.querySelector("[data-preset-list]");
  if (!list) return;
  list.replaceChildren();
  if (currentPrefs.savedPresets.length === 0) {
    const empty = document.createElement("span");
    empty.className = "note";
    empty.textContent = "No saved presets yet.";
    list.appendChild(empty);
    return;
  }
  for (let i = 0; i < currentPrefs.savedPresets.length; i += 1) {
    const preset = currentPrefs.savedPresets[i];
    const chip = document.createElement("span");
    chip.className = "preset-chip";
    const link = document.createElement("a");
    link.href = preset.href;
    link.textContent = preset.label;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn-ghost";
    del.setAttribute("aria-label", `Remove preset ${preset.label}`);
    del.textContent = "x";
    del.addEventListener("click", () => {
      currentPrefs.savedPresets = currentPrefs.savedPresets.filter((_, idx) => idx !== i);
      writeStoredPrefs(currentPrefs);
      renderPresetList();
    });
    chip.append(link, del);
    list.appendChild(chip);
  }
}

function moveWidget(id, delta) {
  const container = document.querySelector("[data-overview-widgets]");
  if (!container) return;
  const order = [...container.querySelectorAll("[data-widget-id]")].map(
    (w) => w.getAttribute("data-widget-id") ?? "",
  );
  const idx = order.indexOf(id);
  const next = idx + delta;
  if (idx < 0 || next < 0 || next >= order.length) return;
  [order[idx], order[next]] = [order[next], order[idx]];
  currentPrefs.widgetOrder = order;
  writeStoredPrefs(currentPrefs);
  applyOverviewWidgetPrefs(document);
}

export function getPrefs() {
  return { ...currentPrefs };
}

export function updatePref(key, value) {
  const next = { ...currentPrefs };
  if (key === "theme") next.theme = pickAllowed(value, VALID_THEMES, next.theme);
  else if (key === "accent") next.accent = pickAllowed(value, VALID_ACCENTS, next.accent);
  else if (key === "signals") next.signals = pickAllowed(value, VALID_SIGNALS, next.signals);
  else if (key === "density") next.density = pickAllowed(value, VALID_DENSITIES, next.density);
  else if (key === "size") next.size = pickAllowed(value, VALID_SIZES, next.size);
  else return;
  currentPrefs = next;
  writeStoredPrefs(currentPrefs);
  applyDataset(currentPrefs);
  syncControls(currentPrefs);
}

function saveCurrentPreset() {
  const labelInput = document.querySelector("[data-preset-label]");
  const label =
    labelInput instanceof HTMLInputElement && labelInput.value.trim()
      ? labelInput.value.trim().slice(0, 48)
      : document.title.split("·")[0]?.trim() || "Saved view";
  const href = `${window.location.pathname}${window.location.search}`;
  currentPrefs.savedPresets = [...currentPrefs.savedPresets.slice(-11), { label, href }];
  writeStoredPrefs(currentPrefs);
  if (labelInput instanceof HTMLInputElement) labelInput.value = "";
  renderPresetList();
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
  if (target.closest("button[data-save-preset]")) {
    saveCurrentPreset();
  }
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
    applyOverviewWidgetPrefs(document);
  }
}

function bindCustomizeListeners() {
  document.addEventListener("click", handleCustomizeClick);
  document.addEventListener("change", handleCustomizeChange);
  window.addEventListener("ac:fragment-swapped", (ev) => {
    const hub = ev instanceof CustomEvent ? ev.detail?.hub : "";
    if (!hub || hub === "overview") applyOverviewWidgetPrefs(document);
    renderPresetList();
  });
}

export function initPrefs() {
  const stored = readStoredPrefs();
  const overrides = readUrlOverrides();
  currentPrefs = {
    theme: pickAllowed(overrides.theme ?? stored.theme, VALID_THEMES, DEFAULT_PREFS.theme),
    accent: pickAllowed(overrides.accent ?? stored.accent, VALID_ACCENTS, DEFAULT_PREFS.accent),
    signals: pickAllowed(overrides.signals ?? stored.signals, VALID_SIGNALS, DEFAULT_PREFS.signals),
    density: pickAllowed(
      overrides.density ?? stored.density,
      VALID_DENSITIES,
      DEFAULT_PREFS.density,
    ),
    size: pickAllowed(overrides.size ?? stored.size, VALID_SIZES, DEFAULT_PREFS.size),
    hiddenWidgets: normalizeStringList(stored.hiddenWidgets),
    widgetOrder: normalizeStringList(stored.widgetOrder),
    savedPresets: normalizePresets(stored.savedPresets),
  };
  applyDataset(currentPrefs);
  syncControls(currentPrefs);
  applyOverviewWidgetPrefs(document);
  renderPresetList();
  bindCustomizeListeners();
}
