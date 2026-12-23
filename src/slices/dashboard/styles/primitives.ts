/**
 * Tier 1 global design-token primitives, calibrated sRGB/P3 accent definitions,
 * dual-polarity surface/signal palettes, and W3C DTCG manifest builder.
 * Zero I/O; consumed exclusively by styles/tokens.ts and styles-contrast.test.ts.
 */

import type {
  AccentId,
  DesignTokens,
  SignalHexPalette,
  SignalMode,
  SurfaceHexPalette,
} from "../registry-types.ts";

export interface DtcgToken {
  readonly $value: string | number;
  readonly $type: string;
  readonly $description: string;
}

export interface DtcgTokenGroup {
  readonly [key: string]: DtcgToken | DtcgTokenGroup;
}

export interface HighContrastHexPalette {
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly textMuted: string;
  readonly border: string;
  readonly edge: string;
}

interface AccentInput {
  readonly id: AccentId;
  readonly label: string;
  readonly hue: number;
  readonly srgb: string;
  readonly p3: string;
  readonly hex: string;
}

function makeAccent(spec: AccentInput): DesignTokens {
  const [lightOklch = "", lightHoverOklch = "", darkOklch = "", darkHoverOklch = ""] =
    spec.srgb.split("|");
  const [p3LightOklch, p3LightHoverOklch, p3DarkOklch, p3DarkHoverOklch] = spec.p3.split("|");
  const [
    lightFallbackHex = "",
    lightHoverHex = "",
    darkFallbackHex = "",
    darkHoverHex = "",
    lightInkHex = "",
    darkInkHex = "",
  ] = spec.hex.split("|");
  return Object.freeze({
    accent: spec.id,
    label: spec.label,
    hue: spec.hue,
    lightOklch,
    lightHoverOklch,
    darkOklch,
    darkHoverOklch,
    p3LightOklch,
    p3LightHoverOklch,
    p3DarkOklch,
    p3DarkHoverOklch,
    lightFallbackHex,
    lightHoverHex,
    darkFallbackHex,
    darkHoverHex,
    lightInkHex,
    darkInkHex,
  });
}

export const DEFAULT_ACCENT: DesignTokens = makeAccent({
  id: "emerald",
  label: "Emerald",
  hue: 168,
  srgb: "oklch(45% 0.088 168)|oklch(39% 0.078 168)|oklch(85% 0.115 174)|oklch(89% 0.110 174)",
  p3: "oklch(45% 0.115 168)|oklch(39% 0.105 168)|oklch(85% 0.145 174)|oklch(89% 0.135 174)",
  hex: "#0a654c|#02523d|#73e6c8|#86f3d5|#ffffff|#071f1b",
});

export const ACCENT_TOKENS: readonly DesignTokens[] = Object.freeze([
  DEFAULT_ACCENT,
  makeAccent({
    id: "cyan",
    label: "Cyan",
    hue: 210,
    srgb: "oklch(46% 0.088 228)|oklch(40% 0.078 228)|oklch(86% 0.104 205)|oklch(90% 0.095 205)",
    p3: "oklch(46% 0.115 228)|oklch(40% 0.105 228)|oklch(86% 0.135 205)|oklch(90% 0.125 205)",
    hex: "#05617e|#004f69|#74e5f1|#8df1fc|#ffffff|#082026",
  }),
  makeAccent({
    id: "violet",
    label: "Violet",
    hue: 285,
    srgb: "oklch(45% 0.165 285)|oklch(39% 0.155 285)|oklch(85% 0.076 290)|oklch(89% 0.056 290)",
    p3: "oklch(45% 0.195 285)|oklch(39% 0.185 285)|oklch(85% 0.105 290)|oklch(89% 0.085 290)",
    hex: "#503fab|#412f92|#ccc6fd|#d9d5fe|#ffffff|#170f2e",
  }),
  makeAccent({
    id: "amber",
    label: "Amber",
    hue: 74,
    srgb: "oklch(47% 0.108 60)|oklch(41% 0.096 60)|oklch(87% 0.118 88)|oklch(90% 0.108 88)",
    p3: "oklch(47% 0.135 60)|oklch(41% 0.122 60)|oklch(87% 0.148 88)|oklch(90% 0.136 88)",
    hex: "#864905|#6f3b00|#f5d075|#fcda88|#ffffff|#211604",
  }),
  makeAccent({
    id: "slate",
    label: "Slate",
    hue: 255,
    srgb: "oklch(37% 0.032 255)|oklch(30% 0.030 255)|oklch(86% 0.018 255)|oklch(91% 0.016 255)",
    p3: "oklch(37% 0.036 255)|oklch(30% 0.034 255)|oklch(86% 0.022 255)|oklch(91% 0.020 255)",
    hex: "#344151|#242f3d|#c9d2dd|#dae2ec|#ffffff|#0f172a",
  }),
]);

function makeSignal(csv: string): SignalHexPalette {
  const [
    ok = "",
    okBg = "",
    warn = "",
    warnBg = "",
    danger = "",
    dangerBg = "",
    info = "",
    infoBg = "",
    neutral = "",
    neutralBg = "",
  ] = csv.split("|");
  return Object.freeze({
    ok,
    okBg,
    warn,
    warnBg,
    danger,
    dangerBg,
    info,
    infoBg,
    neutral,
    neutralBg,
  });
}

export const SURFACE_HEX_PALETTES: Readonly<Record<"dark" | "light", SurfaceHexPalette>> =
  Object.freeze({
    dark: Object.freeze({
      bg: "#0d1117",
      surface: "#131922",
      surfaceElevated: "#1b2430",
      surfaceHover: "#232f3f",
      surfaceTrack: "#293545",
      border: "#2f3d4f",
      edge: "#7b8ea8",
      textPrimary: "#f1f5f9",
      textSecondary: "#cbd5e1",
      textMuted: "#b4c2d6",
    }),
    light: Object.freeze({
      bg: "#f8fafc",
      surface: "#ffffff",
      surfaceElevated: "#eef2f6",
      surfaceHover: "#e4ebf3",
      surfaceTrack: "#d8e1eb",
      border: "#cbd5e1",
      edge: "#5c6b7e",
      textPrimary: "#0f172a",
      textSecondary: "#334155",
      textMuted: "#475569",
    }),
  });

export const HIGH_CONTRAST_HEX_PALETTES: Readonly<
  Record<"dark" | "light", HighContrastHexPalette>
> = Object.freeze({
  dark: Object.freeze({
    textPrimary: "#ffffff",
    textSecondary: "#e2e8f0",
    textMuted: "#c8d4e3",
    border: "#8ea1bb",
    edge: "#b4c2d6",
  }),
  light: Object.freeze({
    textPrimary: "#020617",
    textSecondary: "#1e293b",
    textMuted: "#334155",
    border: "#475569",
    edge: "#1e293b",
  }),
});

export const SIGNAL_HEX_PALETTES: Readonly<
  Record<SignalMode, Readonly<Record<"dark" | "light", SignalHexPalette>>>
> = Object.freeze({
  semantic: Object.freeze({
    dark: makeSignal(
      "#6ee7b7|#112b24|#fcd34d|#2e240f|#ffbbbb|#33171a|#8ad8ff|#0f2438|#cbd5e1|#1e2733",
    ),
    light: makeSignal(
      "#145d3b|#e7f6ee|#7c4300|#fef3db|#a31e22|#fdebec|#035388|#e6f2fc|#3e4c5e|#e9eff5",
    ),
  }),
  monochrome: Object.freeze({
    dark: makeSignal(
      "#e2e8f0|#1d2633|#cbd5e1|#1b2430|#f8fafc|#273344|#d8e2ee|#1a2533|#b4c2d6|#19222d",
    ),
    light: makeSignal(
      "#1e293b|#e9eff5|#334155|#edf2f7|#0f172a|#dde5ef|#273549|#e6eef6|#475569|#eef2f6",
    ),
  }),
});

export const PRIMITIVE_SCALES = Object.freeze({
  space: Object.freeze({
    "1": "0.25rem",
    "2": "0.5rem",
    "3": "0.75rem",
    "4": "1rem",
    "5": "1.25rem",
    "6": "1.5rem",
    "8": "2rem",
    "10": "2.5rem",
    "12": "3rem",
    "16": "4rem",
  }),
  weight: Object.freeze({ regular: 400, medium: 500, semibold: 600, bold: 700 }),
  radius: Object.freeze({ xs: "4px", sm: "6px", md: "10px", lg: "14px", pill: "999px" }),
  zIndex: Object.freeze({
    base: 0,
    sticky: 20,
    rail: 30,
    topbar: 40,
    backdrop: 70,
    drawer: 80,
    popover: 90,
    modal: 110,
    toast: 150,
  }),
  duration: Object.freeze({ fast: "120ms", exit: "120ms", enter: "200ms", slow: "320ms" }),
  easing: Object.freeze({
    spring: "cubic-bezier(0.16, 1, 0.3, 1)",
    out: "cubic-bezier(0.22, 1, 0.36, 1)",
    in: "cubic-bezier(0.4, 0, 1, 1)",
    linear: "linear",
  }),
});

function dtcg(value: string | number, type: string, description: string): DtcgToken {
  return Object.freeze({ $value: value, $type: type, $description: description });
}

function mapGroup(
  entries: Readonly<Record<string, string | number>>,
  type: string,
  prefix: string,
): DtcgTokenGroup {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(entries).map(([k, v]) => [k, dtcg(v, type, `${prefix} ${k}`)]),
    ),
  );
}

/** Build a W3C DTCG 3-tier token manifest (primitive, semantic, component). */
export function buildDtcgTokenManifest(): DtcgTokenGroup {
  const accentColors = Object.fromEntries(
    ACCENT_TOKENS.map((t) => [
      t.accent,
      Object.freeze({
        dark: dtcg(t.darkOklch, "color", `${t.label} dark mode accent (in-sRGB OKLCH)`),
        light: dtcg(t.lightOklch, "color", `${t.label} light mode accent (in-sRGB OKLCH)`),
        darkFallback: dtcg(t.darkFallbackHex, "color", `${t.label} dark sRGB fallback hex`),
        lightFallback: dtcg(t.lightFallbackHex, "color", `${t.label} light sRGB fallback hex`),
      }),
    ]),
  );
  return Object.freeze({
    primitive: Object.freeze({
      space: mapGroup(PRIMITIVE_SCALES.space, "dimension", "4pt spatial step"),
      fontWeight: mapGroup(PRIMITIVE_SCALES.weight, "fontWeight", "Standard font weight"),
      radius: mapGroup(PRIMITIVE_SCALES.radius, "dimension", "Concentric border radius"),
      zIndex: mapGroup(PRIMITIVE_SCALES.zIndex, "number", "Stacking layer z-index"),
      duration: mapGroup(PRIMITIVE_SCALES.duration, "duration", "Asymmetric motion duration"),
      easing: mapGroup(PRIMITIVE_SCALES.easing, "cubicBezier", "Motion easing curve"),
      accent: Object.freeze(accentColors),
    }),
    semantic: Object.freeze({
      surface: Object.freeze({
        dark: mapGroup(
          SURFACE_HEX_PALETTES.dark as unknown as Record<string, string>,
          "color",
          "Dark surface",
        ),
        light: mapGroup(
          SURFACE_HEX_PALETTES.light as unknown as Record<string, string>,
          "color",
          "Light surface",
        ),
      }),
      signal: Object.freeze({
        dark: mapGroup(
          SIGNAL_HEX_PALETTES.semantic.dark as unknown as Record<string, string>,
          "color",
          "Dark signal",
        ),
        light: mapGroup(
          SIGNAL_HEX_PALETTES.semantic.light as unknown as Record<string, string>,
          "color",
          "Light signal",
        ),
      }),
      layout: Object.freeze({
        topbarHeight: dtcg("3.5rem", "dimension", "Sticky topbar height in rem for 200% zoom"),
        railWidth: dtcg("14.75rem", "dimension", "Navigation rail width in rem for 200% zoom"),
      }),
    }),
    component: Object.freeze({
      card: Object.freeze({
        background: dtcg("{semantic.surface.dark.surface}", "color", "Card surface background"),
        radius: dtcg("{primitive.radius.md}", "dimension", "Outer card corner radius"),
      }),
      button: Object.freeze({
        radius: dtcg("{primitive.radius.sm}", "dimension", "Control corner radius"),
      }),
      badge: Object.freeze({
        radius: dtcg("{primitive.radius.pill}", "dimension", "Status badge pill radius"),
      }),
      switch: Object.freeze({
        width: dtcg("2.25rem", "dimension", "Accessible switch track width"),
        height: dtcg("1.25rem", "dimension", "Accessible switch track height"),
      }),
    }),
  });
}
