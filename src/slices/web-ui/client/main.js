import { initCommandPalette } from "./command-palette.js";
import { initHil, prefillHil, syncHilRepoScope } from "./hil.js";
import { initInspector } from "./inspector.js";
import { initLiveSse, syncLiveRepoScope } from "./live-sse.js";
import { getActiveRepoScope, initNavigation, navigateTo } from "./navigation.js";
import { applyOverviewWidgetPrefs, initPrefs, updatePref } from "./prefs.js";

const FLASH_MESSAGES = Object.freeze({
  "settings-saved": { text: "Collection settings updated.", tone: "ok" },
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
  stack.setAttribute("role", "status");
  stack.setAttribute("aria-live", "polite");
  document.body.appendChild(stack);
  return stack;
}

export function showToast(message, tone = "info", link = null) {
  const stack = ensureToastStack();
  const card = document.createElement("div");
  card.className = `toast toast-${tone}`;
  const text = document.createElement("span");
  text.textContent = String(message);
  card.appendChild(text);

  if (link?.url && typeof link.url === "string" && link.url.startsWith("https://")) {
    const a = document.createElement("a");
    a.href = link.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.className = "action-link";
    a.textContent = link.label || "Open";
    card.appendChild(a);
  }

  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.className = "btn-ghost";
  dismiss.setAttribute("aria-label", "Dismiss notification");
  dismiss.textContent = "x";
  dismiss.addEventListener("click", () => card.remove());
  card.appendChild(dismiss);
  stack.appendChild(card);

  window.setTimeout(() => {
    if (card.isConnected) card.remove();
  }, 6000);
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
  const now = Date.now();
  for (const el of root.querySelectorAll("time[datetime]")) {
    const raw = el.getAttribute("datetime") ?? "";
    const parsed = Date.parse(raw);
    if (!Number.isFinite(parsed)) continue;
    if (!el.getAttribute("title")) el.setAttribute("title", raw);
    const localTime = new Date(parsed).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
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

function startColdStartWatcher() {
  if (document.body.dataset.initializing !== "true") return;
  const timer = window.setInterval(async () => {
    try {
      const res = await fetch("/healthz", { credentials: "same-origin" });
      if (!res.ok) return;
      const data = await res.json();
      if (
        data &&
        (!data.initializing || (typeof data.cycleCount === "number" && data.cycleCount > 0))
      ) {
        window.clearInterval(timer);
        window.location.reload();
      }
    } catch {
      void 0;
    }
  }, 2000);
}

export function bootConsole() {
  initPrefs();
  formatRelativeTimes(document);
  consumeFlashBanner();
  startColdStartWatcher();

  initNavigation((mainEl) => {
    formatRelativeTimes(mainEl);
    applyOverviewWidgetPrefs(mainEl);
    const scope = getActiveRepoScope();
    syncLiveRepoScope(scope);
    syncHilRepoScope(scope);
  });

  initInspector();
  initHil({ getActiveRepoScope, showToast });
  initLiveSse({ getActiveRepoScope, prefillHil, formatTimes: formatRelativeTimes });
  initCommandPalette({ navigateTo, updatePref });
}
