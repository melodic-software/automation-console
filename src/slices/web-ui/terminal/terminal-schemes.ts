import { isPlainObject } from "../terminal-shared.ts";

/** Xterm.js color palette derived from a Windows Terminal color scheme. */
export interface XtermThemePalette {
  readonly background: string;
  readonly foreground: string;
  readonly cursor: string;
  readonly cursorAccent: string;
  readonly selectionBackground: string;
  readonly black: string;
  readonly red: string;
  readonly green: string;
  readonly yellow: string;
  readonly blue: string;
  readonly magenta: string;
  readonly cyan: string;
  readonly white: string;
  readonly brightBlack: string;
  readonly brightRed: string;
  readonly brightGreen: string;
  readonly brightYellow: string;
  readonly brightBlue: string;
  readonly brightMagenta: string;
  readonly brightCyan: string;
  readonly brightWhite: string;
}

type RawColorScheme = Readonly<Record<string, string | undefined>>;

const BUILTIN_SCHEMES: Readonly<Record<string, RawColorScheme>> = Object.freeze({
  campbell: Object.freeze({
    name: "Campbell",
    background: "#0C0C0C",
    foreground: "#CCCCCC",
    cursorColor: "#FFFFFF",
    selectionBackground: "#FFFFFF",
    black: "#0C0C0C",
    red: "#C50F1F",
    green: "#13A10E",
    yellow: "#C19C00",
    blue: "#0037DA",
    purple: "#881798",
    cyan: "#3A96DD",
    white: "#CCCCCC",
    brightBlack: "#767676",
    brightRed: "#E74856",
    brightGreen: "#16C60C",
    brightYellow: "#F9F1A5",
    brightBlue: "#3B78FF",
    brightPurple: "#B4009E",
    brightCyan: "#61D6D6",
    brightWhite: "#F2F2F2",
  }),
  "one half dark": Object.freeze({
    name: "One Half Dark",
    background: "#282C34",
    foreground: "#DCDFE4",
    cursorColor: "#FFFFFF",
    selectionBackground: "#474E5D",
    black: "#282C34",
    red: "#E06C75",
    green: "#98C379",
    yellow: "#E5C07B",
    blue: "#61AFEF",
    purple: "#C678DD",
    cyan: "#56B6C2",
    white: "#DCDFE4",
    brightBlack: "#5A6374",
    brightRed: "#E06C75",
    brightGreen: "#98C379",
    brightYellow: "#E5C07B",
    brightBlue: "#61AFEF",
    brightPurple: "#C678DD",
    brightCyan: "#56B6C2",
    brightWhite: "#DCDFE4",
  }),
  "tango dark": Object.freeze({
    name: "Tango Dark",
    background: "#000000",
    foreground: "#D3D7CF",
    cursorColor: "#FFFFFF",
    selectionBackground: "#FFFFFF",
    black: "#000000",
    red: "#CC0000",
    green: "#4E9A06",
    yellow: "#C4A000",
    blue: "#3465A4",
    purple: "#75507B",
    cyan: "#06989A",
    white: "#D3D7CF",
    brightBlack: "#555753",
    brightRed: "#EF2929",
    brightGreen: "#8AE234",
    brightYellow: "#FCE94F",
    brightBlue: "#729FCF",
    brightPurple: "#AD7FA8",
    brightCyan: "#34E2E2",
    brightWhite: "#EEEEEC",
  }),
});

function skipComment(text: string, idx: number): number {
  if (text[idx] === "/" && text[idx + 1] === "/") {
    let i = idx + 2;
    while (i < text.length && text[i] !== "\n") i += 1;
    return i;
  }
  if (text[idx] === "/" && text[idx + 1] === "*") {
    let i = idx + 2;
    while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
    return Math.min(text.length, i + 2);
  }
  return idx;
}

function scanJsonStringEnd(text: string, start: number): number {
  let i = start + 1;
  let escaped = false;
  while (i < text.length) {
    const ch = text[i] ?? "";
    i += 1;
    if (escaped) escaped = false;
    else if (ch === "\\") escaped = true;
    else if (ch === '"') return i;
  }
  return i;
}

/** Strip line/block comments and trailing commas from JSONC text. */
export function stripJsonc(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";
    if (ch === '"') {
      const end = scanJsonStringEnd(text, i);
      out += text.slice(i, end);
      i = end;
      continue;
    }
    const skipped = skipComment(text, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out.replace(/("(?:\\.|[^"\\])*")|,\s*(?=[}\]])/gsu, "$1");
}

const DEFAULT_PALETTE: XtermThemePalette = Object.freeze({
  background: "#0C0C0C",
  foreground: "#CCCCCC",
  cursor: "#FFFFFF",
  cursorAccent: "#0C0C0C",
  selectionBackground: "#FFFFFF",
  black: "#0C0C0C",
  red: "#C50F1F",
  green: "#13A10E",
  yellow: "#C19C00",
  blue: "#0037DA",
  magenta: "#881798",
  cyan: "#3A96DD",
  white: "#CCCCCC",
  brightBlack: "#767676",
  brightRed: "#E74856",
  brightGreen: "#16C60C",
  brightYellow: "#F9F1A5",
  brightBlue: "#3B78FF",
  brightMagenta: "#B4009E",
  brightCyan: "#61D6D6",
  brightWhite: "#F2F2F2",
});

const PALETTE_KEY_ALIASES: ReadonlyArray<readonly [keyof XtermThemePalette, readonly string[]]> =
  Object.freeze([
    ["background", ["background"]],
    ["foreground", ["foreground"]],
    ["cursor", ["cursorColor", "cursor"]],
    ["selectionBackground", ["selectionBackground"]],
    ["black", ["black"]],
    ["red", ["red"]],
    ["green", ["green"]],
    ["yellow", ["yellow"]],
    ["blue", ["blue"]],
    ["magenta", ["purple", "magenta"]],
    ["cyan", ["cyan"]],
    ["white", ["white"]],
    ["brightBlack", ["brightBlack"]],
    ["brightRed", ["brightRed"]],
    ["brightGreen", ["brightGreen"]],
    ["brightYellow", ["brightYellow"]],
    ["brightBlue", ["brightBlue"]],
    ["brightMagenta", ["brightPurple", "brightMagenta"]],
    ["brightCyan", ["brightCyan"]],
    ["brightWhite", ["brightWhite"]],
  ]);

function pickColor(scheme: RawColorScheme, keys: readonly string[], fallback: string): string {
  for (const key of keys) {
    const val = scheme[key];
    if (typeof val === "string" && val.length > 0) return val;
  }
  return fallback;
}

function toXtermTheme(scheme: RawColorScheme): XtermThemePalette {
  const out: Record<string, string> = { ...DEFAULT_PALETTE };
  for (const [target, aliases] of PALETTE_KEY_ALIASES) {
    out[target] = pickColor(scheme, aliases, DEFAULT_PALETTE[target]);
  }
  out.cursorAccent = out.background ?? DEFAULT_PALETTE.background;
  return Object.freeze(out as unknown as XtermThemePalette);
}

/** Resolve a Windows Terminal scheme name or custom scheme array into an XtermThemePalette. */
export function resolveTerminalColorScheme(
  schemeRef: unknown,
  customSchemes: unknown,
): { readonly schemeName: string; readonly theme: XtermThemePalette } {
  const wanted =
    typeof schemeRef === "string"
      ? schemeRef.trim()
      : isPlainObject(schemeRef) && typeof schemeRef.dark === "string"
        ? schemeRef.dark.trim()
        : "Campbell";
  const key = (wanted || "Campbell").toLowerCase();
  if (Array.isArray(customSchemes)) {
    const custom = customSchemes.find(
      (s): s is RawColorScheme =>
        isPlainObject(s) && typeof s.name === "string" && s.name.trim().toLowerCase() === key,
    );
    if (custom?.name) return { schemeName: custom.name.trim(), theme: toXtermTheme(custom) };
  }
  const builtin =
    (Object.hasOwn(BUILTIN_SCHEMES, key) ? BUILTIN_SCHEMES[key] : undefined) ??
    BUILTIN_SCHEMES.campbell;
  return { schemeName: builtin?.name ?? "Campbell", theme: toXtermTheme(builtin ?? {}) };
}
