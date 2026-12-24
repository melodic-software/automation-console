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
  | "chevron-right"
  | "dots"
  | "play"
  | "tag"
  | "radar"
  | "sun"
  | "copy"
  | "filter"
  | "refresh"
  | "sparkles"
  | "video"
  | "lock"
  | "expand";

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
  "needs-you": Object.freeze({
    base: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3.5 14h5l1.5 2.5h4l1.5-2.5h5"/>',
    activeAccent:
      '<rect x="3" y="4" width="18" height="16" rx="2.5" fill="currentColor" fill-opacity="0.16" stroke="none"/>',
  }),
  sessions: Object.freeze({
    base: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m7.5 15 3.5-3-3.5-3M13 15h3.5"/>',
    activeAccent:
      '<rect x="3" y="4" width="18" height="16" rx="2.5" fill="currentColor" fill-opacity="0.16" stroke="none"/>',
  }),
  runs: Object.freeze({
    base: '<circle cx="12" cy="12" r="8.5"/><path d="m10 8.5 5.5 3.5-5.5 3.5V8.5Z"/>',
    activeAccent:
      '<circle cx="12" cy="12" r="8.5" fill="currentColor" fill-opacity="0.16" stroke="none"/>',
  }),
  system: Object.freeze({
    base: '<path d="M2.5 12h4l2.75-7 5.5 14 2.75-7h4"/>',
    activeAccent:
      '<circle cx="12" cy="12" r="8.5" fill="currentColor" fill-opacity="0.14" stroke="none"/>',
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
  dots: Object.freeze({
    base: '<circle cx="5.5" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.5" fill="currentColor" stroke="none"/>',
  }),
  play: Object.freeze({
    base: '<path d="M7 4.8 19 12 7 19.2V4.8Z"/>',
  }),
  tag: Object.freeze({
    base: '<path d="M4 12.4V5.5A1.5 1.5 0 0 1 5.5 4h6.9l7.6 7.6a1.5 1.5 0 0 1 0 2.1l-6.3 6.3a1.5 1.5 0 0 1-2.1 0L4 12.4Z"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor" stroke="none"/>',
  }),
  radar: Object.freeze({
    base: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4"/><path d="M12 12 17.5 6.5"/>',
  }),
  sun: Object.freeze({
    base: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4"/>',
  }),
  copy: Object.freeze({
    base: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2"/><path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5"/>',
  }),
  filter: Object.freeze({
    base: '<path d="M3.5 5h17l-6.2 7.2v5.8l-4.6 1.8v-7.6L3.5 5Z"/>',
  }),
  refresh: Object.freeze({
    base: '<path d="M19.5 12a7.5 7.5 0 1 1-2.1-5.2M19.5 4.2v4.2h-4.2"/>',
  }),
  sparkles: Object.freeze({
    base: '<path d="M12 3 13.8 8.2 19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z"/>',
  }),
  video: Object.freeze({
    base: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-2.5v9L16 14v-4Z"/>',
  }),
  lock: Object.freeze({
    base: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  }),
  expand: Object.freeze({
    base: '<path d="M15 4h5v5M9 20H4v-5M20 4l-6 6M4 20l6-6"/>',
  }),
});

const SPRITE_ICON_NAMES: readonly IconName[] = Object.freeze([
  "needs-you",
  "sessions",
  "runs",
  "system",
  "play",
  "sparkles",
  "video",
  "lock",
  "expand",
  "search",
  "sliders",
  "close",
  "arrow-up-right",
]);

export function renderIconSprite(): string {
  const symbols = SPRITE_ICON_NAMES.map(
    (name) =>
      `<symbol id="ic-${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${ICON_SHAPES[name].base}</symbol>`,
  ).join("");
  return `<svg class="icon-sprite" aria-hidden="true"><defs>${symbols}</defs></svg>`;
}

export function getIconInnerSvg(name: IconName, active = false): string {
  const shape = ICON_SHAPES[name];
  if (active && shape.activeAccent) return `${shape.activeAccent}${shape.base}`;
  return shape.base;
}

export function renderIcon(name: IconName, options: IconOptions = {}): string {
  const rawSize = options.size ?? 16;
  const size = Number.isFinite(rawSize) && rawSize > 0 ? Math.round(rawSize) : 16;
  const classAttr = options.className ? ` class="${escapeHtml(options.className)}"` : "";
  const inner = getIconInnerSvg(name, Boolean(options.active));
  return `<svg${classAttr} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}
