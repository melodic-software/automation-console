const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

const overlayStack = [];
const exitTransitions = new WeakMap();
let initialized = false;

export function byId(id) {
  return document.getElementById(id);
}

export function fieldValue(id) {
  const field = byId(id);
  return field instanceof HTMLInputElement || field instanceof HTMLSelectElement
    ? field.value
    : undefined;
}

export function makeEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = String(text);
  return node;
}

export function safeHttpsUrl(raw) {
  if (typeof raw !== "string") return null;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function setHidden(id, hidden) {
  const el = byId(id);
  if (el instanceof HTMLElement) el.hidden = hidden;
}

export function makeBtn(label, cls, attrs = {}) {
  const btn = Object.assign(makeEl("button", cls, label), { type: "button" });
  for (const [k, v] of Object.entries(attrs)) if (v) btn.setAttribute(k, String(v));
  return btn;
}

export function makeExternalLink(label, href) {
  return Object.assign(makeEl("a", "action-link", label), {
    href,
    target: "_blank",
    rel: "noopener noreferrer",
  });
}

export function adoptChildren(target, source) {
  target.replaceChildren(...[...source.childNodes].map((n) => document.adoptNode(n)));
}

export function appendUniqueLinks(container, tuples) {
  const seen = new Set();
  for (const [label, url, ariaLabel] of tuples) {
    const safe = safeHttpsUrl(url);
    if (!safe || seen.has(safe)) continue;
    seen.add(safe);
    const a = makeExternalLink(label || "Link", safe);
    if (ariaLabel) a.setAttribute("aria-label", ariaLabel);
    container.appendChild(a);
  }
}

export function isFrozenMotion() {
  return (
    document.documentElement.dataset.frozenMotion === "true" ||
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
  );
}

function getFocusable(root) {
  if (!(root instanceof HTMLElement)) return [];
  return [...root.querySelectorAll(FOCUSABLE_SELECTOR)]
    .filter((el) => el instanceof HTMLElement)
    .filter((el) => !el.hidden && !el.closest("[hidden]"));
}

function syncBackgroundInert() {
  const hasModal = hasModalOverlay();
  for (const el of document.querySelectorAll(".shell, header.topbar")) {
    if (el instanceof HTMLElement) el.inert = hasModal;
  }
}

function cancelExitTransition(el) {
  if (!(el instanceof HTMLElement)) return;
  const pending = exitTransitions.get(el);
  if (pending) {
    pending.controller.abort();
    window.clearTimeout(pending.timerId);
    exitTransitions.delete(el);
  }
  delete el.dataset.transitioning;
}

function hideWithTransition(el) {
  if (!(el instanceof HTMLElement) || el.hidden) return;
  cancelExitTransition(el);
  if (isFrozenMotion()) {
    el.hidden = true;
    return;
  }
  el.dataset.transitioning = "exiting";
  const controller = new AbortController();
  const finish = () => {
    if (exitTransitions.get(el)?.controller !== controller) return;
    exitTransitions.delete(el);
    controller.abort();
    if (el.dataset.transitioning !== "exiting") return;
    delete el.dataset.transitioning;
    el.hidden = true;
  };
  const onEnd = (ev) => {
    if (!ev?.target || ev.target === el) finish();
  };
  el.addEventListener("transitionend", onEnd, { signal: controller.signal });
  const timerId = window.setTimeout(finish, 160);
  exitTransitions.set(el, { controller, timerId });
}

function restoreTriggerFocus(trigger) {
  if (trigger instanceof HTMLElement && trigger.isConnected) {
    trigger.focus();
  }
}

export function openOverlay(entry) {
  if (!entry?.id || !(entry.el instanceof HTMLElement)) return;
  removeStackEntry(entry.id);

  const trigger =
    entry.trigger instanceof HTMLElement
      ? entry.trigger
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

  const record = {
    id: entry.id,
    el: entry.el,
    backdrop: entry.backdrop instanceof HTMLElement ? entry.backdrop : null,
    modal: Boolean(entry.modal),
    keepMounted: Boolean(entry.keepMounted),
    trigger,
    onClose: typeof entry.onClose === "function" ? entry.onClose : null,
  };

  cancelExitTransition(record.el);
  record.el.removeAttribute?.("aria-hidden");
  if (record.el instanceof HTMLDialogElement) {
    if (!record.el.open) record.el.showModal();
  } else {
    record.el.hidden = false;
  }
  if (record.backdrop) {
    cancelExitTransition(record.backdrop);
    record.backdrop.hidden = false;
  }

  overlayStack.push(record);
  syncBackgroundInert();

  const focusTarget =
    entry.initialFocus instanceof HTMLElement ? entry.initialFocus : getFocusable(record.el)[0];
  if (focusTarget instanceof HTMLElement) focusTarget.focus();
}

export function hasModalOverlay() {
  return overlayStack.some((item) => item.modal);
}

export function closeOverlay(id, options = {}) {
  const record = removeStackEntry(id);
  if (!record) return false;

  if (!record.keepMounted) {
    if (record.el instanceof HTMLDialogElement) {
      if (record.el.open) record.el.close();
    } else if (options.immediate) {
      cancelExitTransition(record.el);
      record.el.hidden = true;
    } else {
      record.el.setAttribute("aria-hidden", "true");
      hideWithTransition(record.el);
    }
  }
  if (record.backdrop) {
    if (options.immediate) {
      cancelExitTransition(record.backdrop);
      record.backdrop.hidden = true;
    } else {
      hideWithTransition(record.backdrop);
    }
  }

  syncBackgroundInert();
  record.onClose?.();
  const { restoreFocus = true } = options;
  if (restoreFocus) restoreTriggerFocus(record.trigger);
  return true;
}

export function closeTopOverlay(options = {}) {
  const top = overlayStack.at(-1);
  if (!top) return false;
  return closeOverlay(top.id, options);
}

export function isOverlayOpen(id) {
  return overlayStack.some((item) => item.id === id);
}

export function closeAllPopovers(options = {}) {
  let closed = false;
  for (const pop of document.querySelectorAll("[data-popover], #row-action-menu")) {
    if (!(pop instanceof HTMLElement) || (pop.hidden && !pop.dataset.transitioning)) continue;
    if (!pop.hidden && pop.dataset.transitioning !== "exiting") closed = true;
    if (isOverlayOpen(pop.id)) closeOverlay(pop.id, { restoreFocus: false, ...options });
    else {
      cancelExitTransition(pop);
      pop.hidden = true;
    }
  }
  for (const btn of document.querySelectorAll("[data-popover-trigger], [data-row-menu-trigger]"))
    btn.setAttribute("aria-expanded", "false");
  return closed;
}

function removeStackEntry(id) {
  const idx = overlayStack.findIndex((item) => item.id === id);
  return idx >= 0 ? overlayStack.splice(idx, 1)[0] : null;
}

function applyMobileNavState({ nav, toggle, backdrop }, open) {
  for (const el of [nav, backdrop]) {
    if (!(el instanceof HTMLElement)) continue;
    el.dataset.open = String(open);
    el.classList.toggle("open", open);
  }
  toggle?.setAttribute("aria-expanded", String(open));
}

export function setMobileNavOpen(open) {
  const nav = byId("topics");
  const toggle = byId("mobile-nav-toggle");
  const backdrop = document.querySelector(".rail-backdrop");
  if (nav instanceof HTMLElement) {
    cancelExitTransition(nav);
    nav.hidden = false;
  }
  applyMobileNavState({ nav, toggle, backdrop }, open);

  const prev = removeStackEntry("mobile-nav");
  if (!open) {
    if (prev && document.activeElement?.closest("#topics")) restoreTriggerFocus(prev.trigger);
    return;
  }
  if (!(nav instanceof HTMLElement)) return;
  overlayStack.push({
    id: "mobile-nav",
    el: nav,
    backdrop: null,
    modal: false,
    keepMounted: true,
    trigger: toggle instanceof HTMLElement ? toggle : null,
    onClose: () => applyMobileNavState({ nav, toggle, backdrop }, false),
  });
  const firstLink = getFocusable(nav)[0];
  if (firstLink instanceof HTMLElement) firstLink.focus();
}

function handleTabTrap(ev) {
  const top = overlayStack.at(-1);
  if (!top?.modal) return;
  const focusables = getFocusable(top.el);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (ev.shiftKey && (active === first || !top.el.contains(active))) {
    ev.preventDefault();
    last.focus();
  } else if (!ev.shiftKey && (active === last || !top.el.contains(active))) {
    ev.preventDefault();
    first.focus();
  }
}

function handleOverlayKeydown(ev) {
  if (ev.key === "Tab") {
    handleTabTrap(ev);
    return;
  }
  if (ev.key !== "Escape") return;
  if (overlayStack.length > 0) {
    ev.preventDefault();
    closeTopOverlay({ immediate: true });
    return;
  }
  if (closeAllPopovers({ immediate: true })) ev.preventDefault();
}

function handleBackdropClick(ev) {
  const target = ev.target;
  if (!(target instanceof Element)) return;
  const owner = overlayStack.find((item) => item.backdrop === target);
  if (owner) {
    closeOverlay(owner.id);
    return;
  }
  if (target.classList.contains("rail-backdrop")) {
    setMobileNavOpen(false);
    return;
  }
  if (target instanceof HTMLDialogElement) {
    const match = overlayStack.find((item) => item.el === target);
    if (match) closeOverlay(match.id);
    else if (target.open) target.close();
  }
}

export function handleOverlayTriggerClick(target, ev) {
  const popTrigger = target.closest("[data-popover-trigger]");
  if (popTrigger) {
    ev.preventDefault();
    const popId = popTrigger.getAttribute("data-popover-trigger") ?? "";
    const pop = byId(popId);
    const willOpen =
      pop instanceof HTMLElement ? pop.hidden || pop.dataset.transitioning === "exiting" : false;
    closeAllPopovers({ immediate: willOpen });
    if (pop instanceof HTMLElement && willOpen) {
      popTrigger.setAttribute("aria-expanded", "true");
      openOverlay({
        id: popId,
        el: pop,
        modal: false,
        trigger: popTrigger,
        onClose: () => popTrigger.setAttribute("aria-expanded", "false"),
      });
    }
    return true;
  }
  if (!target.closest("[data-popover], #row-action-menu, [data-row-menu-trigger]"))
    closeAllPopovers();
  if (target.closest("#mobile-nav-toggle")) {
    setMobileNavOpen(byId("topics")?.dataset.open !== "true");
    return true;
  }
  if (target.closest("#mobile-nav-close")) {
    setMobileNavOpen(false);
    return true;
  }
  return false;
}

export function initOverlays() {
  if (initialized) return;
  initialized = true;
  window.addEventListener("keydown", handleOverlayKeydown, true);
  document.addEventListener("click", handleBackdropClick);
  window.addEventListener("ac:overlay-open", (ev) => {
    if (!(ev instanceof CustomEvent) || !ev.detail) return;
    ev.preventDefault();
    openOverlay(ev.detail);
  });
  window.addEventListener("ac:overlay-close", (ev) => {
    if (!(ev instanceof CustomEvent) || !ev.detail?.id) return;
    ev.preventDefault();
    closeOverlay(ev.detail.id, ev.detail.options ?? {});
  });
  for (const dialog of document.querySelectorAll("dialog.modal")) {
    dialog.addEventListener("cancel", (ev) => {
      const match = overlayStack.find((item) => item.el === dialog);
      if (match) {
        ev.preventDefault();
        closeOverlay(match.id);
      }
    });
  }
}
