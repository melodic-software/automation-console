import { mk, tryRun } from "./terminal-workspace-helpers.js";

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

/** @param {HTMLSpanElement} span @param {string} declaration */
function appendTerminalStyle(span, declaration) {
  span.style.cssText += `${declaration};`;
}

/** @param {any} core */
function installCspSafeDomRenderer(core) {
  if (!core?._createRenderer) return;
  const createRenderer = core._createRenderer.bind(core);
  core._createRenderer = () => {
    const renderer = createRenderer();
    if (renderer._rowFactory) renderer._rowFactory._addStyle = appendTerminalStyle;
    return renderer;
  };
}

function terminalDocumentWithConstructedStylesheets() {
  return new Proxy(document, {
    get(doc, key) {
      if (key === "createElement")
        /** @param {string} tag @param {ElementCreationOptions} [options] */
        return (tag, options) => {
          if (tag !== "style") return doc.createElement(tag, options);
          const marker = doc.createComment("xterm stylesheet");
          const sheet = new CSSStyleSheet();
          doc.adoptedStyleSheets.push(sheet);
          Object.defineProperty(marker, "textContent", {
            set(css) {
              sheet.replaceSync(css);
            },
          });
          const remove = marker.remove.bind(marker);
          marker.remove = () => {
            doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((entry) => entry !== sheet);
            remove();
          };
          return marker;
        };
      const value = Reflect.get(doc, key);
      return typeof value === "function" ? value.bind(doc) : value;
    },
  });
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
    documentOverride: terminalDocumentWithConstructedStylesheets(),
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
  installCspSafeDomRenderer(xterm._core);
  xterm.open(stage);
  if (WebglCtor) tryRun(() => xterm.loadAddon(new WebglCtor()));
  fit?.fit();
  return { xterm, fit };
}
