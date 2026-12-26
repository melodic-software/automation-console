import { adoptChildren, makeBtn, makeEl } from "./overlays.js";

const STORAGE_KEY = "automation-console.prefs";
const PREF_VALUES = Object.freeze({
  theme: new Set(["auto", "dark", "light"]),
  accent: new Set(["emerald", "cyan", "violet", "amber", "slate"]),
  signals: new Set(["semantic", "monochrome"]),
  density: new Set(["compact", "comfortable", "spacious"]),
  size: new Set(["10", "12", "15", "24", "25", "50", "100"]),
  overviewStrip: new Set(["on", "off"]),
  singleKeyShortcuts: new Set(["on", "off"]),
});

const LEGACY_PRESET_HUB_MAP = Object.freeze({
  overview: "needs-you",
  pulls: "incidents",
  repositories: "health-waste",
  delivery: "health-waste",
  spend: "health-waste",
  diagnostics: "health-waste",
  live: "sessions",
});

const DEFAULT_PREFS = Object.freeze({
  theme: "auto",
  accent: "emerald",
  signals: "semantic",
  density: "comfortable",
  size: "24",
  overviewStrip: "on",
  singleKeyShortcuts: "on",
  savedPresets: [],
});

let prefsHooks = {};
let currentPrefs = { ...DEFAULT_PREFS, savedPresets: [] };

function pickAllowed(value, allowed, fallback) {
  return typeof value === "string" && allowed.has(value) ? value : fallback;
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

function normalizePresetHub(rawHub) {
  const trimmed = typeof rawHub === "string" ? rawHub.trim() : "";
  return Object.hasOwn(LEGACY_PRESET_HUB_MAP, trimmed) ? LEGACY_PRESET_HUB_MAP[trimmed] : trimmed;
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
      hub: normalizePresetHub(p.hub),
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
    const out = {
      theme: prefs.theme,
      accent: prefs.accent,
      signals: prefs.signals,
      density: prefs.density,
      size: prefs.size,
      ...(prefs.overviewStrip === "off" ? { overviewStrip: "off" } : {}),
      ...(prefs.singleKeyShortcuts === "off" ? { singleKeyShortcuts: "off" } : {}),
      savedPresets: prefs.savedPresets,
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(out));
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
  root.dataset.overviewStrip = prefs.overviewStrip;
  root.dataset.singleKeyShortcuts = prefs.singleKeyShortcuts;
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
  const disableBox =
    typeof document.getElementById === "function"
      ? document.getElementById("shortcuts-disable-single-key")
      : null;
  if (disableBox && "checked" in disableBox) {
    disableBox.checked = prefs.singleKeyShortcuts === "off";
  }
  if (railLabel) {
    railLabel.textContent =
      resolveEffectiveTheme(prefs.theme) === "light" ? "Obsidian theme" : "Daylight theme";
  }
}

export function syncPrefControls() {
  syncControls(currentPrefs);
}

const STALE_FRESHNESS_MS = 15 * 60_000;

function readFrozenOrNow() {
  const raw = document.documentElement.dataset.frozenNow;
  if (!raw) return Date.now();
  const asNum = Number(raw);
  if (Number.isFinite(asNum)) return asNum;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

export function syncSystemStatusFreshness(root = document) {
  const trigger =
    typeof root.getElementById === "function"
      ? root.getElementById("system-status-trigger")
      : root.querySelector?.("#system-status-trigger");
  if (!trigger) return;
  const completedAt = trigger.getAttribute("data-completed-at") ?? "";
  const completedMs = completedAt ? Date.parse(completedAt) : Number.NaN;
  if (!Number.isFinite(completedMs)) return;
  const stale = readFrozenOrNow() - completedMs > STALE_FRESHNESS_MS;
  const baseTone = trigger.getAttribute("data-base-tone") ?? "ok";
  const nextTone = stale && baseTone === "ok" ? "warn" : baseTone;
  const dot = trigger.querySelector(".nav-dot");
  if (dot) dot.className = `nav-dot ${nextTone}`;
  const label =
    nextTone === "danger"
      ? "Collector: Degraded"
      : nextTone === "warn"
        ? "Collector: Notice"
        : "Collector: OK";
  trigger.setAttribute("aria-label", label);
  const labelEl = trigger.querySelector?.("[data-collector-label]");
  if (labelEl) labelEl.textContent = label;
  const freshEl = root.querySelector?.("[data-freshness-el]");
  if (freshEl?.classList) freshEl.classList.toggle("warn", stale);
}

function isElementBusy(el) {
  if (!el) return false;
  if (!el.hidden) return true;
  const active = document.activeElement;
  return Boolean(active && typeof el.contains === "function" && el.contains(active));
}

function queryById(root, id) {
  return typeof root.getElementById === "function"
    ? root.getElementById(id)
    : root.querySelector?.(`#${id}`);
}

export function syncSystemStatusFromDoc(parsedDoc, root = document, onTimes = null) {
  if (!parsedDoc) return;
  const sourceMeta =
    parsedDoc.querySelector?.("#nav-badge-data") ??
    parsedDoc.querySelector?.("#system-status-trigger");
  const trigger = queryById(root, "system-status-trigger");
  if (sourceMeta && trigger) {
    const completedAt = sourceMeta.getAttribute("data-completed-at") ?? "";
    const baseTone = sourceMeta.getAttribute("data-base-tone") ?? "";
    if (completedAt) trigger.setAttribute("data-completed-at", completedAt);
    if (baseTone) trigger.setAttribute("data-base-tone", baseTone);
  }
  const nextSummary = parsedDoc.querySelector?.(".rail-footer [data-rail-summary]");
  const curSummary = root.querySelector?.(".rail-footer [data-rail-summary]");
  if (nextSummary?.textContent && curSummary) {
    curSummary.textContent = nextSummary.textContent;
  }
  const nextPop = parsedDoc.querySelector?.("#system-status-popover");
  const curPop = queryById(root, "system-status-popover");
  if (nextPop && curPop && !isElementBusy(curPop)) {
    adoptChildren(curPop, nextPop);
    onTimes?.(curPop);
  }
  syncSystemStatusFreshness(root);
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
  const saveBtn = target.closest("button[data-save-preset]");
  if (saveBtn) saveCurrentPreset(saveBtn);
}

function handleCustomizeChange(ev) {
  const target = ev.target;
  if (
    target &&
    typeof target.hasAttribute === "function" &&
    target.hasAttribute("data-toggle-single-key") &&
    "checked" in target
  ) {
    updatePref("singleKeyShortcuts", target.checked ? "off" : "on");
    return;
  }
  if (target instanceof HTMLSelectElement && target.hasAttribute("data-pref-key")) {
    updatePref(target.getAttribute("data-pref-key"), target.value);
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
    savedPresets: normalizePresets(stored.savedPresets),
  };
  applyDataset(currentPrefs);
  syncControls(currentPrefs);
  renderPresetList();
  document.addEventListener("click", handleCustomizeClick);
  document.addEventListener("change", handleCustomizeChange);
  window.addEventListener("ac:fragment-swapped", () => {
    renderPresetList();
  });
}
