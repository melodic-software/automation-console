const HUB_LABELS = Object.freeze({
  overview: "Overview",
  pulls: "PRs & Checks",
  repositories: "Repos & Config",
  delivery: "Delivery & Trends",
  spend: "Spend & Waste",
  live: "Live & HIL",
  diagnostics: "Diagnostics",
});

let activeController = null;
let activeTransition = null;
let swapCallback = null;

function cancelActiveTransition() {
  if (!activeTransition?.skipTransition) return;
  try {
    activeTransition.skipTransition();
  } catch {
    void 0;
  }
  activeTransition = null;
}

export function getActiveRepoScope() {
  const params = new URLSearchParams(window.location.search);
  const fromUrl = params.get("repo");
  if (fromUrl) return fromUrl;
  return document.body.dataset.scopeRepo ?? "";
}

function closeAllPopovers() {
  for (const pop of document.querySelectorAll("[data-popover]")) {
    if (pop instanceof HTMLElement) pop.hidden = true;
  }
  for (const btn of document.querySelectorAll("[data-popover-trigger]")) {
    btn.setAttribute("aria-expanded", "false");
  }
}

function setMobileNavOpen(open) {
  const nav = document.getElementById("topics");
  const toggle = document.getElementById("mobile-nav-toggle");
  if (nav) nav.dataset.open = open ? "true" : "false";
  if (toggle) toggle.setAttribute("aria-expanded", String(open));
  if (!open && toggle instanceof HTMLElement && document.activeElement?.closest("#topics")) {
    toggle.focus();
  }
}

function resolveActiveHub(targetUrl, explicitHub) {
  if (explicitHub) return explicitHub;
  const params = new URLSearchParams(targetUrl.search);
  return targetUrl.pathname === "/trends.html" ? "delivery" : (params.get("view") ?? "overview");
}

function resolveHubLabel(activeHub, explicitLabel) {
  if (explicitLabel) return explicitLabel;
  const navLink = document.querySelector(`#topics a[data-hub="${CSS.escape(activeHub)}"]`);
  if (navLink) {
    const labelSpan = [...navLink.children].find(
      (child) => child.tagName === "SPAN" && !child.classList.contains("rail-badge"),
    );
    const text = labelSpan?.textContent?.trim();
    if (text) return text;
  }
  return HUB_LABELS[activeHub] ?? "Overview";
}

function updateTopbarBreadcrumb(activeHub, explicitLabel) {
  const label = resolveHubLabel(activeHub, explicitLabel);
  for (const el of document.querySelectorAll("#topbar-hub-label, .crumb-hub, .topbar-crumb")) {
    el.textContent = label;
  }
}

function updateActiveNavLink(activeHub) {
  for (const link of document.querySelectorAll("#topics a[data-hub]")) {
    const isCurrent = link.getAttribute("data-hub") === activeHub;
    if (isCurrent) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

function syncScopedNavLinks(repo) {
  for (const el of document.querySelectorAll(
    "#topics a[href], a.brand[href], .brand a[href], footer a[href]",
  )) {
    if (
      !(el instanceof HTMLAnchorElement) ||
      el.hasAttribute("data-clear-scope") ||
      el.hasAttribute("data-scope-clear") ||
      el.hasAttribute("data-no-spa")
    ) {
      continue;
    }
    const raw = el.getAttribute("href") ?? "";
    if (!(raw === "/" || raw.startsWith("/?") || raw.startsWith("/trends.html"))) continue;
    const next = new URL(raw, window.location.origin);
    if (repo) next.searchParams.set("repo", repo);
    else next.searchParams.delete("repo");
    el.setAttribute("href", `${next.pathname}${next.search}${next.hash}`);
  }
}

function syncScopeControls(repo) {
  document.body.dataset.scopeRepo = repo;
  for (const sel of document.querySelectorAll("[data-scope-select]")) {
    if (sel instanceof HTMLSelectElement) sel.value = repo;
  }
  const clearBtn = document.querySelector("[data-scope-clear]");
  if (clearBtn instanceof HTMLElement) clearBtn.hidden = !repo;
  syncScopedNavLinks(repo);
}

function focusUrlHash(hash) {
  if (!hash) return;
  const targetEl = document.getElementById(hash.slice(1));
  if (!(targetEl instanceof HTMLElement)) return;
  targetEl.focus({ preventScroll: false });
  targetEl.scrollIntoView({ block: "nearest" });
}

function startCrispTransition(commit) {
  cancelActiveTransition();
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (reduced || typeof document.startViewTransition !== "function") {
    commit();
    return;
  }
  const transition = document.startViewTransition(commit);
  activeTransition = transition;
  const guardTimer = window.setTimeout(() => {
    if (activeTransition === transition) cancelActiveTransition();
  }, 120);
  transition.ready
    ?.then(() => {
      document.documentElement.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 90,
        easing: "ease-out",
        pseudoElement: "::view-transition-old(root)",
      });
      document.documentElement.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 110,
        easing: "ease-out",
        pseudoElement: "::view-transition-new(root)",
      });
    })
    .catch(() => void 0);
  transition.finished.finally(() => {
    window.clearTimeout(guardTimer);
    if (activeTransition === transition) activeTransition = null;
  });
}

function applyMainSwap(fragment, targetUrl, pushState) {
  const parsedDoc = new DOMParser().parseFromString(fragment.html, "text/html");
  const sourceContainer = parsedDoc.querySelector("#main") ?? parsedDoc.body;
  const currentMain = document.getElementById("main");
  if (!sourceContainer || !currentMain) return false;

  const activeHub = resolveActiveHub(targetUrl, fragment.hub);
  const activeRepo = fragment.repo || (new URLSearchParams(targetUrl.search).get("repo") ?? "");

  const commit = () => {
    const adopted = [...sourceContainer.childNodes].map((node) => document.adoptNode(node));
    currentMain.replaceChildren(...adopted);
    const resolvedTitle = fragment.title || parsedDoc.title;
    if (resolvedTitle) document.title = resolvedTitle;
    if (pushState) window.history.pushState({ href: targetUrl.href }, "", targetUrl.href);
    updateActiveNavLink(activeHub);
    updateTopbarBreadcrumb(activeHub, fragment.hubLabel);
    syncScopeControls(activeRepo);
    closeAllPopovers();
    setMobileNavOpen(false);
    focusUrlHash(targetUrl.hash);
    swapCallback?.(currentMain);
    window.dispatchEvent(
      new CustomEvent("ac:fragment-swapped", {
        detail: { hub: activeHub, repo: activeRepo, url: targetUrl.href },
      }),
    );
  };

  startCrispTransition(commit);
  return true;
}

async function parseFragmentResponse(res) {
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const payload = await res.json();
    return {
      html: typeof payload?.html === "string" ? payload.html : "",
      title: typeof payload?.title === "string" ? payload.title : "",
      hub: typeof payload?.hub === "string" ? payload.hub : "",
      hubLabel: typeof payload?.hubLabel === "string" ? payload.hubLabel : "",
      repo: typeof payload?.repo === "string" ? payload.repo : "",
    };
  }
  return { html: await res.text(), title: "", hub: "", hubLabel: "", repo: "" };
}

function resolveSafeSameOriginUrl(rawHref) {
  try {
    const parsed = new URL(rawHref, window.location.origin);
    const isHttp = parsed.protocol === "http:" || parsed.protocol === "https:";
    return isHttp && parsed.origin === window.location.origin ? parsed : null;
  } catch {
    return null;
  }
}

function buildFragmentUrl(targetUrl) {
  const fragmentUrl = new URL("/api/fragment", window.location.origin);
  fragmentUrl.search = targetUrl.search;
  if (targetUrl.pathname === "/trends.html" && !fragmentUrl.searchParams.has("view")) {
    fragmentUrl.searchParams.set("view", "delivery");
  }
  return fragmentUrl;
}

export async function navigateTo(rawHref, options = {}) {
  const { pushState = true } = options;
  const targetUrl = resolveSafeSameOriginUrl(rawHref);
  if (!targetUrl) return;

  cancelActiveTransition();
  activeController?.abort();
  const controller = new AbortController();
  activeController = controller;

  try {
    const res = await fetch(buildFragmentUrl(targetUrl).href, {
      credentials: "same-origin",
      signal: controller.signal,
      headers: { Accept: "application/json, text/html" },
    });
    if (controller.signal.aborted || activeController !== controller) return;
    if (!res.ok) {
      window.location.assign(targetUrl.href);
      return;
    }
    const fragment = await parseFragmentResponse(res);
    if (controller.signal.aborted || activeController !== controller) return;
    if (!fragment.html || !applyMainSwap(fragment, targetUrl, pushState)) {
      window.location.assign(targetUrl.href);
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return;
    window.location.assign(targetUrl.href);
  }
}

function shouldInterceptLink(link, ev) {
  if (
    ev.defaultPrevented ||
    ev.button !== 0 ||
    ev.metaKey ||
    ev.ctrlKey ||
    ev.shiftKey ||
    ev.altKey
  ) {
    return false;
  }
  if (
    link.hasAttribute("data-no-spa") ||
    link.target === "_blank" ||
    link.hasAttribute("download")
  ) {
    return false;
  }
  const href = link.getAttribute("href") ?? "";
  return (
    href === "/" ||
    href.startsWith("/?") ||
    href === "/trends.html" ||
    href.startsWith("/trends.html?")
  );
}

function handlePopoverOrMobileClick(target, ev) {
  const popTrigger = target.closest("[data-popover-trigger]");
  if (popTrigger) {
    ev.preventDefault();
    const pop = document.getElementById(popTrigger.getAttribute("data-popover-trigger") ?? "");
    const willOpen = pop instanceof HTMLElement ? pop.hidden : false;
    closeAllPopovers();
    if (pop instanceof HTMLElement && willOpen) {
      pop.hidden = false;
      popTrigger.setAttribute("aria-expanded", "true");
    }
    return true;
  }
  if (!target.closest("[data-popover]")) closeAllPopovers();
  if (target.closest("#mobile-nav-toggle")) {
    setMobileNavOpen(document.getElementById("topics")?.dataset.open !== "true");
    return true;
  }
  if (target.closest("#mobile-nav-close")) {
    setMobileNavOpen(false);
    return true;
  }
  return false;
}

function handleDocumentClick(ev) {
  const target = ev.target instanceof Element ? ev.target : null;
  if (!target || handlePopoverOrMobileClick(target, ev)) return;

  if (target.closest("[data-scope-clear]")) {
    ev.preventDefault();
    const next = new URL(window.location.href);
    next.searchParams.delete("repo");
    next.searchParams.delete("page");
    next.searchParams.delete("open");
    void navigateTo(next.href);
    return;
  }

  const link = target.closest("a[href]");
  if (link instanceof HTMLAnchorElement && shouldInterceptLink(link, ev)) {
    ev.preventDefault();
    void navigateTo(link.href);
    return;
  }

  const row = target.closest("tr[data-row-expand-href]");
  if (
    row &&
    !target.closest("a, button, input, select, summary") &&
    !window.getSelection()?.toString()
  ) {
    const href = row.getAttribute("data-row-expand-href");
    if (href) void navigateTo(href);
  }
}

export function initNavigation(onSwap) {
  swapCallback = onSwap ?? null;
  document.addEventListener("click", handleDocumentClick);

  document.addEventListener("change", (ev) => {
    const target = ev.target;
    if (!(target instanceof HTMLSelectElement) || !target.hasAttribute("data-scope-select")) return;
    const next = new URL(window.location.href);
    if (target.value) next.searchParams.set("repo", target.value);
    else next.searchParams.delete("repo");
    next.searchParams.delete("page");
    next.searchParams.delete("open");
    void navigateTo(next.href);
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    closeAllPopovers();
    setMobileNavOpen(false);
  });

  window.addEventListener("popstate", () => {
    void navigateTo(window.location.href, { pushState: false });
  });

  window.addEventListener("ac:navigate", (ev) => {
    const href = ev instanceof CustomEvent ? ev.detail?.href : "";
    if (typeof href !== "string" || !href) return;
    ev.preventDefault();
    void navigateTo(href);
  });
}
