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
  n: "needs-you",
  i: "incidents",
  h: "health-waste",
  s: "sessions",
  o: "needs-you",
  p: "pulls",
  r: "health-waste",
  d: "delivery",
  l: "live",
  x: "diagnostics",
});

let chordTimer = null;
let initialized = false;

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

function navigateToHub(hubId) {
  const link = document.querySelector(`#topics a[data-hub="${hubId}"]`);
  const href = link instanceof HTMLAnchorElement ? link.href : `/?view=${hubId}`;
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
  if (ev.metaKey || ev.ctrlKey || ev.altKey || isEditableTarget(ev.target)) {
    disarmChord();
    return;
  }
  if ((document.querySelector("dialog[open]") || hasModalOverlay()) && ev.key !== "?") return;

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
        closeAllPopovers();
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

export function initShortcuts(hooks = {}) {
  rowMenuHooks = hooks;
  if (initialized) return;
  initialized = true;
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
