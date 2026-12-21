import { closeOverlay, hasModalOverlay, isOverlayOpen, openOverlay } from "./overlays.js";

const GO_HUB_MAP = Object.freeze({
  o: "overview",
  p: "pulls",
  r: "repositories",
  d: "delivery",
  s: "spend",
  l: "live",
  x: "diagnostics",
});

let chordArmed = false;
let chordTimer = null;
let initialized = false;

function isEditableTarget(target) {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable ||
    target.hasAttribute("contenteditable")
  );
}

function disarmChord() {
  chordArmed = false;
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

export function openShortcutsDialog(trigger = null) {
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
  if (chordArmed) {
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
    chordArmed = true;
    chordTimer = window.setTimeout(disarmChord, 900);
  }
}

export function initShortcuts() {
  if (initialized) return;
  initialized = true;
  document.addEventListener("keydown", handleKeydown);
  document.addEventListener("click", (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;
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
