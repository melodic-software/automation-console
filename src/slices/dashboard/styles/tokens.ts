/**
 * Tier 1 -> Tier 2 (semantic) -> Tier 3 (component) CSS token stylesheet.
 * Emits all --p-* primitives, multi-axis theme/accent/signal/density/contrast
 * mappings, in-sRGB OKLCH accents, and @media (color-gamut: p3) chroma boosts.
 */

import type { AccentId } from "../registry-types.ts";
import {
  ACCENT_TOKENS,
  buildDtcgTokenManifest,
  HIGH_CONTRAST_HEX_PALETTES,
  PRIMITIVE_SCALES,
  SIGNAL_HEX_PALETTES,
  SURFACE_HEX_PALETTES,
} from "./primitives.ts";

export {
  ACCENT_TOKENS,
  buildDtcgTokenManifest,
  HIGH_CONTRAST_HEX_PALETTES,
  SIGNAL_HEX_PALETTES,
  SURFACE_HEX_PALETTES,
};

export const ACCENT_IDS: readonly AccentId[] = Object.freeze(ACCENT_TOKENS.map((t) => t.accent));

function emitPrefixed(prefix: string, entries: Readonly<Record<string, string | number>>): string {
  return Object.entries(entries)
    .map(([k, v]) => `${prefix}-${k}:${v}`)
    .join(";");
}

function renderPrimitiveDecls(): string {
  const dk = SURFACE_HEX_PALETTES.dark;
  const lt = SURFACE_HEX_PALETTES.light;
  const hcd = HIGH_CONTRAST_HEX_PALETTES.dark;
  const hcl = HIGH_CONTRAST_HEX_PALETTES.light;
  return [
    emitPrefixed("--p-space", PRIMITIVE_SCALES.space),
    emitPrefixed("--p-fw", PRIMITIVE_SCALES.weight),
    emitPrefixed("--p-radius", PRIMITIVE_SCALES.radius),
    emitPrefixed("--p-z", PRIMITIVE_SCALES.zIndex),
    emitPrefixed("--p-dur", PRIMITIVE_SCALES.duration),
    emitPrefixed("--p-ease", PRIMITIVE_SCALES.easing),
    `--p-neutral-990:${lt.textPrimary}`,
    `--p-neutral-980:${hcl.textPrimary}`,
    `--p-neutral-950:${dk.bg}`,
    `--p-neutral-900:${dk.surface}`,
    `--p-neutral-850:${dk.surfaceElevated}`,
    `--p-neutral-800:${dk.surfaceHover}`,
    `--p-neutral-780:${lt.textSecondary}`,
    `--p-neutral-750:${dk.surfaceTrack}`,
    `--p-neutral-700:${dk.border}`,
    `--p-neutral-600:${lt.textMuted}`,
    `--p-neutral-550:${lt.edge}`,
    `--p-neutral-500:${dk.edge}`,
    `--p-neutral-450:${hcd.border}`,
    `--p-neutral-400:${dk.textMuted}`,
    `--p-neutral-350:${hcd.textMuted}`,
    `--p-neutral-300:${dk.textSecondary}`,
    `--p-neutral-275:${lt.border}`,
    `--p-neutral-250:${lt.surfaceTrack}`,
    `--p-neutral-200:${lt.surfaceHover}`,
    `--p-neutral-150:${lt.surfaceElevated}`,
    `--p-neutral-100:${dk.textPrimary}`,
    `--p-neutral-50:${lt.bg}`,
    `--p-neutral-0:${lt.surface}`,
    "--p-glass-dark:rgba(19,25,34,0.86)",
    "--p-glass-light:rgba(255,255,255,0.9)",
    "--p-scrim-dark:rgba(0,0,0,0.56)",
    "--p-scrim-light:rgba(15,23,42,0.42)",
    "--p-highlight-dark:inset 0 1px 0 rgba(255,255,255,0.06)",
    "--p-highlight-light:inset 0 1px 0 rgba(255,255,255,0.85)",
    "--p-hairline-dark:rgba(255,255,255,0.08)",
    "--p-hairline-light:rgba(15,23,42,0.09)",
    "--p-state-hover-dark:rgba(255,255,255,0.05)",
    "--p-state-pressed-dark:rgba(255,255,255,0.09)",
    "--p-state-hover-light:rgba(15,23,42,0.045)",
    "--p-state-pressed-light:rgba(15,23,42,0.085)",
    "--p-scroll-shadow-dark:rgba(0,0,0,0.48)",
    "--p-scroll-shadow-light:rgba(15,23,42,0.16)",
    "--p-chosen-dark:#1a2834",
    "--p-chosen-light:#e6f2f0",
    "--p-elev-1-dark:0 10px 26px -14px rgba(0,0,0,0.72)",
    "--p-elev-2-dark:0 24px 52px -12px rgba(0,0,0,0.84)",
    "--p-elev-1-light:0 1px 2px rgba(15,23,42,0.06),0 8px 20px -14px rgba(15,23,42,0.14)",
    "--p-elev-2-light:0 18px 44px -12px rgba(15,23,42,0.22),0 2px 6px rgba(15,23,42,0.08)",
    "--p-accent-soft-dark-fb:rgba(115,230,200,0.14)",
    "--p-accent-ring-dark-fb:rgba(115,230,200,0.38)",
    "--p-accent-soft-light-fb:rgba(10,101,76,0.11)",
    "--p-accent-ring-light-fb:rgba(10,101,76,0.32)",
  ].join(";");
}

function renderSemanticScaleAliases(): string {
  const spaceAliases = Object.keys(PRIMITIVE_SCALES.space)
    .map((k) => `--space-${k}:var(--p-space-${k})`)
    .join(";");
  const weightAliases = Object.keys(PRIMITIVE_SCALES.weight)
    .map((k) => `--fw-${k}:var(--p-fw-${k})`)
    .join(";");
  const radiusAliases = Object.keys(PRIMITIVE_SCALES.radius)
    .map((k) => `--radius-${k}:var(--p-radius-${k})`)
    .join(";");
  const zAliases = Object.keys(PRIMITIVE_SCALES.zIndex)
    .map((k) => `--z-${k}:var(--p-z-${k})`)
    .join(";");
  const durAliases = Object.keys(PRIMITIVE_SCALES.duration)
    .map((k) => `--dur-${k}:var(--p-dur-${k})`)
    .join(";");
  const motionAliases = [
    "--motion-spring:var(--p-ease-spring)",
    "--motion-out:var(--p-ease-out)",
    "--motion-in:var(--p-ease-in)",
    "--motion-linear:var(--p-ease-linear)",
  ].join(";");
  return [spaceAliases, weightAliases, radiusAliases, zAliases, durAliases, motionAliases].join(
    ";",
  );
}

function renderAccentRules(): string {
  return ACCENT_TOKENS.map((t) => {
    const base = `:root[data-accent="${t.accent}"]{--accent-h:${t.hue};--accent-light:${t.lightFallbackHex};--accent-light-hover:${t.lightHoverHex};--accent-dark:${t.darkFallbackHex};--accent-dark-hover:${t.darkHoverHex};--ink-light:${t.lightInkHex};--ink-dark:${t.darkInkHex}}`;
    const srgbOklch = `@supports (color: oklch(50% 0.1 160)){:root[data-accent="${t.accent}"]{--accent-light:${t.lightOklch};--accent-light-hover:${t.lightHoverOklch};--accent-dark:${t.darkOklch};--accent-dark-hover:${t.darkHoverOklch}}}`;
    const p3Boost =
      t.p3LightOklch && t.p3LightHoverOklch && t.p3DarkOklch && t.p3DarkHoverOklch
        ? `@supports (color: oklch(50% 0.1 160)){@media (color-gamut: p3){:root[data-accent="${t.accent}"]{--accent-light:${t.p3LightOklch};--accent-light-hover:${t.p3LightHoverOklch};--accent-dark:${t.p3DarkOklch};--accent-dark-hover:${t.p3DarkHoverOklch}}}}`
        : "";
    return `${base}${srgbOklch}${p3Boost}`;
  }).join("\n");
}

function renderSignalDecls(mode: "dark" | "light", signalMode: "semantic" | "monochrome"): string {
  const sig = SIGNAL_HEX_PALETTES[signalMode][mode];
  return [
    `--tone-ok:${sig.ok}`,
    `--tone-ok-bg:${sig.okBg}`,
    `--tone-warn:${sig.warn}`,
    `--tone-warn-bg:${sig.warnBg}`,
    `--tone-danger:${sig.danger}`,
    `--tone-danger-bg:${sig.dangerBg}`,
    `--tone-info:${sig.info}`,
    `--tone-info-bg:${sig.infoBg}`,
    `--tone-neutral:${sig.neutral}`,
    `--tone-neutral-bg:${sig.neutralBg}`,
  ].join(";");
}

export const SURFACE_ALIAS_PAIRS: Readonly<
  Record<"dark" | "light", readonly (readonly [string, string])[]>
> = Object.freeze({
  dark: [
    ["--bg", "var(--p-neutral-950)"],
    ["--surface", "var(--p-neutral-900)"],
    ["--surface-glass", "var(--p-glass-dark)"],
    ["--surface-elevated", "var(--p-neutral-850)"],
    ["--surface-hover", "var(--p-neutral-800)"],
    ["--surface-track", "var(--p-neutral-750)"],
    ["--border", "var(--p-neutral-700)"],
    ["--border-hairline", "var(--p-hairline-dark)"],
    ["--edge", "var(--p-neutral-500)"],
    ["--text-primary", "var(--p-neutral-100)"],
    ["--text-secondary", "var(--p-neutral-300)"],
    ["--text-muted", "var(--p-neutral-400)"],
    ["--scrim-bg", "var(--p-scrim-dark)"],
    ["--highlight-inset", "var(--p-highlight-dark)"],
    ["--state-hover", "var(--p-state-hover-dark)"],
    ["--state-pressed", "var(--p-state-pressed-dark)"],
    ["--scroll-shadow", "var(--p-scroll-shadow-dark)"],
    ["--chosen-bg", "var(--p-chosen-dark)"],
    ["--accent", "var(--accent-dark)"],
    ["--accent-hover", "var(--accent-dark-hover)"],
    ["--ink", "var(--ink-dark)"],
    ["--elevation-1", "var(--p-elev-1-dark)"],
    ["--elevation-2", "var(--p-elev-2-dark)"],
  ],
  light: [
    ["--bg", "var(--p-neutral-50)"],
    ["--surface", "var(--p-neutral-0)"],
    ["--surface-glass", "var(--p-glass-light)"],
    ["--surface-elevated", "var(--p-neutral-150)"],
    ["--surface-hover", "var(--p-neutral-200)"],
    ["--surface-track", "var(--p-neutral-250)"],
    ["--border", "var(--p-neutral-275)"],
    ["--border-hairline", "var(--p-hairline-light)"],
    ["--edge", "var(--p-neutral-550)"],
    ["--text-primary", "var(--p-neutral-990)"],
    ["--text-secondary", "var(--p-neutral-780)"],
    ["--text-muted", "var(--p-neutral-600)"],
    ["--scrim-bg", "var(--p-scrim-light)"],
    ["--highlight-inset", "var(--p-highlight-light)"],
    ["--state-hover", "var(--p-state-hover-light)"],
    ["--state-pressed", "var(--p-state-pressed-light)"],
    ["--scroll-shadow", "var(--p-scroll-shadow-light)"],
    ["--chosen-bg", "var(--p-chosen-light)"],
    ["--accent", "var(--accent-light)"],
    ["--accent-hover", "var(--accent-light-hover)"],
    ["--ink", "var(--ink-light)"],
    ["--elevation-1", "var(--p-elev-1-light)"],
    ["--elevation-2", "var(--p-elev-2-light)"],
  ],
});

function renderSurfaceBlock(mode: "dark" | "light"): string {
  const aliases = SURFACE_ALIAS_PAIRS[mode].map(([k, v]) => `${k}:${v}`);
  return [`color-scheme:${mode}`, ...aliases, renderSignalDecls(mode, "semantic")].join(";");
}

function renderHighContrastBlock(mode: "dark" | "light"): string {
  const hc = HIGH_CONTRAST_HEX_PALETTES[mode];
  return [
    "--border-w:1.5px",
    `--text-primary:${hc.textPrimary}`,
    `--text-secondary:${hc.textSecondary}`,
    `--text-muted:${hc.textMuted}`,
    `--border:${hc.border}`,
    `--border-hairline:${hc.border}`,
    `--edge:${hc.edge}`,
  ].join(";");
}

function renderComponentTokens(): string {
  return [
    "--card-bg:var(--surface)",
    "--card-border:var(--border)",
    "--card-radius:var(--radius-md)",
    "--card-pad:var(--card-p)",
    "--card-shadow:var(--elevation-1)",
    "--btn-radius:var(--radius-sm)",
    "--btn-border:var(--edge)",
    "--btn-bg:var(--surface-elevated)",
    "--btn-hover-bg:var(--surface-hover)",
    "--table-head-bg:var(--surface-elevated)",
    "--table-row-hover:var(--surface-hover)",
    "--table-border:var(--border)",
    "--badge-radius:var(--radius-pill)",
    "--switch-w:2.25rem",
    "--switch-h:1.25rem",
    "--switch-thumb:0.95rem",
  ].join(";");
}

export const TOKENS_CSS = `
@layer tokens {
  :root {
    ${renderPrimitiveDecls()};
    ${renderSemanticScaleAliases()};
    --font-sans: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    --font-mono: "JetBrains Mono", "Cascadia Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --text-xs: 0.75rem;
    --text-sm: 0.84rem;
    --text-base: 0.9375rem;
    --text-lg: 1.08rem;
    --text-2xl: clamp(1.45rem, 2.1vw, 1.85rem);
    --border-w: 1px;
    --step: var(--space-3);
    --gap: var(--space-5);
    --row-py: var(--space-2);
    --card-p: var(--space-4);
    --control-h: 2.25rem;
    --topbar-h: 3.5rem;
    --rail-w: 14.75rem;
    --accent-h: 168;
    --accent-light: ${ACCENT_TOKENS[0]?.lightFallbackHex ?? "#0a654c"};
    --accent-light-hover: ${ACCENT_TOKENS[0]?.lightHoverHex ?? "#02523d"};
    --accent-dark: ${ACCENT_TOKENS[0]?.darkFallbackHex ?? "#73e6c8"};
    --accent-dark-hover: ${ACCENT_TOKENS[0]?.darkHoverHex ?? "#86f3d5"};
    --ink-light: ${ACCENT_TOKENS[0]?.lightInkHex ?? "#ffffff"};
    --ink-dark: ${ACCENT_TOKENS[0]?.darkInkHex ?? "#071f1b"};
    ${renderSurfaceBlock("dark")};
    ${renderComponentTokens()};
    accent-color: var(--accent);
  }
  ${renderAccentRules()}
  :root[data-theme="dark"] { ${renderSurfaceBlock("dark")}; }
  :root[data-theme="light"] { ${renderSurfaceBlock("light")}; }
  @media (prefers-color-scheme: light) {
    :root[data-theme="auto"] { ${renderSurfaceBlock("light")}; }
  }
  :root[data-signals="monochrome"] { ${renderSignalDecls("dark", "monochrome")}; }
  :root[data-theme="light"][data-signals="monochrome"] { ${renderSignalDecls("light", "monochrome")}; }
  @media (prefers-color-scheme: light) {
    :root[data-theme="auto"][data-signals="monochrome"] { ${renderSignalDecls("light", "monochrome")}; }
  }
  @media (prefers-contrast: more) {
    :root, :root[data-theme="dark"] { ${renderHighContrastBlock("dark")}; }
    :root[data-theme="light"] { ${renderHighContrastBlock("light")}; }
    @media (prefers-color-scheme: light) {
      :root[data-theme="auto"] { ${renderHighContrastBlock("light")}; }
    }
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
    :root { --bg-glow: none; --accent-soft: var(--p-accent-soft-dark-fb); --accent-ring: var(--p-accent-ring-dark-fb); }
    :root[data-theme="light"] { --accent-soft: var(--p-accent-soft-light-fb); --accent-ring: var(--p-accent-ring-light-fb); }
    @media (prefers-color-scheme: light) {
      :root[data-theme="auto"] { --bg-glow: none; --accent-soft: var(--p-accent-soft-light-fb); --accent-ring: var(--p-accent-ring-light-fb); }
    }
  }
  :root[data-density="compact"] { --step: var(--space-2); --gap: var(--space-3); --row-py: var(--space-1); --card-p: var(--space-3); --control-h: var(--space-8); }
  :root[data-density="spacious"] { --step: var(--space-4); --gap: var(--space-6); --row-py: var(--space-3); --card-p: var(--space-5); --control-h: var(--space-10); }
}
`;
