export type HubId = "needs-you" | "incidents" | "health-waste" | "sessions";

export type AccentId = "emerald" | "cyan" | "violet" | "amber" | "slate";

export type ThemeMode = "auto" | "dark" | "light";

export type SignalMode = "semantic" | "monochrome";

export type DensityMode = "compact" | "comfortable" | "spacious";

export type LayoutMode = "grid" | "grouped";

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
  readonly sort: string;
  readonly layout: LayoutMode;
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
  readonly terminalDockEnabled?: boolean | undefined;
  readonly hostId?: string | undefined;
  readonly csrfToken?: string | undefined;
  readonly fragmentOnly?: boolean | undefined;
  readonly stylesheetHref?: string | undefined;
  readonly nowMs?: number | undefined;
  readonly build?: BuildInfoSummary | undefined;
}

export interface HubDefinition<TViewModel = unknown> {
  readonly id: HubId;
  readonly label: string;
  readonly group: "primary";
  readonly chordKey: string;
  readonly iconSvgPath: string;
  readonly fleetOnly?: boolean | undefined;
  readonly render: (vm: TViewModel, q: MonitorQuery, extras: RenderExtras) => string;
}

export interface FilterPresetDefinition {
  readonly id: string;
  readonly hub: HubId;
  readonly tab?: string | undefined;
  readonly label: string;
  readonly patch: Readonly<Partial<Pick<MonitorQuery, "filter" | "group" | "q">>>;
}
