import {
  adoptChildren,
  byId,
  closeAllPopovers,
  handleOverlayTriggerClick,
  isFrozenMotion,
  setHidden,
  setMobileNavOpen,
} from "./overlays.js";
import {
  fetchFragment,
  isOnlyOpenChanged,
  isSameCanonicalRoute,
  restoreScrollAndFocus,
  syncRailBadges,
} from "./shortcuts.js";

const PREFETCH_LIMIT = 8;
const SPA_HREF_RE = /^\/(?:\?|trends\.html(?:\?|$)|$)/u;
const prefetchCache = new Map();
let prefetchTimer = null;
let progressTimer = null;
let activeController = null;
let activeTransition = null;
let swapCallback = null;
let navHooks = {};

function cancelActiveTransition() {
  try {
    activeTransition?.skipTransition?.();
  } catch {
    void 0;
  }
  activeTransition = null;
}

export function getActiveRepoScope() {
  const fromUrl = new URLSearchParams(window.location.search).get("repo");
  return fromUrl || (document.body.dataset.scopeRepo ?? "");
}

function renderProgress(visible) {
  window.clearTimeout(progressTimer);
  progressTimer = visible ? window.setTimeout(() => setHidden("nav-progress", false), 150) : null;
  if (!visible) setHidden("nav-progress", true);
}

function updateTopbarAndNav(activeHub, explicitLabel, railSummary, source) {
  for (const link of document.querySelectorAll("#topics a[data-hub]")) {
    if (link.getAttribute("data-hub") === activeHub) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  syncRailBadges(source);
  const nav = document.querySelector(`#topics a[data-hub="${CSS.escape(activeHub)}"]`);
  const navText =
    nav instanceof HTMLElement
      ? nav.dataset.hubLabel || nav.querySelector(".rail-link-label")?.textContent?.trim()
      : "";
  const label = explicitLabel || navText || "Needs You";
  for (const el of document.querySelectorAll("#topbar-hub-label, .crumb-hub, .topbar-crumb")) {
    el.textContent = label;
  }
  const railCount = railSummary ? document.querySelector(".rail-footer [data-rail-summary]") : null;
  if (railCount) railCount.textContent = railSummary;
  const announcer = byId("route-announcer");
  if (announcer) announcer.textContent = `Navigated to ${label}`;
}

function syncClearScopeLink(repo, currentUrl) {
  const clearBtn = document.querySelector("[data-scope-clear]");
  if (!(clearBtn instanceof HTMLElement)) return;
  clearBtn.hidden = !repo;
  if (!(clearBtn instanceof HTMLAnchorElement)) return;
  const u = new URL(currentUrl?.href ?? window.location.href, window.location.origin);
  for (const k of ["repo", "page", "open"]) u.searchParams.delete(k);
  clearBtn.setAttribute("href", `${u.pathname}${u.search}${u.hash}`);
}

function syncScopeControls(repo, currentUrl = null) {
  document.body.dataset.scopeRepo = repo;
  for (const sel of document.querySelectorAll("[data-scope-select]")) {
    if (sel instanceof HTMLSelectElement) sel.value = repo;
  }
  syncClearScopeLink(repo, currentUrl);
  for (const el of document.querySelectorAll(
    "#topics a[href], #system-status-popover a[href], a.brand[href], footer a[href]",
  )) {
    if (!(el instanceof HTMLAnchorElement) || el.matches("[data-scope-clear],[data-no-spa]")) {
      continue;
    }
    const raw = el.getAttribute("href") ?? "";
    if (!SPA_HREF_RE.test(raw)) continue;
    const next = new URL(raw, window.location.origin);
    if (repo) next.searchParams.set("repo", repo);
    else next.searchParams.delete("repo");
    el.setAttribute("href", `${next.pathname}${next.search}${next.hash}`);
  }
}

function metricKey(el) {
  const k = el.closest("[data-kpi]")?.getAttribute("data-kpi");
  return k || (el.closest(".kpi-tile")?.querySelector(".kpi-tile-top")?.textContent?.trim() ?? "");
}

function applyCounterPunch(root, prevValues) {
  if (isFrozenMotion() || prevValues.size === 0) return;
  for (const el of root.querySelectorAll(".kpi-tile-val")) {
    const key = metricKey(el);
    if (!key || !prevValues.has(key) || prevValues.get(key) === el.textContent?.trim()) continue;
    el.classList.add("counter-punch");
    window.setTimeout(() => el.classList.remove("counter-punch"), 220);
  }
}

function startMainTransition(commit) {
  cancelActiveTransition();
  if (isFrozenMotion() || typeof document.startViewTransition !== "function") return commit();
  const transition = document.startViewTransition(() => {
    try {
      commit();
    } catch {
      void 0;
    }
  });
  activeTransition = transition;
  transition.ready?.catch(() => void 0);
  transition.updateCallbackDone?.catch(() => void 0);
  transition.finished
    ?.catch(() => void 0)
    .finally(() => {
      if (activeTransition === transition) activeTransition = null;
    });
}

function collectPrevMetrics(root) {
  const prevMetrics = new Map();
  for (const el of root.querySelectorAll(".kpi-tile-val")) {
    const k = metricKey(el);
    if (k) prevMetrics.set(k, el.textContent?.trim() ?? "");
  }
  return prevMetrics;
}

function pushSwapHistory(prevHref, targetUrl, openOnly) {
  const y = window.scrollY;
  window.history.replaceState({ ...(window.history.state ?? {}), scrollY: y }, "", prevHref);
  window.history.pushState({ href: targetUrl.href, scrollY: openOnly ? y : 0 }, "", targetUrl.href);
}

function applyMainSwap(fragment, targetUrl, options) {
  const parsedDoc = new DOMParser().parseFromString(fragment.html, "text/html");
  const source = parsedDoc.querySelector("#main") ?? parsedDoc.body;
  const currentMain = byId("main");
  if (!source || !currentMain) return false;
  const badgeSource = parsedDoc.querySelector("#nav-badge-data") ?? source;
  const loc = window.location;
  const curHref = loc.href ?? `${loc.origin ?? ""}${loc.pathname ?? "/"}${loc.search ?? ""}`;
  const prevUrl = resolveSafeSameOriginUrl(curHref);
  const search = new URLSearchParams(targetUrl.search);
  const navCtx = {
    prevOpen: prevUrl?.searchParams.get("open") ?? "",
    nextOpen: search.get("open") ?? "",
    openOnly: isOnlyOpenChanged(prevUrl, targetUrl),
  };
  const fallbackHub =
    targetUrl.pathname === "/trends.html" ? "system" : (search.get("view") ?? "needs-you");
  const activeHub = fragment.hub || fallbackHub;
  const activeRepo = fragment.repo || (search.get("repo") ?? "");
  const prevMetrics = collectPrevMetrics(currentMain);

  startMainTransition(() => {
    adoptChildren(currentMain, source);
    const resolvedTitle = fragment.title || parsedDoc.title;
    if (resolvedTitle) document.title = resolvedTitle;
    if (options.pushState) pushSwapHistory(prevUrl?.href ?? curHref, targetUrl, navCtx.openOnly);
    updateTopbarAndNav(activeHub, fragment.hubLabel, fragment.railSummary, badgeSource);
    syncScopeControls(activeRepo, targetUrl);
    closeAllPopovers();
    setMobileNavOpen(false);
    setHidden("snapshot-stale-pill", true);
    applyCounterPunch(currentMain, prevMetrics);
    restoreScrollAndFocus(targetUrl, currentMain, options, navCtx.openOnly);
    swapCallback?.(currentMain, parsedDoc, navCtx);
    window.dispatchEvent(
      new CustomEvent("ac:fragment-swapped", {
        detail: { hub: activeHub, repo: activeRepo, url: targetUrl.href },
      }),
    );
  });
  return true;
}

function resolveSafeSameOriginUrl(rawHref) {
  try {
    const u = new URL(rawHref, window.location.origin);
    return (u.protocol === "http:" || u.protocol === "https:") &&
      u.origin === window.location.origin
      ? u
      : null;
  } catch {
    return null;
  }
}

function buildFragmentUrl(targetUrl) {
  const frag = new URL("/api/fragment", window.location.origin);
  frag.search = targetUrl.search;
  if (targetUrl.pathname === "/trends.html" && !frag.searchParams.has("view"))
    frag.searchParams.set("view", "delivery");
  return frag;
}

function schedulePrefetch(link) {
  if (navigator.connection?.saveData) return;
  const targetUrl = resolveSafeSameOriginUrl(link.href);
  if (!targetUrl) return;
  const fragHref = buildFragmentUrl(targetUrl).href;
  if (prefetchCache.has(fragHref)) return;
  if (prefetchTimer !== null) window.clearTimeout(prefetchTimer);
  prefetchTimer = window.setTimeout(async () => {
    prefetchTimer = null;
    try {
      const result = await fetchFragment(fragHref);
      if (!result.ok || !result.fragment?.html) return;
      prefetchCache.delete(fragHref);
      prefetchCache.set(fragHref, result.fragment);
      if (prefetchCache.size > PREFETCH_LIMIT)
        prefetchCache.delete(prefetchCache.keys().next().value);
    } catch {
      void 0;
    }
  }, 65);
}

function showNavigationErrorToast(message, retryHref) {
  navHooks.showToast?.(message, "danger", {
    durationMs: 8000,
    action: { label: "Retry", onClick: () => void navigateTo(retryHref) },
  });
}

function fetchAndApplyFragment(fragHref, targetUrl, controller, navOpts) {
  return fetchFragment(fragHref, controller.signal).then((result) => {
    if (controller.signal.aborted || activeController !== controller) return;
    renderProgress(false);
    if (!result.ok) {
      return showNavigationErrorToast(
        `Could not load view (HTTP ${result.status}). Staying on current view.`,
        targetUrl.href,
      );
    }
    if (!result.fragment?.html || !applyMainSwap(result.fragment, targetUrl, navOpts)) {
      showNavigationErrorToast(
        "Could not render updated view. Staying on current view.",
        targetUrl.href,
      );
    }
  });
}

export async function navigateTo(rawHref, options = {}) {
  const navOpts = {
    pushState: options.pushState ?? true,
    restoreScrollY: options.restoreScrollY ?? null,
  };
  const targetUrl = resolveSafeSameOriginUrl(rawHref);
  if (!targetUrl) return;
  const curUrl = resolveSafeSameOriginUrl(window.location.href);
  cancelActiveTransition();
  activeController?.abort();
  activeController = null;
  if (navOpts.pushState && curUrl && isSameCanonicalRoute(targetUrl, curUrl)) {
    renderProgress(false);
    closeAllPopovers();
    setMobileNavOpen(false);
    return;
  }
  const controller = new AbortController();
  activeController = controller;
  const fragHref = buildFragmentUrl(targetUrl).href;
  const cached = prefetchCache.get(fragHref);
  prefetchCache.delete(fragHref);
  renderProgress(!cached);
  if (cached && applyMainSwap(cached, targetUrl, navOpts)) return;
  try {
    await fetchAndApplyFragment(fragHref, targetUrl, controller, navOpts);
  } catch (err) {
    if (controller.signal.aborted) return;
    renderProgress(false);
    if (err instanceof DOMException && err.name === "AbortError") return;
    showNavigationErrorToast("Network unreachable. Staying on current view.", targetUrl.href);
  }
}

function shouldInterceptLink(link, ev) {
  const modified =
    ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey;
  if (
    modified ||
    link.hasAttribute("data-no-spa") ||
    link.target === "_blank" ||
    link.hasAttribute("download")
  )
    return false;
  const href = link.getAttribute("href") ?? "";
  return (
    href === "/" ||
    href.startsWith("/?") ||
    href === "/trends.html" ||
    href.startsWith("/trends.html?")
  );
}

function updateRepoScopeUrl(repo) {
  const next = new URL(window.location.href);
  if (repo) next.searchParams.set("repo", repo);
  else next.searchParams.delete("repo");
  for (const k of ["page", "open"]) next.searchParams.delete(k);
  void navigateTo(next.href);
}

function handleGetFormSubmit(ev) {
  const form = ev.target;
  if (!(form instanceof HTMLFormElement) || form.method.toLowerCase() !== "get") return;
  if (!form.matches(".filter-bar, .filters, .paging form, .scope-pill")) return;
  ev.preventDefault();
  const next = new URL(window.location.pathname, window.location.origin);
  for (const [k, v] of new FormData(form).entries()) {
    if (typeof v === "string" && v !== "") next.searchParams.set(k, v);
  }
  void navigateTo(next.href);
}

function handleDocumentClick(ev) {
  const target = ev.target instanceof Element ? ev.target : null;
  if (!target || handleOverlayTriggerClick(target, ev)) return;
  if (target.closest("[data-scope-clear]")) {
    ev.preventDefault();
    return updateRepoScopeUrl("");
  }
  const link = target.closest("a[href]");
  if (link instanceof HTMLAnchorElement && shouldInterceptLink(link, ev)) {
    ev.preventDefault();
    void navigateTo(link.href);
    return;
  }
  const row = target.closest("tr[data-row-expand-href]");
  const interactive = target.closest("a, button, input, select, summary");
  if (row && !interactive && !window.getSelection()?.toString()) {
    const href = row.getAttribute("data-row-expand-href");
    if (href) void navigateTo(href);
  }
}

export function initNavigation(onSwap, hooks = {}) {
  swapCallback = onSwap ?? null;
  navHooks = hooks;
  document.addEventListener("click", handleDocumentClick);
  document.addEventListener("submit", handleGetFormSubmit);
  const onIntent = (ev) => {
    const link = ev.target instanceof Element ? ev.target.closest("a.rail-link, a.tab-btn") : null;
    if (link instanceof HTMLAnchorElement && !link.hasAttribute("data-no-spa"))
      schedulePrefetch(link);
  };
  document.addEventListener("pointerenter", onIntent, true);
  document.addEventListener("focusin", onIntent);
  document.addEventListener(
    "pointerleave",
    (ev) => {
      if (
        prefetchTimer !== null &&
        ev.target instanceof Element &&
        ev.target.matches("a.rail-link, a.tab-btn")
      ) {
        window.clearTimeout(prefetchTimer);
        prefetchTimer = null;
      }
    },
    true,
  );
  document.addEventListener("change", (ev) => {
    if (ev.target instanceof HTMLSelectElement && ev.target.hasAttribute("data-scope-select"))
      updateRepoScopeUrl(ev.target.value);
  });
  window.addEventListener("popstate", (ev) => {
    void navigateTo(window.location.href, {
      pushState: false,
      restoreScrollY: typeof ev.state?.scrollY === "number" ? ev.state.scrollY : 0,
    });
  });
  window.addEventListener("ac:navigate", (ev) => {
    const href = ev instanceof CustomEvent ? ev.detail?.href : "";
    if (typeof href === "string" && href) {
      ev.preventDefault();
      void navigateTo(href);
    }
  });
  window.addEventListener("ac:snapshot-updated", () => prefetchCache.clear());
}
