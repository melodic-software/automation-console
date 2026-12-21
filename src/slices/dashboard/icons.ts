/**
 * Normalized 24x24 keyline SVG icon library (20x20 live area, 2px trim).
 * Pure zero-I/O, zero external assets, strict CSP compliant, aria-hidden by default.
 */

import { escapeHtml } from "./escape.ts";
import type { HubId } from "./registry-types.ts";

type UiIconName =
  | "menu"
  | "close"
  | "search"
  | "sliders"
  | "brand"
  | "help"
  | "presets"
  | "arrow-right"
  | "arrow-up-right"
  | "chevron-right";

export type IconName = HubId | UiIconName;

export interface IconOptions {
  readonly size?: number;
  readonly active?: boolean;
  readonly className?: string;
}

interface IconShape {
  readonly base: string;
  readonly activeAccent?: string;
}

const ICON_SHAPES: Readonly<Record<IconName, IconShape>> = Object.freeze({
  overview: Object.freeze({
    base: '<rect x="3" y="3" width="7.5" height="7.5" rx="1.75"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.75"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.75"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.75"/>',
    activeAccent:
      '<rect x="3" y="3" width="7.5" height="7.5" rx="1.75" fill="currentColor" fill-opacity="0.18" stroke="none"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.75" fill="currentColor" fill-opacity="0.18" stroke="none"/>',
  }),
  pulls: Object.freeze({
    base: '<circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/><path d="M6.5 9v10M13 6.5h2.5a2 2 0 0 1 2 2V15"/><path d="m14.5 4.5-2 2 2 2"/>',
    activeAccent:
      '<circle cx="6.5" cy="6.5" r="2.5" fill="currentColor" fill-opacity="0.2" stroke="none"/><circle cx="17.5" cy="17.5" r="2.5" fill="currentColor" fill-opacity="0.2" stroke="none"/>',
  }),
  repositories: Object.freeze({
    base: '<path d="M4.5 19V5a2.5 2.5 0 0 1 2.5-2.5H19.5v19H7a2.5 2.5 0 0 1 0-5h12.5"/>',
    activeAccent:
      '<rect x="4.5" y="2.5" width="15" height="14" rx="2" fill="currentColor" fill-opacity="0.15" stroke="none"/>',
  }),
  live: Object.freeze({
    base: '<path d="M2.5 12h4l2.75-7 5.5 14 2.75-7h4"/>',
    activeAccent:
      '<circle cx="12" cy="12" r="8.5" fill="currentColor" fill-opacity="0.12" stroke="none"/>',
  }),
  delivery: Object.freeze({
    base: '<path d="M3.5 3.5v17h17"/><path d="m7 14.5 3.5-3.5 3.5 2.5 5-6"/>',
    activeAccent:
      '<polygon points="7,14.5 10.5,11 14,13.5 19,7.5 19,20.5 7,20.5" fill="currentColor" fill-opacity="0.16" stroke="none"/>',
  }),
  spend: Object.freeze({
    base: '<path d="M12 3v18M16.5 7.5a3.5 3.5 0 0 0-3.5-2.5h-2a3 3 0 0 0 0 6h2a3 3 0 0 1 0 6h-2.5a3.5 3.5 0 0 1-3.5-2.5"/>',
    activeAccent:
      '<circle cx="12" cy="12" r="9" fill="currentColor" fill-opacity="0.14" stroke="none"/>',
  }),
  diagnostics: Object.freeze({
    base: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m7.5 15 3.5-3-3.5-3M13 15h3.5"/>',
    activeAccent:
      '<rect x="3" y="4" width="18" height="16" rx="2.5" fill="currentColor" fill-opacity="0.16" stroke="none"/>',
  }),
  menu: Object.freeze({
    base: '<path d="M4 6.5h16M4 12h16M4 17.5h16"/>',
  }),
  close: Object.freeze({
    base: '<path d="M6 6 18 18M18 6 6 18"/>',
  }),
  search: Object.freeze({
    base: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m20 20-4.5-4.5"/>',
    activeAccent:
      '<circle cx="10.5" cy="10.5" r="6.5" fill="currentColor" fill-opacity="0.16" stroke="none"/>',
  }),
  sliders: Object.freeze({
    base: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.25" fill="var(--surface, none)"/><circle cx="15" cy="17" r="2.25" fill="var(--surface, none)"/>',
  }),
  brand: Object.freeze({
    base: '<rect x="3" y="4" width="18" height="4" rx="1.25" fill="currentColor" stroke="none"/><rect x="3" y="10" width="12.5" height="4" rx="1.25" fill="currentColor" stroke="none"/><rect x="3" y="16" width="7" height="4" rx="1.25" fill="currentColor" stroke="none"/>',
  }),
  help: Object.freeze({
    base: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.25a2.5 2.5 0 0 1 4.75 1c0 1.75-2.25 2-2.25 3.25"/><circle cx="12" cy="17" r="0.75" fill="currentColor" stroke="none"/>',
    activeAccent:
      '<circle cx="12" cy="12" r="9" fill="currentColor" fill-opacity="0.14" stroke="none"/>',
  }),
  presets: Object.freeze({
    base: '<path d="M6 4.5h12a1.5 1.5 0 0 1 1.5 1.5v14.5L12 16l-7.5 4.5V6A1.5 1.5 0 0 1 6 4.5Z"/>',
    activeAccent:
      '<path d="M6 4.5h12a1.5 1.5 0 0 1 1.5 1.5v14.5L12 16l-7.5 4.5V6A1.5 1.5 0 0 1 6 4.5Z" fill="currentColor" fill-opacity="0.18" stroke="none"/>',
  }),
  "arrow-right": Object.freeze({
    base: '<path d="M5 12h14m-5.5-5.5L19 12l-5.5 5.5"/>',
  }),
  "arrow-up-right": Object.freeze({
    base: '<path d="M7 17 17 7M9 7h8v8"/>',
  }),
  "chevron-right": Object.freeze({
    base: '<path d="m9.5 6 6 6-6 6"/>',
  }),
});

/**
 * Return the normalized 24x24 inner SVG markup for a named icon.
 */
export function getIconInnerSvg(name: IconName, active = false): string {
  const shape = ICON_SHAPES[name];
  if (active && shape.activeAccent) return `${shape.activeAccent}${shape.base}`;
  return shape.base;
}

/**
 * Render an accessible, normalized 24x24 keyline SVG icon (`stroke-width="1.75"`).
 */
export function renderIcon(name: IconName, options: IconOptions = {}): string {
  const rawSize = options.size ?? 16;
  const size = Number.isFinite(rawSize) && rawSize > 0 ? Math.round(rawSize) : 16;
  const classAttr = options.className ? ` class="${escapeHtml(options.className)}"` : "";
  const inner = getIconInnerSvg(name, Boolean(options.active));
  return `<svg${classAttr} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}
