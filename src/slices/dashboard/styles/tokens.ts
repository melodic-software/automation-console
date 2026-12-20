/**
 * Single source of truth for Mission-Control Obsidian & Glass (dark) and
 * Daylight Editorial (light) design tokens with oklch() calibration,
 * static hex @supports fallbacks, 5 accents, 2 signal modes, and 3 densities.
 */

import type {
  AccentId,
  DesignTokens,
  SignalHexPalette,
  SignalMode,
  SurfaceHexPalette,
} from "../registry-types.ts";

export const ACCENT_TOKENS: readonly DesignTokens[] = Object.freeze([
  Object.freeze({
    accent: "emerald",
    label: "Emerald",
    hue: 168,
    lightOklch: "oklch(45% 0.105 168)",
    lightHoverOklch: "oklch(39% 0.105 168)",
    darkOklch: "oklch(85% 0.115 174)",
    darkHoverOklch: "oklch(89% 0.115 174)",
    lightFallbackHex: "#0f6a52",
    lightHoverHex: "#0b5441",
    darkFallbackHex: "#5eead4",
    darkHoverHex: "#86f3e2",
    lightInkHex: "#ffffff",
    darkInkHex: "#071f1b",
  }),
  Object.freeze({
    accent: "cyan",
    label: "Cyan",
    hue: 210,
    lightOklch: "oklch(46% 0.105 228)",
    lightHoverOklch: "oklch(40% 0.105 228)",
    darkOklch: "oklch(86% 0.105 205)",
    darkHoverOklch: "oklch(90% 0.105 205)",
    lightFallbackHex: "#0c638c",
    lightHoverHex: "#094e6f",
    darkFallbackHex: "#67e8f9",
    darkHoverHex: "#92f0fc",
    lightInkHex: "#ffffff",
    darkInkHex: "#082026",
  }),
  Object.freeze({
    accent: "violet",
    label: "Violet",
    hue: 285,
    lightOklch: "oklch(45% 0.175 285)",
    lightHoverOklch: "oklch(39% 0.175 285)",
    darkOklch: "oklch(79% 0.115 290)",
    darkHoverOklch: "oklch(84% 0.115 290)",
    lightFallbackHex: "#5b35b8",
    lightHoverHex: "#492996",
    darkFallbackHex: "#c4b5fd",
    darkHoverHex: "#d6ccfe",
    lightInkHex: "#ffffff",
    darkInkHex: "#170f2e",
  }),
  Object.freeze({
    accent: "amber",
    label: "Amber",
    hue: 74,
    lightOklch: "oklch(47% 0.125 60)",
    lightHoverOklch: "oklch(41% 0.125 60)",
    darkOklch: "oklch(87% 0.135 88)",
    darkHoverOklch: "oklch(90% 0.135 88)",
    lightFallbackHex: "#8a4b08",
    lightHoverHex: "#6f3c06",
    darkFallbackHex: "#fcd34d",
    darkHoverHex: "#fde07a",
    lightInkHex: "#ffffff",
    darkInkHex: "#211604",
  }),
  Object.freeze({
    accent: "slate",
    label: "Slate",
    hue: 255,
    lightOklch: "oklch(37% 0.032 255)",
    lightHoverOklch: "oklch(30% 0.032 255)",
    darkOklch: "oklch(86% 0.018 255)",
    darkHoverOklch: "oklch(91% 0.018 255)",
    lightFallbackHex: "#334155",
    lightHoverHex: "#1e293b",
    darkFallbackHex: "#cbd5e1",
    darkHoverHex: "#e2e8f0",
    lightInkHex: "#ffffff",
    darkInkHex: "#0f172a",
  }),
]);

export const SURFACE_HEX_PALETTES: Readonly<Record<"dark" | "light", SurfaceHexPalette>> =
  Object.freeze({
    dark: Object.freeze({
      bg: "#0d1117",
      surface: "#131922",
      surfaceElevated: "#1b2430",
      surfaceTrack: "#293545",
      border: "#2f3d4f",
      edge: "#7b8ea8",
      textPrimary: "#f1f5f9",
      textSecondary: "#cbd5e1",
      textMuted: "#9aa8bc",
    }),
    light: Object.freeze({
      bg: "#f8fafc",
      surface: "#ffffff",
      surfaceElevated: "#eef2f6",
      surfaceTrack: "#d8e1eb",
      border: "#cbd5e1",
      edge: "#5c6b7e",
      textPrimary: "#0f172a",
      textSecondary: "#334155",
      textMuted: "#475569",
    }),
  });

export const SIGNAL_HEX_PALETTES: Readonly<
  Record<SignalMode, Readonly<Record<"dark" | "light", SignalHexPalette>>>
> = Object.freeze({
  semantic: Object.freeze({
    dark: Object.freeze({
      ok: "#6ee7b7",
      okBg: "#112b24",
      warn: "#fcd34d",
      warnBg: "#2e240f",
      danger: "#fca5a5",
      dangerBg: "#33171a",
      neutral: "#cbd5e1",
      neutralBg: "#1e2733",
    }),
    light: Object.freeze({
      ok: "#145d3b",
      okBg: "#e7f6ee",
      warn: "#7c4300",
      warnBg: "#fef3db",
      danger: "#a31e22",
      dangerBg: "#fdebec",
      neutral: "#3e4c5e",
      neutralBg: "#e9eff5",
    }),
  }),
  monochrome: Object.freeze({
    dark: Object.freeze({
      ok: "#e2e8f0",
      okBg: "#1d2633",
      warn: "#cbd5e1",
      warnBg: "#1b2430",
      danger: "#f8fafc",
      dangerBg: "#273344",
      neutral: "#9aa8bc",
      neutralBg: "#19222d",
    }),
    light: Object.freeze({
      ok: "#1e293b",
      okBg: "#e9eff5",
      warn: "#334155",
      warnBg: "#edf2f7",
      danger: "#0f172a",
      dangerBg: "#dde5ef",
      neutral: "#475569",
      neutralBg: "#eef2f6",
    }),
  }),
});

export const ACCENT_IDS: readonly AccentId[] = Object.freeze(ACCENT_TOKENS.map((t) => t.accent));

function renderAccentRules(): string {
  return ACCENT_TOKENS.map(
    (t) =>
      `:root[data-accent="${t.accent}"]{--accent-h:${t.hue};--accent-light:${t.lightFallbackHex};--accent-light-hover:${t.lightHoverHex};--accent-dark:${t.darkFallbackHex};--accent-dark-hover:${t.darkHoverHex};--ink-light:${t.lightInkHex};--ink-dark:${t.darkInkHex}}` +
      `@supports (color: oklch(50% 0.1 160)){:root[data-accent="${t.accent}"]{--accent-light:${t.lightOklch};--accent-light-hover:${t.lightHoverOklch};--accent-dark:${t.darkOklch};--accent-dark-hover:${t.darkHoverOklch}}}`,
  ).join("\n");
}

function renderSurfaceBlock(mode: "dark" | "light"): string {
  const s = SURFACE_HEX_PALETTES[mode];
  const sig = SIGNAL_HEX_PALETTES.semantic[mode];
  const isDark = mode === "dark";
  return [
    `color-scheme:${mode}`,
    `--bg:${s.bg}`,
    `--surface:${s.surface}`,
    `--surface-glass:${isDark ? "rgba(19,25,34,0.86)" : "rgba(255,255,255,0.9)"}`,
    `--surface-elevated:${s.surfaceElevated}`,
    `--surface-hover:${isDark ? "#232f3f" : "#e4ebf3"}`,
    `--surface-track:${s.surfaceTrack}`,
    `--border:${s.border}`,
    `--edge:${s.edge}`,
    `--text-primary:${s.textPrimary}`,
    `--text-secondary:${s.textSecondary}`,
    `--text-muted:${s.textMuted}`,
    `--accent:${isDark ? "var(--accent-dark)" : "var(--accent-light)"}`,
    `--accent-hover:${isDark ? "var(--accent-dark-hover)" : "var(--accent-light-hover)"}`,
    `--ink:${isDark ? "var(--ink-dark)" : "var(--ink-light)"}`,
    `--chosen-bg:${isDark ? "#1a2834" : "#e6f2f0"}`,
    `--tone-ok:${sig.ok}`,
    `--tone-ok-bg:${sig.okBg}`,
    `--tone-warn:${sig.warn}`,
    `--tone-warn-bg:${sig.warnBg}`,
    `--tone-danger:${sig.danger}`,
    `--tone-danger-bg:${sig.dangerBg}`,
    `--tone-neutral:${sig.neutral}`,
    `--tone-neutral-bg:${sig.neutralBg}`,
    `--elevation-1:${isDark ? "0 1px 0 rgba(255,255,255,0.04) inset,0 10px 26px -14px rgba(0,0,0,0.72)" : "0 1px 2px rgba(15,23,42,0.06),0 8px 20px -14px rgba(15,23,42,0.14)"}`,
    `--elevation-2:${isDark ? "0 1px 0 rgba(255,255,255,0.07) inset,0 24px 52px -12px rgba(0,0,0,0.84)" : "0 18px 44px -12px rgba(15,23,42,0.22),0 2px 6px rgba(15,23,42,0.08)"}`,
  ].join(";");
}

function renderMonoSignalBlock(mode: "dark" | "light"): string {
  const m = SIGNAL_HEX_PALETTES.monochrome[mode];
  return [
    `--tone-ok:${m.ok}`,
    `--tone-ok-bg:${m.okBg}`,
    `--tone-warn:${m.warn}`,
    `--tone-warn-bg:${m.warnBg}`,
    `--tone-danger:${m.danger}`,
    `--tone-danger-bg:${m.dangerBg}`,
    `--tone-neutral:${m.neutral}`,
    `--tone-neutral-bg:${m.neutralBg}`,
  ].join(";");
}

export const TOKENS_CSS = `
@layer tokens {
  :root {
    --font-sans: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    --font-mono: "JetBrains Mono", "Cascadia Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --text-xs: 0.75rem;
    --text-sm: 0.84rem;
    --text-base: 0.9375rem;
    --text-lg: 1.08rem;
    --text-xl: 1.32rem;
    --text-2xl: clamp(1.45rem, 2.1vw, 1.85rem);
    --radius-sm: 6px;
    --radius-md: 10px;
    --radius-lg: 14px;
    --radius-pill: 999px;
    --motion-spring: cubic-bezier(0.16, 1, 0.3, 1);
    --motion-out: cubic-bezier(0.22, 1, 0.36, 1);
    --dur-fast: 130ms;
    --dur-med: 220ms;
    --step: 0.65rem;
    --gap: 1.25rem;
    --row-py: 0.6rem;
    --card-p: 1.05rem;
    --control-h: 2.25rem;
    --topbar-h: 56px;
    --rail-w: 236px;
    --accent-h: 168;
    --accent-light: #0f6a52;
    --accent-light-hover: #0b5441;
    --accent-dark: #5eead4;
    --accent-dark-hover: #86f3e2;
    --ink-light: #ffffff;
    --ink-dark: #071f1b;
    ${renderSurfaceBlock("dark")};
    accent-color: var(--accent);
  }
  ${renderAccentRules()}
  :root[data-theme="dark"] { ${renderSurfaceBlock("dark")}; }
  :root[data-theme="light"] { ${renderSurfaceBlock("light")}; }
  @media (prefers-color-scheme: light) {
    :root[data-theme="auto"] { ${renderSurfaceBlock("light")}; }
  }
  :root[data-signals="monochrome"] { ${renderMonoSignalBlock("dark")}; }
  :root[data-theme="light"][data-signals="monochrome"] { ${renderMonoSignalBlock("light")}; }
  @media (prefers-color-scheme: light) {
    :root[data-theme="auto"][data-signals="monochrome"] { ${renderMonoSignalBlock("light")}; }
  }
  @supports (color: oklch(50% 0.1 160)) {
    :root, :root[data-theme="dark"] {
      --bg-glow: radial-gradient(80% 44% at 50% -10%, oklch(36% 0.07 var(--accent-h) / 0.24), transparent 72%);
      --accent-soft: color-mix(in oklch, var(--accent) 14%, transparent);
      --accent-ring: color-mix(in oklch, var(--accent) 42%, transparent);
    }
    :root[data-theme="light"] {
      --bg-glow: radial-gradient(80% 40% at 50% -12%, oklch(74% 0.06 var(--accent-h) / 0.14), transparent 70%);
      --accent-soft: color-mix(in oklch, var(--accent) 11%, transparent);
      --accent-ring: color-mix(in oklch, var(--accent) 34%, transparent);
    }
    @media (prefers-color-scheme: light) {
      :root[data-theme="auto"] {
        --bg-glow: radial-gradient(80% 40% at 50% -12%, oklch(74% 0.06 var(--accent-h) / 0.14), transparent 70%);
        --accent-soft: color-mix(in oklch, var(--accent) 11%, transparent);
        --accent-ring: color-mix(in oklch, var(--accent) 34%, transparent);
      }
    }
  }
  @supports not (color: oklch(50% 0.1 160)) {
    :root { --bg-glow: none; --accent-soft: rgba(94, 234, 212, 0.14); --accent-ring: rgba(94, 234, 212, 0.38); }
    :root[data-theme="light"] { --accent-soft: rgba(15, 106, 82, 0.11); --accent-ring: rgba(15, 106, 82, 0.32); }
    @media (prefers-color-scheme: light) {
      :root[data-theme="auto"] { --bg-glow: none; --accent-soft: rgba(15, 106, 82, 0.11); --accent-ring: rgba(15, 106, 82, 0.32); }
    }
  }
  :root[data-density="compact"] { --step: 0.42rem; --gap: 0.9rem; --row-py: 0.42rem; --card-p: 0.78rem; --control-h: 2rem; }
  :root[data-density="spacious"] { --step: 0.88rem; --gap: 1.65rem; --row-py: 0.84rem; --card-p: 1.35rem; --control-h: 2.5rem; }
  :root[data-type="mono"] { --font-sans: var(--font-mono); }
  :root[data-type="serif"] { --font-sans: Georgia, "Times New Roman", serif; }
}
`;
