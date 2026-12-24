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

/** @type {Map<string, Promise<void>>} */
const loadedTags = new Map();

function loadTag(
  tag = /** @type {"link" | "script"} */ ("link"),
  attrs = /** @type {Record<string, string>} */ ({}),
) {
  const url = tag === "link" ? (attrs.href ?? "") : (attrs.src ?? "");
  const cached = loadedTags.get(url);
  if (cached) return cached;
  const q = tag === "link" ? `link[href="${url}"]` : `script[src="${url}"]`;
  if (document.querySelector(q)) {
    const done = Promise.resolve();
    loadedTags.set(url, done);
    return done;
  }
  const promise = new Promise((res, rej) => {
    const el = Object.assign(mk(tag), attrs, {
      onload: () => res(undefined),
      onerror: () => {
        loadedTags.delete(url);
        el.remove();
        rej(new Error(tag));
      },
    });
    document.head.appendChild(el);
    if (tag === "link") res(undefined);
  });
  loadedTags.set(url, promise);
  return promise;
}

/** @param {{ readonly fonts?: Record<string, string | null | undefined> } | null} profile */
export async function loadAssetsAndFonts(profile) {
  await loadTag("link", { rel: "stylesheet", href: "/vendor/xterm.min.css" });
  for (const f of ["xterm", "addon-fit", "addon-webgl", "addon-web-links"]) {
    await loadTag("script", { src: `/vendor/${f}.min.js` });
  }
  const fonts = profile?.fonts;
  if (!fonts || typeof FontFace === "undefined" || !document.fonts) return;
  const specs = [
    ["TerminalNerdRegular", fonts.regularUrl, "normal"],
    ["TerminalNerdRegular", fonts.italicUrl, "italic"],
    ["TerminalNerdFallback", fonts.fallbackRegularUrl, "normal"],
  ];
  await Promise.allSettled(
    specs
      .filter(([, u]) => typeof u === "string" && u.length > 0)
      .map(async ([fam, u, style]) => {
        const face = await new FontFace(String(fam), `url("${String(u)}")`, {
          style: String(style),
          weight: "400 700",
          display: "block",
        }).load();
        document.fonts.add(face);
      }),
  );
  await Promise.allSettled([
    document.fonts.load('16px "TerminalNerdRegular"'),
    document.fonts.load('16px "TerminalNerdFallback"'),
  ]);
}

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

/**
 * @param {HTMLElement} stage
 * @param {number} fontSize
 * @param {{ readonly drawBoldTextInBrightColors?: boolean; readonly theme?: Record<string, string> } | null} profile
 * @returns {{ readonly xterm: any; readonly fit: { fit: () => void } | null } | null}
 */
export function createMountedXterm(stage, fontSize, profile) {
  const g = /** @type {Record<string, any>} */ (/** @type {unknown} */ (window));
  const TermCtor = g.Terminal;
  if (!TermCtor) return null;
  const xterm = new TermCtor({
    fontFamily: '"TerminalNerdRegular", "TerminalNerdFallback", monospace',
    fontSize,
    lineHeight: 1.0,
    customGlyphs: true,
    allowProposedApi: true,
    drawBoldTextInBrightColors: profile?.drawBoldTextInBrightColors ?? true,
    theme: profile?.theme ?? { background: "#0C0C0C", foreground: "#CCCCCC" },
    cursorBlink: true,
  });
  const FitCtor = g.FitAddon?.FitAddon;
  const LinksCtor = g.WebLinksAddon?.WebLinksAddon;
  const WebglCtor = g.WebglAddon?.WebglAddon;
  const fit = FitCtor ? new FitCtor() : null;
  if (fit) xterm.loadAddon(fit);
  if (LinksCtor) xterm.loadAddon(new LinksCtor());
  xterm.open(stage);
  if (WebglCtor) tryRun(() => xterm.loadAddon(new WebglCtor()));
  fit?.fit();
  return { xterm, fit };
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

/** @param {HTMLElement} root @param {(sessionId: string) => void} [onSessionCreated] */
export async function mountInspectorActions(root, onSessionCreated) {
  const launchBtn = root.querySelector("[data-launch-terminal]");
  if (!(launchBtn instanceof HTMLElement) || launchBtn.dataset.termBound === "1") return;
  launchBtn.dataset.termBound = "1";
  launchBtn.addEventListener("click", (ev) => {
    ev.preventDefault();
    if (launchBtn.dataset.launching === "1") return;
    launchBtn.dataset.launching = "1";
    launchBtn.setAttribute("aria-busy", "true");
    const repo = root.dataset.itemRepo || launchBtn.dataset.itemRepo || "";
    const itemId = root.dataset.itemId || launchBtn.dataset.itemId || "";
    const title = root.dataset.itemTitle || itemId || repo || "Terminal session";
    const itemUrl = root.dataset.itemUrl || "";
    void apiJson("/api/session")
      .then((s) =>
        apiJson(
          "/api/sessions",
          "POST",
          {
            harnessId: "shell",
            environment: "wsl",
            ...(repo ? { repo } : {}),
            ...(itemId ? { itemId } : {}),
            ...(itemUrl ? { itemUrl } : {}),
            title: title.slice(0, 64),
          },
          /** @type {{ csrfToken?: string }} */ (s)?.csrfToken || "",
        ),
      )
      .then((created) => {
        const sid = /** @type {{ session?: { id?: string } }} */ (created)?.session?.id;
        if (typeof sid === "string" && sid) onSessionCreated?.(sid);
        const href = repo ? `/?view=sessions&repo=${encodeURIComponent(repo)}` : "/?view=sessions";
        window.dispatchEvent(
          new CustomEvent("ac:navigate", { cancelable: true, detail: { href } }),
        );
      })
      .catch((e) => {
        showInlineError(root, `Could not start terminal session: ${errMsg(e)}`);
      })
      .finally(() => {
        delete launchBtn.dataset.launching;
        launchBtn.removeAttribute("aria-busy");
      });
  });
}
