import {
  byId,
  closeAllPopovers,
  closeOverlay,
  hasModalOverlay,
  isOverlayOpen,
  makeBtn,
  makeExternalLink,
  openOverlay,
} from "./overlays.js";

const GO_HUB_MAP = Object.freeze({
  i: Object.freeze({ hub: "needs-you", tab: "" }),
  n: Object.freeze({ hub: "needs-you", tab: "" }),
  o: Object.freeze({ hub: "needs-you", tab: "" }),
  s: Object.freeze({ hub: "sessions", tab: "" }),
  r: Object.freeze({ hub: "runs", tab: "" }),
  l: Object.freeze({ hub: "runs", tab: "" }),
  y: Object.freeze({ hub: "system", tab: "incidents" }),
  h: Object.freeze({ hub: "system", tab: "matrix" }),
  p: Object.freeze({ hub: "system", tab: "pulls" }),
  d: Object.freeze({ hub: "system", tab: "targets" }),
  x: Object.freeze({ hub: "system", tab: "collection" }),
});

let chordTimer = null;
let boundDocument = null;

function isEditableTarget(target) {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (target instanceof HTMLElement && target.isContentEditable) ||
    target.hasAttribute("contenteditable")
  );
}

function disarmChord() {
  if (chordTimer !== null) {
    window.clearTimeout(chordTimer);
    chordTimer = null;
  }
}

function navigateToHub(spec) {
  if (!spec.tab) {
    const link = document.querySelector(`#topics a[data-hub="${spec.hub}"]`);
    if (link instanceof HTMLAnchorElement) {
      window.dispatchEvent(
        new CustomEvent("ac:navigate", { cancelable: true, detail: { href: link.href } }),
      );
      return;
    }
  }
  const params = new URLSearchParams();
  params.set("view", spec.hub);
  if (spec.tab) params.set("tab", spec.tab);
  const activeRepo =
    new URLSearchParams(window.location.search).get("repo") ||
    (document.body.dataset.scopeRepo ?? "");
  if (activeRepo) params.set("repo", activeRepo);
  const href = `/?${params.toString()}`;
  window.dispatchEvent(new CustomEvent("ac:navigate", { cancelable: true, detail: { href } }));
}

function focusPrimarySearch() {
  const filterSearch = document.querySelector('main input[type="search"]');
  if (filterSearch instanceof HTMLInputElement) {
    filterSearch.focus();
    filterSearch.select();
    return;
  }
  const cmdk = document.getElementById("cmdk-trigger");
  if (cmdk instanceof HTMLElement) cmdk.click();
}

function openShortcutsDialog(trigger = null) {
  const dialog = document.getElementById("shortcuts-dialog");
  if (!(dialog instanceof HTMLDialogElement)) return;
  if (isOverlayOpen("shortcuts")) {
    closeOverlay("shortcuts");
    return;
  }
  openOverlay({
    id: "shortcuts",
    el: dialog,
    modal: true,
    trigger,
  });
}

function handleKeydown(ev) {
  if (ev.isComposing || ev.keyCode === 229) return;
  if (ev.metaKey || ev.ctrlKey || ev.altKey || isEditableTarget(ev.target)) {
    disarmChord();
    return;
  }
  if (document.documentElement.dataset.singleKeyShortcuts === "off") {
    disarmChord();
    return;
  }
  if (
    (document.querySelector("dialog[open]") || hasModalOverlay()) &&
    (ev.key !== "?" || !isOverlayOpen("shortcuts"))
  ) {
    return;
  }

  const key = ev.key;
  if (chordTimer !== null) {
    disarmChord();
    const targetHub = GO_HUB_MAP[key.toLowerCase()];
    if (targetHub) {
      ev.preventDefault();
      navigateToHub(targetHub);
    }
    return;
  }

  if (key === "/") {
    ev.preventDefault();
    focusPrimarySearch();
    return;
  }
  if (key === "?") {
    ev.preventDefault();
    openShortcutsDialog();
    return;
  }
  if (key.toLowerCase() === "g") {
    chordTimer = window.setTimeout(disarmChord, 900);
  }
}

let rowMenuHooks = {};

function positionMenuAtAnchor(menu, anchor) {
  const rect = anchor.getBoundingClientRect();
  const pad = 10;
  const menuW = 224;
  const left = Math.max(pad, Math.min(window.innerWidth - menuW - pad, rect.right - menuW));
  const top = Math.max(pad, Math.min(window.innerHeight - 240, rect.bottom + 6));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function buildRowMenuItems(trigger) {
  const items = [];
  const inspectHref = trigger.getAttribute("data-menu-href") ?? "";
  const repo = trigger.getAttribute("data-menu-repo") ?? "";
  const shortRepo = trigger.getAttribute("data-menu-short-repo") ?? repo;
  const refLabel = trigger.getAttribute("data-menu-ref") ?? repo;
  const extUrl = trigger.getAttribute("data-menu-url") ?? "";
  const runId = trigger.getAttribute("data-menu-run-id") ?? "";
  if (inspectHref) {
    items.push({ label: "Inspect details", run: () => rowMenuHooks.navigateTo?.(inspectHref) });
  }
  const sessHref = repo ? `/?view=sessions&repo=${encodeURIComponent(repo)}` : "/?view=sessions";
  items.push({ label: "Launch Terminal Session", run: () => rowMenuHooks.navigateTo?.(sessHref) });
  if (runId) {
    items.push({
      label: "Inspect run transcript",
      run: () => {
        const proxy = makeBtn("", "", {
          "data-inspect-run": runId,
          "data-inspect-repo": repo,
          "data-inspect-mode": "transcript",
        });
        document.body.appendChild(proxy);
        proxy.click();
        proxy.remove();
      },
    });
  }
  if (repo) {
    items.push({
      label: `Filter to ${shortRepo}`,
      run: () => {
        const next = new URL(window.location.href);
        next.searchParams.set("repo", repo);
        next.searchParams.delete("page");
        next.searchParams.delete("open");
        rowMenuHooks.navigateTo?.(next.href);
      },
    });
  }
  if (refLabel) {
    items.push({
      label: "Copy reference",
      run: () => {
        void navigator.clipboard
          ?.writeText(refLabel)
          .then(() => rowMenuHooks.showToast?.(`Copied ${refLabel}.`, "ok"))
          .catch(() => rowMenuHooks.showToast?.("Clipboard write unavailable.", "warn"));
      },
    });
  }
  if (extUrl.startsWith("https://")) {
    items.push({ label: "Open on GitHub", href: extUrl });
  }
  return items;
}

function toggleRowActionMenu(trigger) {
  const menu = byId("row-action-menu");
  if (!(menu instanceof HTMLElement)) return;
  const wasExpanded = trigger.getAttribute("aria-expanded") === "true";
  closeAllPopovers();
  if (wasExpanded) return;
  menu.replaceChildren();
  for (const item of buildRowMenuItems(trigger)) {
    if (item.href) {
      const link = makeExternalLink(item.label, item.href);
      link.className = "row-menu-item";
      link.setAttribute("role", "menuitem");
      link.addEventListener("click", () => closeAllPopovers());
      menu.appendChild(link);
    } else {
      const btn = makeBtn(item.label, "row-menu-item", { role: "menuitem" });
      btn.addEventListener("click", () => {
        closeOverlay("row-action-menu");
        item.run?.();
      });
      menu.appendChild(btn);
    }
  }
  positionMenuAtAnchor(menu, trigger);
  trigger.setAttribute("aria-expanded", "true");
  openOverlay({
    id: "row-action-menu",
    el: menu,
    modal: false,
    trigger,
    onClose: () => trigger.setAttribute("aria-expanded", "false"),
  });
}

export async function fetchFragment(fragHref, signal) {
  const res = await fetch(fragHref, {
    credentials: "same-origin",
    signal,
    headers: { Accept: "application/json, text/html" },
  });
  if (!res.ok) return { ok: false, status: res.status, fragment: null };
  const isJson = (res.headers.get("content-type") ?? "").includes("application/json");
  if (!isJson) return { ok: true, status: res.status, fragment: { html: await res.text() } };
  const p = (await res.json().catch(() => null)) ?? {};
  const s = (k) => (typeof p[k] === "string" ? p[k] : "");
  const fragment = {
    html: s("html"),
    title: s("title"),
    hub: s("hub"),
    hubLabel: s("hubLabel"),
    repo: s("repo"),
    railSummary: s("railSummary"),
  };
  return { ok: true, status: res.status, fragment };
}

export function restoreScrollAndFocus(targetUrl, currentMain, options, openOnly) {
  if (targetUrl.hash) {
    const el = byId(targetUrl.hash.slice(1));
    if (el instanceof HTMLElement) {
      el.focus({ preventScroll: false });
      el.scrollIntoView({ block: "nearest" });
    }
    return;
  }
  if (typeof options.restoreScrollY === "number") window.scrollTo(0, options.restoreScrollY);
  else if (options.pushState && !openOnly) {
    window.scrollTo(0, 0);
    currentMain.focus({ preventScroll: true });
  }
}

export function isOnlyOpenChanged(prevUrl, targetUrl) {
  if (!prevUrl || prevUrl.pathname !== targetUrl.pathname) return false;
  const a = new URLSearchParams(prevUrl.search);
  const b = new URLSearchParams(targetUrl.search);
  const changed = (a.get("open") ?? "") !== (b.get("open") ?? "");
  a.delete("open");
  b.delete("open");
  a.sort();
  b.sort();
  return changed && a.toString() === b.toString();
}

function syncBadgeCount(hubId, countRaw, tone) {
  const link = document.querySelector(`#topics a[data-hub="${hubId}"]`);
  if (!(link instanceof HTMLElement) || countRaw === undefined) return;
  const count = Number(countRaw);
  const existing = link.querySelector(".nav-count");
  if (!Number.isFinite(count) || count <= 0) {
    existing?.remove();
    return;
  }
  const el = existing ?? document.createElement("span");
  el.className = `nav-count ${tone}`;
  el.textContent = String(count);
  if (!existing) link.appendChild(el);
}

export function syncRailBadges(source) {
  if (!(source instanceof HTMLElement)) return;
  syncBadgeCount("needs-you", source.dataset.navNeedsYou, "warn");
  syncBadgeCount("system", source.dataset.navIncidents, "danger");
  const sysLink = document.querySelector('#topics a[data-hub="system"]');
  if (!(sysLink instanceof HTMLElement)) return;
  const incCount = Number(source.dataset.navIncidents ?? "0");
  const healthRed = source.dataset.navHealthRed === "true";
  const baseTone = source.dataset.baseTone ?? "ok";
  sysLink.dataset.systemAlert = String(incCount > 0 || healthRed || baseTone !== "ok");
  const dot = sysLink.querySelector(".nav-dot");
  if (incCount <= 0 && healthRed && !dot) {
    const span = document.createElement("span");
    span.className = "nav-dot danger";
    span.setAttribute("aria-hidden", "true");
    sysLink.appendChild(span);
  } else if ((incCount > 0 || !healthRed) && dot) {
    dot.remove();
  }
}

export function resolveSafeSameOriginUrl(rawHref) {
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

export function buildFragmentUrl(targetUrl) {
  const frag = new URL("/api/fragment", window.location.origin);
  frag.search = targetUrl.search;
  if (targetUrl.pathname === "/trends.html" && !frag.searchParams.has("view"))
    frag.searchParams.set("view", "delivery");
  return frag;
}

export function isSameCanonicalRoute(a, b) {
  if (!a || !b || a.pathname !== b.pathname) return false;
  const key = (u) => {
    const p = new URLSearchParams(u.search);
    const view = p.get("view") || (u.pathname === "/trends.html" ? "system" : "needs-you");
    const tab =
      p.get("tab") || (view === "sessions" ? "workspace" : view === "system" ? "incidents" : "");
    p.set("view", view);
    if (tab) p.set("tab", tab);
    return new URLSearchParams(
      [...p.entries()].filter(([, v]) => v !== "").sort(([x], [y]) => x.localeCompare(y)),
    ).toString();
  };
  return key(a) === key(b);
}

export function initShortcuts(hooks = {}) {
  rowMenuHooks = hooks;
  if (boundDocument === document) return;
  boundDocument = document;
  document.addEventListener("keydown", handleKeydown);
  document.addEventListener("click", (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;
    const menuTrigger = target.closest("[data-row-menu-trigger]");
    if (menuTrigger instanceof HTMLElement) {
      ev.preventDefault();
      ev.stopPropagation();
      toggleRowActionMenu(menuTrigger);
      return;
    }
    const trigger = target.closest("[data-open-shortcuts]");
    if (trigger) {
      ev.preventDefault();
      openShortcutsDialog(trigger);
      return;
    }
    if (target.closest("#shortcuts-close")) {
      closeOverlay("shortcuts");
    }
  });
}
