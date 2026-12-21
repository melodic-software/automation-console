/**
 * Allowlisted static asset router for `/styles.css`, `/report.css`, `/favicon.svg`,
 * `/noise.svg`, `/app.js`, and modular native browser ESM modules under `/app/*.js`
 * with `realpathSync` containment and in-memory caching.
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

import { buildHttpErrorPayload } from "./http-errors.ts";

const DEFAULT_CLIENT_DIR = path.resolve(import.meta.dirname, "client");
const CSS_TYPE = "text/css; charset=utf-8";
const JS_TYPE = "application/javascript; charset=utf-8";
const JSON_TYPE = "application/json; charset=utf-8";
const SVG_TYPE = "image/svg+xml; charset=utf-8";
const APP_ENTRY_SCRIPT = 'import { bootConsole } from "/app/main.js";\nbootConsole();\n';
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

interface ClientAssetResponse {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
}

interface ClientAssetRouterOptions {
  readonly getStylesheet?: (() => string) | undefined;
  readonly getReportStylesheet?: (() => string) | undefined;
  readonly clientDir?: string | undefined;
}

interface ClientAssetRouter {
  readonly resolveAsset: (pathname: string) => ClientAssetResponse | null;
  readonly listClientModulePaths: () => readonly string[];
}

function isContainedRegularFile(baseReal: string, candidate: string): string | null {
  if (!existsSync(candidate)) return null;
  try {
    const targetReal = realpathSync(candidate);
    const prefix = baseReal.endsWith(path.sep) ? baseReal : `${baseReal}${path.sep}`;
    if (!targetReal.startsWith(prefix)) return null;
    return statSync(targetReal).isFile() ? targetReal : null;
  } catch {
    return null;
  }
}

function notFoundAsset(): ClientAssetResponse {
  return {
    status: 404,
    contentType: JSON_TYPE,
    body: JSON.stringify(buildHttpErrorPayload({ code: "NOT_FOUND", message: "Not Found" })),
  };
}

function resolveRealClientDir(rawDir: string): string | null {
  try {
    return existsSync(rawDir) ? realpathSync(rawDir) : null;
  } catch {
    return null;
  }
}

/**
 * Create an explicit allowlisted asset router serving `/styles.css`, `/report.css`,
 * `/favicon.svg`, `/favicon.ico` (`204`), `/noise.svg`, `/app.js`, and `/app/<module>.js`.
 */
export function createClientAssetRouter(options: ClientAssetRouterOptions = {}): ClientAssetRouter {
  const clientDir = options.clientDir ?? DEFAULT_CLIENT_DIR;
  const cache = new Map<string, string>();
  const getStylesheet = options.getStylesheet ?? (() => "");
  const getReportStylesheet = options.getReportStylesheet ?? (() => "");

  const readClientModule = (moduleName: string): string | null => {
    const cached = cache.get(moduleName);
    if (cached !== undefined) return cached;
    const baseReal = resolveRealClientDir(clientDir);
    if (!baseReal) return null;
    const target = isContainedRegularFile(baseReal, path.join(baseReal, moduleName));
    if (!target) return null;
    try {
      const content = readFileSync(target, "utf8");
      cache.set(moduleName, content);
      return content;
    } catch {
      return null;
    }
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

  const resolveAsset = (pathname: string): ClientAssetResponse | null => {
    const staticAsset = resolveStaticAsset(pathname);
    if (staticAsset !== null) return staticAsset;
    if (!pathname.startsWith("/app/")) return null;
    const moduleName = pathname.slice("/app/".length);
    if (!ALLOWED_CLIENT_MODULES.has(moduleName)) return notFoundAsset();
    const body = readClientModule(moduleName);
    return body === null ? notFoundAsset() : { status: 200, contentType: JS_TYPE, body };
  };

  const listClientModulePaths = (): readonly string[] => {
    const baseReal = resolveRealClientDir(clientDir);
    if (!baseReal) return Object.freeze([]);
    const paths: string[] = [];
    for (const name of ALLOWED_CLIENT_MODULES) {
      const resolved = isContainedRegularFile(baseReal, path.join(baseReal, name));
      if (resolved) paths.push(resolved);
    }
    return Object.freeze(paths.sort((a, b) => a.localeCompare(b)));
  };

  return Object.freeze({ resolveAsset, listClientModulePaths });
}
