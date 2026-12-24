import { existsSync, readFileSync, realpathSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";

import { buildHttpErrorPayload, JSON_TYPE } from "./http-errors.ts";
import { resolveContainedFile } from "./run-artifacts-store.ts";

const DEFAULT_CLIENT_DIR = path.resolve(import.meta.dirname, "client");
const DEFAULT_TERMINAL_ASSETS_DIR = path.resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "assets",
  "terminal",
);
const CSS_TYPE = "text/css; charset=utf-8";
const JS_TYPE = "application/javascript; charset=utf-8";
const SVG_TYPE = "image/svg+xml; charset=utf-8";
const APP_ENTRY_SCRIPT =
  'import { bootConsole } from "/app/main.js";\nimport { initTerminalWorkspace } from "/app/terminal-workspace.js";\nbootConsole();\ninitTerminalWorkspace();\n';
const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><rect x="1" y="1" width="30" height="30" rx="7" fill="#0d1117" stroke="#225e52" stroke-width="1.5"/><rect x="7" y="7" width="18" height="4.5" rx="1.2" fill="#5eead4"/><rect x="7" y="13.75" width="12.5" height="4.5" rx="1.2" fill="#5eead4"/><rect x="7" y="20.5" width="7" height="4.5" rx="1.2" fill="#5eead4"/></svg>\n';
const NOISE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.8" numOctaves="2" stitchTiles="stitch"/></filter><rect width="128" height="128" filter="url(#n)"/></svg>\n';
const STATIC_SVG_ASSETS: ReadonlyMap<string, string> = new Map([
  ["/favicon.svg", FAVICON_SVG],
  ["/noise.svg", NOISE_SVG],
]);

const ALLOWED_CLIENT_MODULES: ReadonlySet<string> = new Set([
  "main.js",
  "prefs.js",
  "navigation.js",
  "live-cards.js",
  "live-sse.js",
  "inspector.js",
  "hil.js",
  "command-palette.js",
  "overlays.js",
  "hil-validation.js",
  "sparkline-tooltip.js",
  "shortcuts.js",
]);

const ALLOWED_TS_CLIENT_MODULES: ReadonlyMap<string, string> = new Map([
  ["terminal-workspace.js", "terminal-workspace.ts"],
]);
const EXTRA_CLIENT_JS_MODULES: ReadonlySet<string> = new Set([
  "terminal-stage.js",
  "terminal-fs-picker.js",
  "terminal-toolbar.js",
  "terminal-workspace-helpers.js",
  "terminal-xterm.js",
  "terminal-session-modal.js",
  "entity-evidence.js",
  "entity-sections.js",
  "entity-inspector.js",
  "entity-issue-modals.js",
  "ad-hoc-modal.js",
  "run-tracker.js",
]);

const ALLOWED_VENDOR_ASSETS: ReadonlyMap<string, string> = new Map([
  ["xterm.min.css", CSS_TYPE],
  ["xterm.min.js", JS_TYPE],
  ["addon-fit.min.js", JS_TYPE],
  ["addon-webgl.min.js", JS_TYPE],
  ["addon-web-links.min.js", JS_TYPE],
]);

interface ClientAssetResponse {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
}

interface ClientAssetRouterOptions {
  readonly getStylesheet?: (() => string) | undefined;
  readonly getReportStylesheet?: (() => string) | undefined;
  readonly clientDir?: string | undefined;
  readonly terminalAssetsDir?: string | undefined;
}

interface ClientAssetRouter {
  readonly resolveAsset: (pathname: string) => ClientAssetResponse | null;
  readonly listClientModulePaths: () => readonly string[];
}

function notFoundAsset(): ClientAssetResponse {
  return {
    status: 404,
    contentType: JSON_TYPE,
    body: JSON.stringify(buildHttpErrorPayload({ code: "NOT_FOUND", message: "Not Found" })),
  };
}

function resolveRealDir(rawDir: string): string | null {
  try {
    return existsSync(rawDir) ? realpathSync(rawDir) : null;
  } catch {
    return null;
  }
}

/** Create the static stylesheet, client ESM module, and vendored terminal asset router. */
export function createClientAssetRouter(options: ClientAssetRouterOptions = {}): ClientAssetRouter {
  const clientDir = options.clientDir ?? DEFAULT_CLIENT_DIR;
  const terminalAssetsDir = options.terminalAssetsDir ?? DEFAULT_TERMINAL_ASSETS_DIR;
  const cache = new Map<string, string>();
  const getStylesheet = options.getStylesheet ?? (() => "");
  const getReportStylesheet = options.getReportStylesheet ?? (() => "");

  const readContainedText = (dir: string, fileName: string, cacheKey: string): string | null => {
    const cached = cache.get(cacheKey);
    if (cached !== undefined) return cached;
    const baseReal = resolveRealDir(dir);
    if (!baseReal) return null;
    const target = resolveContainedFile(baseReal, fileName);
    if (target.kind !== "ok") return null;
    try {
      const content = readFileSync(target.realPath, "utf8");
      cache.set(cacheKey, content);
      return content;
    } catch {
      return null;
    }
  };

  const readStrippedTsModule = (tsName: string): string | null => {
    const cacheKey = `ts:${tsName}`;
    const cached = cache.get(cacheKey);
    if (cached !== undefined) return cached;
    const raw = readContainedText(clientDir, tsName, `raw:${tsName}`);
    if (raw === null) return null;
    const stripped = stripTypeScriptTypes(raw);
    cache.set(cacheKey, stripped);
    return stripped;
  };

  const resolveStaticAsset = (pathname: string): ClientAssetResponse | null => {
    if (pathname === "/styles.css") {
      return { status: 200, contentType: CSS_TYPE, body: getStylesheet() };
    }
    if (pathname === "/report.css") {
      return { status: 200, contentType: CSS_TYPE, body: getReportStylesheet() };
    }
    if (pathname === "/favicon.ico") {
      return { status: 204, contentType: "", body: "" };
    }
    const svg = STATIC_SVG_ASSETS.get(pathname);
    if (svg !== undefined) {
      return { status: 200, contentType: SVG_TYPE, body: svg };
    }
    return pathname === "/app.js"
      ? { status: 200, contentType: JS_TYPE, body: APP_ENTRY_SCRIPT }
      : null;
  };

  const resolveVendorAsset = (pathname: string): ClientAssetResponse | null => {
    if (!pathname.startsWith("/vendor/")) return null;
    const fileName = pathname.slice("/vendor/".length);
    const contentType = ALLOWED_VENDOR_ASSETS.get(fileName);
    if (!contentType) return notFoundAsset();
    const body = readContainedText(terminalAssetsDir, fileName, `vendor:${fileName}`);
    return body === null ? notFoundAsset() : { status: 200, contentType, body };
  };

  const resolveAppModule = (moduleName: string): ClientAssetResponse => {
    const tsFile = ALLOWED_TS_CLIENT_MODULES.get(moduleName);
    const body = tsFile
      ? readStrippedTsModule(tsFile)
      : EXTRA_CLIENT_JS_MODULES.has(moduleName) || ALLOWED_CLIENT_MODULES.has(moduleName)
        ? readContainedText(clientDir, moduleName, `app:${moduleName}`)
        : null;
    return body === null ? notFoundAsset() : { status: 200, contentType: JS_TYPE, body };
  };

  const resolveAsset = (pathname: string): ClientAssetResponse | null => {
    const staticAsset = resolveStaticAsset(pathname);
    if (staticAsset !== null) return staticAsset;
    const vendorAsset = resolveVendorAsset(pathname);
    if (vendorAsset !== null) return vendorAsset;
    if (!pathname.startsWith("/app/")) return null;
    return resolveAppModule(pathname.slice("/app/".length));
  };

  const listClientModulePaths = (): readonly string[] => {
    const baseReal = resolveRealDir(clientDir);
    if (!baseReal) return Object.freeze([]);
    const paths: string[] = [];
    for (const name of ALLOWED_CLIENT_MODULES) {
      const resolved = resolveContainedFile(baseReal, name);
      if (resolved.kind === "ok") paths.push(resolved.realPath);
    }
    return Object.freeze(paths.sort((a, b) => a.localeCompare(b)));
  };

  return Object.freeze({ resolveAsset, listClientModulePaths });
}
