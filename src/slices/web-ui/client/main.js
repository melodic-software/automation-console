import { initCommandPalette } from "./command-palette.js";
import { getSessionCsrfToken, initHil, loadSession, prefillHil, syncHilRepoScope } from "./hil.js";
import { initInspector } from "./inspector.js";
import { initLiveSse, syncLiveRepoScope } from "./live-sse.js";
import { getActiveRepoScope, initNavigation, navigateTo } from "./navigation.js";
import { initOverlays } from "./overlays.js";
import { applyOverviewWidgetPrefs, initPrefs, updatePref } from "./prefs.js";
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
  stack = document.createElement("div");
  stack.id = "toast-stack";
  stack.className = "toast-stack";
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

  const card = document.createElement("div");
  card.className = `toast toast-${tone}`;
  card.setAttribute("role", tone === "danger" ? "alert" : "status");

  const text = document.createElement("span");
  text.textContent = String(message);
  card.appendChild(text);

  if (opts?.url && typeof opts.url === "string" && opts.url.startsWith("https://")) {
    const a = document.createElement("a");
    a.href = opts.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.className = "action-link";
    a.textContent = opts.label || "Open";
    card.appendChild(a);
  }
  if (opts?.action?.label && typeof opts.action.onClick === "function") {
    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = "btn btn-ghost btn-sm toast-undo-btn";
    actionBtn.textContent = opts.action.label;
    actionBtn.addEventListener("click", () => {
      opts.action.onClick();
      card.remove();
    });
    card.appendChild(actionBtn);
  }

  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.className = "btn btn-ghost btn-sm";
  dismiss.setAttribute("aria-label", "Dismiss notification");
  dismiss.textContent = "×";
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
  const sec = Math.max(0, Math.round(diffMs / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hrs = Math.round(min / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

export function formatRelativeTimes(root = document) {
  const now = resolveClockNow();
  const frozen = Boolean(document.documentElement.dataset.frozenNow);
  for (const el of root.querySelectorAll("time[datetime]")) {
    const raw = el.getAttribute("datetime") ?? "";
    const parsed = Date.parse(raw);
    if (!Number.isFinite(parsed)) continue;
    if (!el.getAttribute("title")) el.setAttribute("title", raw);
    const localTime = frozen
      ? `${new Date(parsed).toISOString().slice(11, 16)} UTC`
      : new Date(parsed).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    el.textContent = `${formatAgeLabel(now - parsed)} · ${localTime}`;
  }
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
    curScope.replaceChildren(...[...nextScope.childNodes].map((n) => document.adoptNode(n)));
    if (selected) curScope.value = selected;
  }
  const nextRailFooter = doc.querySelector(".rail-footer");
  const curRailFooter = document.querySelector(".rail-footer");
  if (nextRailFooter && curRailFooter) {
    curRailFooter.replaceChildren(
      ...[...nextRailFooter.childNodes].map((n) => document.adoptNode(n)),
    );
  }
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
      curToggle.replaceChildren(...[...nextToggle.childNodes].map((n) => document.adoptNode(n)));
      window.dispatchEvent(new CustomEvent("ac:chrome-refreshed"));
    }
    const nextPop = doc.getElementById("live-popover");
    const curPop = document.getElementById("live-popover");
    if (nextPop && curPop) {
      curPop.replaceChildren(...[...nextPop.childNodes].map((n) => document.adoptNode(n)));
    }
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
    if (payload?.refreshed) {
      showToast("Refresh triggered. Live telemetry will update shortly.", "ok");
      await refreshCollectionChrome();
      void navigateTo(window.location.href, { pushState: false });
      return;
    }
    showToast("Collection settings updated.", "ok");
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

export function bootConsole() {
  initOverlays();
  initPrefs({ showToast });
  formatRelativeTimes(document);
  consumeFlashBanner();
  startColdStartWatcher();

  document.addEventListener("submit", (ev) => {
    const form = ev.target;
    if (!(form instanceof HTMLFormElement) || form.method.toLowerCase() !== "post") return;
    if (form.getAttribute("action") !== "/settings") return;
    ev.preventDefault();
    void submitSettingsAjax(form, ev.submitter ?? null, false);
  });

  initNavigation(
    (mainEl) => {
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
  initLiveSse({ getActiveRepoScope, prefillHil, formatTimes: formatRelativeTimes, showToast });
  initCommandPalette({ navigateTo, updatePref });
  initShortcuts();
  initSparklineTooltips();
}
