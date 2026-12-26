const HIL_CONFIG_FLAGS = "--hil-org / AUTOMATION_CONSOLE_HIL_ORG (or --hil-repo)";

/** @param {string} action */
export const formatClientHilHint = (action) =>
  `Read-only mode: configure ${HIL_CONFIG_FLAGS} to ${action}.`;

/** @type {ReadonlyMap<string, readonly [number, boolean]>} */
export const ZOOM_KEYS = new Map([
  ["+", [1, false]],
  ["=", [1, false]],
  ["-", [-1, false]],
  ["0", [0, true]],
]);

/** @param {() => void} fn */
export function tryRun(fn) {
  try {
    fn();
  } catch {
    void 0;
  }
}

/** @param {unknown} e */
export const errMsg = (e) => (e instanceof Error ? e.message : String(e));

/**
 * @param {string | undefined} raw
 * @returns {boolean}
 */
export function isSafeHttpUrl(raw) {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {string} [cls]
 * @param {string} [text]
 * @returns {HTMLElementTagNameMap[K]}
 */
export const mk = (tag, cls = "", text = "") =>
  Object.assign(
    document.createElement(tag),
    cls ? { className: cls } : {},
    text ? { textContent: text } : {},
  );

/**
 * @param {string} label
 * @param {string} cls
 * @param {() => void} onclick
 * @returns {HTMLButtonElement}
 */
export const mkBtn = (label, cls, onclick) =>
  Object.assign(mk("button", cls, label), { type: "button", onclick });

/**
 * @param {ReadonlyArray<readonly [string, string]>} items
 * @returns {HTMLSelectElement}
 */
export const mkSel = (items) => {
  const s = mk("select");
  for (const [value, text] of items) {
    s.appendChild(Object.assign(mk("option", "", text), { value }));
  }
  return s;
};

/**
 * @param {string} label
 * @param {HTMLElement} control
 * @returns {HTMLLabelElement}
 */
export const mkField = (label, control) => {
  const wrap = mk("label", "", label);
  wrap.appendChild(control);
  return wrap;
};

/**
 * @template T
 * @param {string} url
 * @param {string} [method]
 * @param {unknown} [body]
 * @param {string} [csrf]
 * @returns {Promise<T>}
 */
export async function apiJson(url, method = "GET", body, csrf = "") {
  /** @type {Record<string, string>} */
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const csrfEl = document.querySelector('input[name="_csrf"]');
  const token = csrf || (csrfEl instanceof HTMLInputElement ? csrfEl.value : "");
  if (token && method !== "GET") headers["X-Console-Token"] = token;
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(String(json?.error || `Request failed (${res.status})`));
  return json;
}

/** @param {string} href */
export function requestNavigation(href) {
  window.dispatchEvent(new CustomEvent("ac:navigate", { cancelable: true, detail: { href } }));
}

/** @type {(() => void) | null} */
let activePopoverCleanup = null;

export function closeActivePopover() {
  activePopoverCleanup?.();
  activePopoverCleanup = null;
  document.querySelector(".ac-term-popover")?.remove();
}

/**
 * @param {HTMLElement} anchor
 * @param {readonly HTMLElement[]} children
 * @returns {HTMLElement}
 */
export function openPopover(anchor, children) {
  closeActivePopover();
  const pop = mk("div", "ac-term-popover");
  const r = anchor.getBoundingClientRect();
  pop.setAttribute("role", "dialog");
  pop.style.cssText = `position:fixed;top:${Math.round(r.bottom + 6)}px;left:${Math.max(12, Math.round(r.left))}px`;
  pop.append(...children);
  document.body.appendChild(pop);
  /** @param {KeyboardEvent} ev */
  const onKey = (ev) => {
    if (ev.key === "Escape") closeActivePopover();
  };
  /** @param {MouseEvent} ev */
  const onDocClick = (ev) => {
    const t = ev.target;
    if (t instanceof Node && !pop.contains(t) && !anchor.contains(t)) closeActivePopover();
  };
  document.addEventListener("keydown", onKey);
  setTimeout(() => document.addEventListener("click", onDocClick), 0);
  activePopoverCleanup = () => {
    document.removeEventListener("keydown", onKey);
    document.removeEventListener("click", onDocClick);
  };
  return pop;
}

/**
 * @param {HTMLElement | null} container
 * @param {string} message
 */
export function showInlineError(container, message) {
  if (!container) return;
  let el = container.querySelector(".ac-term-error");
  if (!el) {
    el = mk("p", "ac-term-error");
    el.setAttribute("role", "alert");
    container.prepend(el);
  }
  el.textContent = message;
}

/**
 * @param {{ readonly type?: string; readonly state?: string; readonly message?: string; readonly lastErrorOutput?: string; readonly exitCode?: number | null }} frame
 * @returns {string}
 */
export function describeSessionEnd(frame) {
  const { type, state, message, lastErrorOutput, exitCode } = frame;
  if (type !== "error" && (state !== "exited" || exitCode === 0)) return "";
  if (type !== "error" && typeof exitCode !== "number") {
    const output = lastErrorOutput ? ` Last output: ${lastErrorOutput}` : "";
    return `Session exited, but its exit code is unknown, so it may have failed.${output}`;
  }
  return message || lastErrorOutput || `Session ${state || "error"}`;
}

const TERM_MODAL_OVERLAY_ID = "ac-term-modal";

/**
 * @param {HTMLElement} content
 * @returns {HTMLDivElement}
 */
export function openModalShell(content) {
  window.dispatchEvent(
    new CustomEvent("ac:overlay-close", {
      cancelable: true,
      detail: { id: TERM_MODAL_OVERLAY_ID, options: { immediate: true, restoreFocus: false } },
    }),
  );
  document.querySelector(".ac-term-modal-backdrop")?.remove();
  const ac = new AbortController();
  const backdrop = mk("div", "ac-term-modal-backdrop");
  const modal = mk("div", "ac-term-modal");
  modal.style.maxWidth = "720px";
  modal.tabIndex = -1;
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.appendChild(content);
  backdrop.appendChild(modal);
  const origRemove = backdrop.remove.bind(backdrop);
  let closed = false;
  const cleanupDom = () => {
    if (closed) return;
    closed = true;
    ac.abort();
    origRemove();
  };
  backdrop.remove = () => {
    if (closed) return;
    window.dispatchEvent(
      new CustomEvent("ac:overlay-close", {
        cancelable: true,
        detail: { id: TERM_MODAL_OVERLAY_ID, options: { immediate: true } },
      }),
    );
    cleanupDom();
  };
  let downOnBackdrop = false;
  backdrop.addEventListener(
    "pointerdown",
    (ev) => {
      downOnBackdrop = ev.target === backdrop;
    },
    { signal: ac.signal },
  );
  backdrop.addEventListener(
    "click",
    (ev) => {
      if (downOnBackdrop && ev.target === backdrop) backdrop.remove();
      downOnBackdrop = false;
    },
    { signal: ac.signal },
  );
  document.body.appendChild(backdrop);
  const openEv = new CustomEvent("ac:overlay-open", {
    cancelable: true,
    detail: {
      id: TERM_MODAL_OVERLAY_ID,
      el: modal,
      modal: true,
      keepMounted: true,
      onClose: cleanupDom,
    },
  });
  if (window.dispatchEvent(openEv)) {
    document.addEventListener(
      "keydown",
      (ev) => {
        if (ev.key === "Escape") backdrop.remove();
      },
      { signal: ac.signal },
    );
  }
  queueMicrotask(() => {
    if (!backdrop.isConnected || modal.contains(document.activeElement)) return;
    const first = modal.querySelector(
      "input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href]",
    );
    if (first instanceof HTMLElement) first.focus();
    else modal.focus();
  });
  return backdrop;
}

/**
 * @param {HTMLElement | null} container
 * @param {string} message
 */
export function showInlineNotice(container, message) {
  if (!container) return;
  let el = container.querySelector(".ac-term-notice");
  if (!el) {
    el = mk("p", "ac-term-notice");
    el.setAttribute("role", "status");
    container.prepend(el);
  }
  el.textContent = message;
}

/**
 * @param {string} socketName
 * @param {string} tmuxName
 * @returns {string}
 */
export function buildTmuxAttachCommand(socketName, tmuxName) {
  return `tmux -u -L ${socketName || "ac-console"} attach-session -t ${tmuxName}`;
}

/**
 * @param {HTMLElement} root
 * @param {HTMLElement} launchBtn
 */
function buildInspectorPrefill(root, launchBtn) {
  const repo = root.dataset.itemRepo || launchBtn.dataset.itemRepo || "";
  const itemId = root.dataset.itemId || launchBtn.dataset.itemId || "";
  const itemTitle = root.dataset.itemTitle || "";
  const title = (itemTitle || itemId || repo || "Terminal session").slice(0, 64);
  const itemUrl = root.dataset.itemUrl || "";
  const summaryParts = [repo, itemId, itemTitle].filter(Boolean).join(" - ");
  const initialPrompt = summaryParts
    ? `Investigate ${summaryParts}${itemUrl ? ` (${itemUrl})` : ""}`
    : "";
  return {
    ...(repo ? { repo } : {}),
    ...(itemId ? { itemId } : {}),
    ...(itemTitle ? { itemTitle } : {}),
    ...(itemUrl ? { itemUrl } : {}),
    title,
    ...(initialPrompt ? { initialPrompt } : {}),
  };
}

/**
 * @param {HTMLElement} root
 * @param {(prefill: {
 *   readonly repo?: string;
 *   readonly itemId?: string;
 *   readonly itemTitle?: string;
 *   readonly itemUrl?: string;
 *   readonly title?: string;
 *   readonly initialPrompt?: string;
 * }, anchorRoot: HTMLElement) => Promise<void> | void} onLaunchRequest
 */
export function mountInspectorActions(root, onLaunchRequest) {
  const launchBtn = root.querySelector("[data-launch-terminal]");
  if (!(launchBtn instanceof HTMLElement) || launchBtn.dataset.termBound === "1") return;
  launchBtn.dataset.termBound = "1";
  launchBtn.addEventListener("click", (ev) => {
    ev.preventDefault();
    if (launchBtn.dataset.launching === "1") return;
    launchBtn.dataset.launching = "1";
    launchBtn.setAttribute("aria-busy", "true");
    void Promise.resolve(onLaunchRequest(buildInspectorPrefill(root, launchBtn), root))
      .catch((e) => {
        showInlineError(root, `Could not open terminal launcher: ${errMsg(e)}`);
      })
      .finally(() => {
        delete launchBtn.dataset.launching;
        launchBtn.removeAttribute("aria-busy");
      });
  });
}
