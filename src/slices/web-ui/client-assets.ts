/**
 * Allowlisted static asset router for `/styles.css`, `/app.js`, and modular native browser ESM
 * modules under `/app/*.js` with `realpathSync` containment and in-memory caching.
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

const DEFAULT_CLIENT_DIR = path.resolve(import.meta.dirname, "client");
const CSS_TYPE = "text/css; charset=utf-8";
const JS_TYPE = "application/javascript; charset=utf-8";
const JSON_TYPE = "application/json; charset=utf-8";
const APP_ENTRY_SCRIPT = 'import { bootConsole } from "/app/main.js";\nbootConsole();\n';

const ALLOWED_CLIENT_MODULES: ReadonlySet<string> = new Set([
  "main.js",
  "prefs.js",
  "navigation.js",
  "live-sse.js",
  "inspector.js",
  "hil.js",
  "command-palette.js",
]);

interface ClientAssetResponse {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
}

interface ClientAssetRouterOptions {
  readonly getStylesheet?: (() => string) | undefined;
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
    body: JSON.stringify({ error: "Not Found" }),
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
 * Create an explicit allowlisted asset router serving `/styles.css`, `/app.js`, and `/app/<module>.js`.
 */
export function createClientAssetRouter(options: ClientAssetRouterOptions = {}): ClientAssetRouter {
  const clientDir = options.clientDir ?? DEFAULT_CLIENT_DIR;
  const cache = new Map<string, string>();
  const getStylesheet = options.getStylesheet ?? (() => "");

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

  const resolveAsset = (pathname: string): ClientAssetResponse | null => {
    if (pathname === "/styles.css") {
      return { status: 200, contentType: CSS_TYPE, body: getStylesheet() };
    }
    if (pathname === "/app.js") {
      return { status: 200, contentType: JS_TYPE, body: APP_ENTRY_SCRIPT };
    }
    if (!pathname.startsWith("/app/")) {
      return null;
    }
    const moduleName = pathname.slice("/app/".length);
    if (!ALLOWED_CLIENT_MODULES.has(moduleName)) {
      return notFoundAsset();
    }
    const body = readClientModule(moduleName);
    if (body === null) {
      return notFoundAsset();
    }
    return { status: 200, contentType: JS_TYPE, body };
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
