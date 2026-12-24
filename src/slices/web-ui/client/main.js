import { initCommandPalette } from "./command-palette.js";
import { getSessionCsrfToken, initHil, loadSession, prefillHil, syncHilRepoScope } from "./hil.js";
import { initInspector } from "./inspector.js";
import { initLiveSse, syncLiveRepoScope } from "./live-sse.js";
import { getActiveRepoScope, initNavigation, navigateTo } from "./navigation.js";
import { adoptChildren, initOverlays, makeBtn, makeEl, makeExternalLink } from "./overlays.js";
import {
  applyOverviewWidgetPrefs,
  initPrefs,
  resolveEffectiveTheme,
  syncPrefControls,
  updatePref,
} from "./prefs.js";
import { initShortcuts } from "./shortcuts.js";
import { hydrateSparklines, initSparklineTooltips } from "./sparkline-tooltip.js";

const MAX_TOASTS = 3;
const FLASH_MESSAGES = Object.freeze({
  "settings-saved": { text: "Collection settings updated.", tone: "ok" },
  "refresh-started": { text: "Live refresh triggered.", tone: "ok" },
  "csrf-expired": {
    text: "Session refreshed after server restart. Retry your collection change.",
    tone: "warn",
  },
  "settings-error": {
    text: "Could not save collection settings. Check the selected interval and try again.",
    tone: "danger",
  },
});

function ensureToastStack() {
  let stack = document.getElementById("toast-stack");
  if (stack) return stack;
  stack = makeEl("div", "toast-stack");
  stack.id = "toast-stack";
  document.body.appendChild(stack);
  return stack;
}

function attachToastTimer(card, durationMs) {
  let remaining = durationMs;
  let startedAt = Date.now();
  let timerId = null;
  let hovered = false;
  let focused = false;
  const start = () => {
    if (timerId !== null || hovered || focused) return;
    startedAt = Date.now();
    timerId = window.setTimeout(() => {
      timerId = null;
      if (card.isConnected) card.remove();
    }, remaining);
  };
  const pause = () => {
    if (timerId === null) return;
    window.clearTimeout(timerId);
    timerId = null;
    remaining = Math.max(500, remaining - (Date.now() - startedAt));
  };
  card.addEventListener("pointerenter", () => {
    hovered = true;
    pause();
  });
  card.addEventListener("focusin", () => {
    focused = true;
    pause();
  });
  card.addEventListener("pointerleave", () => {
    hovered = false;
    start();
  });
  card.addEventListener("focusout", (ev) => {
    if (ev.relatedTarget instanceof Node && card.contains(ev.relatedTarget)) return;
    focused = false;
    start();
  });
  start();
}

export function showToast(message, tone = "info", opts = null) {
  const stack = ensureToastStack();
  while (stack.children.length >= MAX_TOASTS) stack.firstElementChild?.remove();

  const card = makeEl("div", `toast toast-${tone}`);
  card.setAttribute("role", tone === "danger" ? "alert" : "status");

  card.appendChild(makeEl("span", "", String(message)));

  if (opts?.url && typeof opts.url === "string" && opts.url.startsWith("https://")) {
    card.appendChild(makeExternalLink(opts.label || "Open", opts.url));
  }
  if (opts?.action?.label && typeof opts.action.onClick === "function") {
    const actionBtn = makeBtn(opts.action.label, "btn btn-ghost btn-sm toast-undo-btn");
    actionBtn.addEventListener("click", () => {
      opts.action.onClick();
      card.remove();
    });
    card.appendChild(actionBtn);
  }

  const dismiss = makeBtn("×", "btn btn-ghost btn-sm", { "aria-label": "Dismiss notification" });
  dismiss.addEventListener("click", () => card.remove());
  card.appendChild(dismiss);
  stack.appendChild(card);

  const lifetime =
    typeof opts?.durationMs === "number" ? opts.durationMs : opts?.action ? 8500 : 6000;
  attachToastTimer(card, lifetime);
}

function resolveClockNow() {
  const raw = document.documentElement.dataset.frozenNow;
  if (!raw) return Date.now();
  const asNum = Number(raw);
  if (Number.isFinite(asNum)) return asNum;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function formatAgeLabel(diffMs) {
  const future = diffMs < 0;
  const sec = Math.max(0, Math.round(Math.abs(diffMs) / 1000));
  const unit =
    sec < 60
      ? `${sec}s`
      : sec < 3600
        ? `${Math.round(sec / 60)}m`
        : sec < 48 * 3600
          ? `${Math.round(sec / 3600)}h`
          : `${Math.round(sec / 86400)}d`;
  return future ? `in ${unit}` : `${unit} ago`;
}

export function formatRelativeTimes(root = document) {
  const now = resolveClockNow();
  const frozen = Boolean(document.documentElement.dataset.frozenNow);
  let clock = null;
  for (const el of root.querySelectorAll("time[datetime]")) {
    const raw = el.getAttribute("datetime") ?? "";
    const parsed = Date.parse(raw);
    if (!Number.isFinite(parsed)) continue;
    if (!el.getAttribute("title")) el.setAttribute("title", raw);
    let localTime;
    if (frozen) {
      localTime = `${new Date(parsed).toISOString().slice(11, 16)} UTC`;
    } else {
      clock ??= new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" });
      localTime = clock.format(parsed);
    }
    el.textContent = `${formatAgeLabel(now - parsed)} · ${localTime}`;
  }
}

const STALE_FRESHNESS_MS = 15 * 60_000;

export function syncSystemStatusFreshness(root = document) {
  const trigger =
    typeof root.getElementById === "function"
      ? root.getElementById("system-status-trigger")
      : root.querySelector?.("#system-status-trigger");
  if (!trigger) return;
  const completedAt = trigger.getAttribute("data-completed-at") ?? "";
  const completedMs = completedAt ? Date.parse(completedAt) : Number.NaN;
  if (!Number.isFinite(completedMs)) return;
  const stale = resolveClockNow() - completedMs > STALE_FRESHNESS_MS;
  const baseTone = trigger.getAttribute("data-base-tone") ?? "ok";
  const nextTone = stale && baseTone === "ok" ? "warn" : baseTone;
  const dot = trigger.querySelector(".nav-dot");
  if (dot) dot.className = `nav-dot ${nextTone}`;
  const label =
    nextTone === "danger"
      ? "System status: degraded"
      : nextTone === "warn"
        ? "System status: notice"
        : "System status: healthy";
  trigger.setAttribute("aria-label", label);
  const freshEl = root.querySelector?.("[data-freshness-el]");
  if (freshEl?.classList) freshEl.classList.toggle("warn", stale);
}

function consumeFlashBanner() {
  const url = new URL(window.location.href);
  const flash = url.searchParams.get("flash");
  if (!flash) return;
  const entry = FLASH_MESSAGES[flash];
  if (entry) showToast(entry.text, entry.tone);
  url.searchParams.delete("flash");
  window.history.replaceState(window.history.state, "", url.href);
}

function buildSettingsPayload(form, submitter) {
  const formData = new FormData(form);
  if (submitter instanceof HTMLButtonElement && submitter.name) {
    formData.set(submitter.name, submitter.value);
  }
  const csrf = getSessionCsrfToken() || String(formData.get("_csrf") ?? "");
  if (csrf) formData.set("_csrf", csrf);
  const params = new URLSearchParams();
  for (const [k, v] of formData.entries()) {
    if (typeof v === "string") params.append(k, v);
  }
  return { csrf, body: params.toString() };
}

async function refreshFormCsrf(form) {
  const freshToken = await loadSession();
  if (!freshToken) return false;
  const csrfInput = form.querySelector('input[name="_csrf"]');
  if (csrfInput instanceof HTMLInputElement) csrfInput.value = freshToken;
  return true;
}

function syncScopeAndFooterChrome(doc) {
  const nextScope = doc.querySelector("[data-scope-select]");
  const curScope = document.querySelector("[data-scope-select]");
  if (nextScope instanceof HTMLSelectElement && curScope instanceof HTMLSelectElement) {
    const selected = curScope.value;
    adoptChildren(curScope, nextScope);
    if (selected) curScope.value = selected;
  }
  const nextRailFooter = doc.querySelector(".rail-footer");
  const curRailFooter = document.querySelector(".rail-footer");
  if (nextRailFooter && curRailFooter) adoptChildren(curRailFooter, nextRailFooter);
  const nextStatusPop = doc.getElementById("system-status-popover");
  const curStatusPop = document.getElementById("system-status-popover");
  if (nextStatusPop && curStatusPop) adoptChildren(curStatusPop, nextStatusPop);
  syncPrefControls();
  formatRelativeTimes(document);
  syncSystemStatusFreshness(document);
}

async function refreshCollectionChrome() {
  try {
    const res = await fetch(window.location.href, {
      credentials: "same-origin",
      headers: { Accept: "text/html" },
    });
    if (!res.ok) return;
    const doc = new DOMParser().parseFromString(await res.text(), "text/html");
    const nextToggle = doc.getElementById("collection-toggle");
    const curToggle = document.getElementById("collection-toggle");
    if (nextToggle && curToggle) {
      curToggle.setAttribute("aria-label", nextToggle.getAttribute("aria-label") ?? "");
      adoptChildren(curToggle, nextToggle);
      window.dispatchEvent(new CustomEvent("ac:chrome-refreshed"));
    }
    const nextPop = doc.getElementById("live-popover");
    const curPop = document.getElementById("live-popover");
    if (nextPop && curPop) adoptChildren(curPop, nextPop);
    const nextBanner = doc.querySelector(".collection-banner");
    const curBanner = document.querySelector(".collection-banner");
    if (nextBanner && curBanner) curBanner.replaceWith(document.adoptNode(nextBanner));
    else if (nextBanner) document.querySelector(".shell")?.before(document.adoptNode(nextBanner));
    else curBanner?.remove();
    syncScopeAndFooterChrome(doc);
  } catch {
    void 0;
  }
}

async function submitSettingsAjax(form, submitter, retried = false) {
  const { csrf, body } = buildSettingsPayload(form, submitter);
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/x-www-form-urlencoded",
    ...(csrf ? { "X-Console-Token": csrf } : {}),
  };
  try {
    const res = await fetch("/settings", {
      method: "POST",
      credentials: "same-origin",
      headers,
      body,
    });
    if (res.status === 403 && !retried && (await refreshFormCsrf(form))) {
      return submitSettingsAjax(form, submitter, true);
    }
    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      showToast(payload?.error || "Could not update collection settings.", "danger");
      return;
    }
    showToast(
      payload?.refreshed
        ? "Refresh triggered. Live telemetry will update shortly."
        : "Collection settings updated.",
      "ok",
    );
    await refreshCollectionChrome();
    void navigateTo(window.location.href, { pushState: false });
  } catch {
    showToast("Could not reach server to update collection settings.", "danger");
  }
}

function startColdStartWatcher() {
  if (document.body.dataset.initializing !== "true") return;
  const timer = window.setInterval(async () => {
    try {
      const res = await fetch("/healthz", { credentials: "same-origin" });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (
        data &&
        (!data.initializing || (typeof data.cycleCount === "number" && data.cycleCount > 0))
      ) {
        window.clearInterval(timer);
        delete document.body.dataset.initializing;
        window.dispatchEvent(new CustomEvent("ac:snapshot-updated"));
        await refreshCollectionChrome();
        void navigateTo(window.location.href, { pushState: false });
      }
    } catch {
      void 0;
    }
  }, 2000);
}

function focusAfterInspectorSwap(mainEl, adopted, navCtx) {
  if (!navCtx) return;
  if (navCtx.nextOpen && !adopted.hidden && navCtx.nextOpen !== navCtx.prevOpen) {
    const target = adopted.querySelector("#item-inspector-close") ?? adopted;
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
    return;
  }
  if (navCtx.prevOpen && !navCtx.nextOpen) {
    const rowLink = mainEl.querySelector(
      `tr[data-row-id="${CSS.escape(navCtx.prevOpen)}"] .item-title-link`,
    );
    if (rowLink instanceof HTMLElement) rowLink.focus({ preventScroll: true });
  }
}

function syncInspectorOnSwap(mainEl, parsedDoc, navCtx) {
  const nextSheet = parsedDoc?.querySelector("#item-inspector-sheet");
  const curSheet = document.getElementById("item-inspector-sheet");
  const split = document.querySelector(".workspace-split");
  if (nextSheet instanceof HTMLElement && curSheet instanceof HTMLElement) {
    const adopted = document.adoptNode(nextSheet);
    curSheet.replaceWith(adopted);
    split?.classList.toggle("inspector-open", !adopted.hidden);
    focusAfterInspectorSwap(mainEl, adopted, navCtx);
  } else if (curSheet instanceof HTMLElement) {
    curSheet.hidden = true;
    split?.classList.remove("inspector-open");
  }
}

export function bootConsole() {
  initOverlays();
  initPrefs({ showToast });
  formatRelativeTimes(document);
  syncSystemStatusFreshness(document);
  window.setInterval(() => syncSystemStatusFreshness(document), 60_000);
  consumeFlashBanner();
  startColdStartWatcher();

  document.addEventListener("click", (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;
    if (target.closest("[data-toggle-theme]")) {
      const effective = resolveEffectiveTheme(document.documentElement.dataset.theme);
      updatePref("theme", effective === "light" ? "dark" : "light");
    }
  });

  document.addEventListener("submit", (ev) => {
    const form = ev.target;
    if (!(form instanceof HTMLFormElement) || form.method.toLowerCase() !== "post") return;
    if (form.getAttribute("action") !== "/settings") return;
    ev.preventDefault();
    void submitSettingsAjax(form, ev.submitter ?? null, false);
  });

  initNavigation(
    (mainEl, parsedDoc, navCtx) => {
      syncInspectorOnSwap(mainEl, parsedDoc, navCtx);
      formatRelativeTimes(mainEl);
      applyOverviewWidgetPrefs(mainEl);
      hydrateSparklines(mainEl);
      const scope = getActiveRepoScope();
      syncLiveRepoScope(scope);
      syncHilRepoScope(scope);
    },
    { showToast },
  );

  initInspector({ showToast });
  initHil({ getActiveRepoScope, showToast });
  initLiveSse({ getActiveRepoScope, prefillHil, formatTimes: formatRelativeTimes });
  initCommandPalette({ navigateTo, updatePref });
  initShortcuts({ navigateTo, showToast });
  initSparklineTooltips();
}
