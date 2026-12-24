import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { isPlainObject } from "../terminal-shared.ts";
import {
  resolveTerminalColorScheme,
  stripJsonc,
  type XtermThemePalette,
} from "./terminal-schemes.ts";

export { stripJsonc };

interface TerminalFontDescriptors {
  readonly regularUrl: string | null;
  readonly italicUrl: string | null;
  readonly fallbackRegularUrl: string | null;
  readonly regularFile: string | null;
  readonly italicFile: string | null;
  readonly fallbackFile: string | null;
}

interface TerminalProfileResponse {
  readonly schemaVersion: 1;
  readonly source: string;
  readonly schemeName: string;
  readonly fontFace: string;
  readonly fontSizePt: number;
  readonly fontSizePx: number;
  readonly lineHeight: number;
  readonly intenseTextStyle: string;
  readonly drawBoldTextInBrightColors: boolean;
  readonly theme: XtermThemePalette;
  readonly fonts: TerminalFontDescriptors;
}

interface ResolvedTerminalFontFile {
  readonly filePath: string;
  readonly contentType: "font/ttf" | "font/otf";
}

/** Injectable overrides for reading Windows Terminal settings and host fonts. */
export interface TerminalProfileProviderOptions {
  readonly settingsPath?: string | undefined;
  readonly fontDirs?: readonly string[] | undefined;
  readonly windowsUsersRoot?: string | undefined;
  readonly homeDir?: string | undefined;
}

/** Provider serving terminal profile metadata and allowlisted host Nerd Fonts. */
export interface TerminalProfileProvider {
  readonly readTerminalProfile: () => TerminalProfileResponse;
  readonly resolveFontFile: (variant: string) => ResolvedTerminalFontFile | null;
  readonly reload: () => TerminalProfileResponse;
}

const IGNORED_WIN_USERS = new Set([
  "public",
  "default",
  "default user",
  "all users",
  "desktop.ini",
]);

function listWindowsUserDirs(usersRoot: string): readonly string[] {
  if (!existsSync(usersRoot)) return [];
  try {
    return readdirSync(usersRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !IGNORED_WIN_USERS.has(d.name.toLowerCase()))
      .map((d) => path.join(usersRoot, d.name));
  } catch {
    return [];
  }
}

function collectSettingsForUser(userDir: string): readonly string[] {
  const candidates: string[] = [];
  const pkgDir = path.join(userDir, "AppData", "Local", "Packages");
  if (existsSync(pkgDir)) {
    try {
      for (const entry of readdirSync(pkgDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.startsWith("Microsoft.WindowsTerminal")) continue;
        const p = path.join(pkgDir, entry.name, "LocalState", "settings.json");
        if (existsSync(p)) candidates.push(p);
      }
    } catch {
      void 0;
    }
  }
  const unpackaged = path.join(
    userDir,
    "AppData",
    "Local",
    "Microsoft",
    "Windows Terminal",
    "settings.json",
  );
  if (existsSync(unpackaged)) candidates.push(unpackaged);
  return candidates;
}

function locateWindowsTerminalSettings(usersRoot: string): string | null {
  const candidates = listWindowsUserDirs(usersRoot).flatMap(collectSettingsForUser);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    try {
      return statSync(b).mtimeMs - statSync(a).mtimeMs;
    } catch {
      return 0;
    }
  });
  return candidates[0] ?? null;
}

interface FontFileEntry {
  readonly name: string;
  readonly fullPath: string;
}

function listCandidateFontFiles(dirs: readonly string[]): readonly FontFileEntry[] {
  const files: FontFileEntry[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !/\.(?:ttf|otf)$/iu.test(entry.name)) continue;
        files.push({ name: entry.name, fullPath: path.join(dir, entry.name) });
      }
    } catch {
      void 0;
    }
  }
  return files;
}

function pickFontMatch(files: readonly FontFileEntry[], targetFace: string) {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/gu, "");
  const token = norm(targetFace);
  const matching = files.filter((f) => norm(f.name).includes(token));
  const regular =
    matching.find((f) => !/italic|bold|oblique/iu.test(f.name)) ??
    matching.find((f) => !/italic/iu.test(f.name)) ??
    matching[0] ??
    null;
  const italic =
    matching.find((f) => /italic/iu.test(f.name) && !/bold/iu.test(f.name)) ??
    matching.find((f) => /italic/iu.test(f.name)) ??
    null;
  const fallback =
    files.find((f) => /meslolgsnerdfont[-_.]?regular/iu.test(f.name)) ??
    files.find((f) => /nerdfont.*regular/iu.test(f.name)) ??
    files.find((f) => /cascadiacodenf/iu.test(f.name) && !/italic/iu.test(f.name)) ??
    regular;
  return { regular, italic, fallback };
}

function pickProfileOverride(settings: Record<string, unknown>): Record<string, unknown> {
  const profiles = isPlainObject(settings.profiles) ? settings.profiles : null;
  const list = Array.isArray(profiles?.list) ? profiles.list.filter(isPlainObject) : [];
  const wsl = list.find(
    (p) =>
      !p.hidden &&
      (p.source === "Microsoft.WSL" ||
        p.source === "Windows.Terminal.Wsl" ||
        /\b(?:ubuntu|wsl|bash)\b/iu.test(String(p.name ?? ""))),
  );
  if (wsl && (wsl.font || wsl.colorScheme || wsl.intenseTextStyle)) return wsl;
  const defGuid = typeof settings.defaultProfile === "string" ? settings.defaultProfile : "";
  return defGuid ? (list.find((p) => p.guid === defGuid) ?? {}) : {};
}

function readSettingsObject(settingsPath: string | null): Record<string, unknown> {
  if (!settingsPath || !existsSync(settingsPath)) return {};
  try {
    const parsed = JSON.parse(stripJsonc(readFileSync(settingsPath, "utf8"))) as unknown;
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function extractTypography(defaults: Record<string, unknown>, override: Record<string, unknown>) {
  const merged = {
    ...(isPlainObject(defaults.font) ? defaults.font : {}),
    ...(isPlainObject(override.font) ? override.font : {}),
  };
  const fontFace =
    typeof merged.face === "string" && merged.face.trim() ? merged.face.trim() : "Cascadia Mono NF";
  const fontSizePt =
    typeof merged.size === "number" && Number.isFinite(merged.size) && merged.size >= 8
      ? merged.size
      : 12;
  const intenseTextStyle =
    typeof override.intenseTextStyle === "string"
      ? override.intenseTextStyle
      : typeof defaults.intenseTextStyle === "string"
        ? defaults.intenseTextStyle
        : "all";
  return { fontFace, fontSizePt, intenseTextStyle };
}

function buildFontDescriptors(matched: ReturnType<typeof pickFontMatch>) {
  const allowlistedFontPaths = Object.freeze({
    regular: matched.regular?.fullPath ?? null,
    italic: matched.italic?.fullPath ?? null,
    fallback: matched.fallback?.fullPath ?? null,
  });
  const fonts: TerminalFontDescriptors = Object.freeze({
    regularUrl: allowlistedFontPaths.regular ? "/api/terminal-font/regular" : null,
    italicUrl: allowlistedFontPaths.italic ? "/api/terminal-font/italic" : null,
    fallbackRegularUrl: allowlistedFontPaths.fallback ? "/api/terminal-font/fallback" : null,
    regularFile: matched.regular?.name ?? null,
    italicFile: matched.italic?.name ?? null,
    fallbackFile: matched.fallback?.name ?? null,
  });
  return { allowlistedFontPaths, fonts };
}

/** Create a dynamic Windows Terminal settings and host Nerd Font provider. */
export function createTerminalProfileProvider(
  options: TerminalProfileProviderOptions = {},
): TerminalProfileProvider {
  const usersRoot = options.windowsUsersRoot ?? "/mnt/c/Users";
  const homeDir = options.homeDir ?? os.homedir();
  let cached: {
    readonly profile: TerminalProfileResponse;
    readonly allowlistedFontPaths: Readonly<
      Record<"regular" | "italic" | "fallback", string | null>
    >;
  } | null = null;

  function load(): TerminalProfileResponse {
    const settingsPath = options.settingsPath ?? locateWindowsTerminalSettings(usersRoot);
    const settings = readSettingsObject(settingsPath);
    const profiles = isPlainObject(settings.profiles) ? settings.profiles : {};
    const defaults = isPlainObject(profiles.defaults) ? profiles.defaults : {};
    const override = pickProfileOverride(settings);
    const { fontFace, fontSizePt, intenseTextStyle } = extractTypography(defaults, override);
    const { schemeName, theme } = resolveTerminalColorScheme(
      override.colorScheme ?? defaults.colorScheme ?? "Campbell",
      settings.schemes,
    );
    const fontDirs = options.fontDirs ?? [
      "/mnt/c/Windows/Fonts",
      ...listWindowsUserDirs(usersRoot).map((u) =>
        path.join(u, "AppData", "Local", "Microsoft", "Windows", "Fonts"),
      ),
      path.join(homeDir, ".local", "share", "fonts"),
    ];
    const { allowlistedFontPaths, fonts } = buildFontDescriptors(
      pickFontMatch(listCandidateFontFiles(fontDirs), fontFace),
    );
    const profile: TerminalProfileResponse = Object.freeze({
      schemaVersion: 1 as const,
      source: settingsPath ?? "builtin-default",
      schemeName,
      fontFace,
      fontSizePt,
      fontSizePx: Math.round(fontSizePt * (96 / 72)),
      lineHeight: 1.0,
      intenseTextStyle,
      drawBoldTextInBrightColors: intenseTextStyle === "all" || intenseTextStyle === "bright",
      theme,
      fonts,
    });
    cached = { profile, allowlistedFontPaths };
    return profile;
  }

  return Object.freeze({
    readTerminalProfile: () => (cached ? cached.profile : load()),
    resolveFontFile: (variant: string) => {
      if (variant !== "regular" && variant !== "italic" && variant !== "fallback") return null;
      if (!cached) load();
      const filePath = cached?.allowlistedFontPaths[variant] ?? null;
      if (!filePath || !existsSync(filePath)) return null;
      const contentType = filePath.toLowerCase().endsWith(".otf") ? "font/otf" : "font/ttf";
      return Object.freeze({ filePath, contentType });
    },
    reload: load,
  });
}
