/**
 * Declarative registry contracts for the dashboard UI, design tokens, hubs,
 * widgets, tables, actions, and saved filter presets.
 * Zero sibling imports so the dashboard module graph stays strictly acyclic.
 */

export type HubId =
  "overview" | "pulls" | "repositories" | "delivery" | "spend" | "live" | "diagnostics";

export type AccentId = "emerald" | "cyan" | "violet" | "amber" | "slate";
export type ThemeMode = "auto" | "dark" | "light";
export type SignalMode = "semantic" | "monochrome";
export type DensityMode = "compact" | "comfortable" | "spacious";
export type ToneKind = "ok" | "warn" | "danger" | "info" | "neutral";

export interface DesignTokens {
  readonly accent: AccentId;
  readonly label: string;
  readonly hue: number;
  readonly lightOklch: string;
  readonly lightHoverOklch: string;
  readonly darkOklch: string;
  readonly darkHoverOklch: string;
  readonly p3LightOklch?: string | undefined;
  readonly p3LightHoverOklch?: string | undefined;
  readonly p3DarkOklch?: string | undefined;
  readonly p3DarkHoverOklch?: string | undefined;
  readonly lightFallbackHex: string;
  readonly lightHoverHex: string;
  readonly darkFallbackHex: string;
  readonly darkHoverHex: string;
  readonly lightInkHex: string;
  readonly darkInkHex: string;
}

export interface SurfaceHexPalette {
  readonly bg: string;
  readonly surface: string;
  readonly surfaceElevated: string;
  readonly surfaceHover: string;
  readonly surfaceTrack: string;
  readonly border: string;
  readonly edge: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly textMuted: string;
}

export interface SignalHexPalette {
  readonly ok: string;
  readonly okBg: string;
  readonly warn: string;
  readonly warnBg: string;
  readonly danger: string;
  readonly dangerBg: string;
  readonly info: string;
  readonly infoBg: string;
  readonly neutral: string;
  readonly neutralBg: string;
}

export interface BadgeCell {
  readonly text: string | number;
  readonly tone: ToneKind;
}

export interface MonitorQuery {
  readonly hub: HubId;
  readonly tab: string;
  readonly view: string;
  readonly repo: string;
  readonly q: string;
  readonly filter: string;
  readonly group: string;
  readonly page: string;
  readonly size: string;
  readonly open: string;
  readonly theme: ThemeMode;
  readonly accent: AccentId;
  readonly signals: SignalMode;
  readonly density: DensityMode;
  readonly flash: string;
}

interface BuildInfoSummary {
  readonly version: string;
  readonly bootedCommit: string | null;
  readonly headCommit: string | null;
  readonly startedAt: string;
  readonly stale: boolean;
}

export interface RenderExtras {
  readonly liveConsole?: boolean | undefined;
  readonly hilEnabled?: boolean | undefined;
  readonly csrfToken?: string | undefined;
  readonly fragmentOnly?: boolean | undefined;
  readonly stylesheetHref?: string | undefined;
  readonly build?: BuildInfoSummary | undefined;
}

interface SubTabDefinition<TViewModel = unknown> {
  readonly id: string;
  readonly label: string;
  readonly legacyView?: string | undefined;
  readonly fleetOnly?: boolean | undefined;
  readonly badgeCount?: ((vm: TViewModel, q: MonitorQuery) => number) | undefined;
}

export interface HubDefinition<TViewModel = unknown> {
  readonly id: HubId;
  readonly label: string;
  readonly shortLabel: string;
  readonly group: "workspace" | "operations" | "analytics" | "system";
  readonly iconSvgPath: string;
  readonly fleetOnly?: boolean | undefined;
  readonly subTabs: readonly SubTabDefinition<TViewModel>[];
  readonly render: (vm: TViewModel, q: MonitorQuery, extras: RenderExtras) => string;
}

export interface WidgetDefinition<TViewModel = unknown> {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly defaultVisible: boolean;
  readonly defaultOrder: number;
  readonly dataSection?: string | undefined;
  readonly span?: "full" | "half" | undefined;
  readonly render: (vm: TViewModel, q: MonitorQuery) => string;
}

export interface FilterPresetDefinition {
  readonly id: string;
  readonly hub: HubId;
  readonly tab?: string | undefined;
  readonly label: string;
  readonly patch: Readonly<Partial<Pick<MonitorQuery, "filter" | "group" | "q">>>;
}
