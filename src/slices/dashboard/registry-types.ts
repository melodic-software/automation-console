/** Canonical operator use-case views in the Left Navigation Rail. */
export type HubId = "needs-you" | "incidents" | "health-waste" | "sessions";

/** Supported console accent palettes. */
export type AccentId = "emerald" | "cyan" | "violet" | "amber" | "slate";

/** Supported console color themes. */
export type ThemeMode = "auto" | "dark" | "light";

/** Supported signal color rendering modes. */
export type SignalMode = "semantic" | "monochrome";

/** Supported row and spacing density modes. */
export type DensityMode = "compact" | "comfortable" | "spacious";

/** Supported list layout modes for operator queues. */
export type LayoutMode = "grid" | "grouped";

/** Semantic status tone used across badges, pills, and charts. */
export type ToneKind = "ok" | "warn" | "danger" | "info" | "neutral";

/** Accent palette token descriptor for CSS emission and contrast verification. */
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

/** Surface color hex palette for contrast verification. */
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

/** Semantic signal color hex palette for contrast verification. */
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

/** Structured badge cell for tabular listings. */
export interface BadgeCell {
  readonly text: string | number;
  readonly tone: ToneKind;
}

/** Parsed URL query state for the monitor console. */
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

/** Runtime server options passed into the pure dashboard HTML renderer. */
export interface RenderExtras {
  readonly liveConsole?: boolean | undefined;
  readonly hilEnabled?: boolean | undefined;
  readonly terminalDockEnabled?: boolean | undefined;
  readonly hostId?: string | undefined;
  readonly csrfToken?: string | undefined;
  readonly fragmentOnly?: boolean | undefined;
  readonly stylesheetHref?: string | undefined;
  readonly build?: BuildInfoSummary | undefined;
}

/** Single-SSOT descriptor for a primary Left-Rail navigation hub. */
export interface HubDefinition<TViewModel = unknown> {
  readonly id: HubId;
  readonly label: string;
  readonly group: "primary";
  readonly chordKey: string;
  readonly iconSvgPath: string;
  readonly fleetOnly?: boolean | undefined;
  readonly render: (vm: TViewModel, q: MonitorQuery, extras: RenderExtras) => string;
}

/** Quick-filter preset descriptor for listings. */
export interface FilterPresetDefinition {
  readonly id: string;
  readonly hub: HubId;
  readonly tab?: string | undefined;
  readonly label: string;
  readonly patch: Readonly<Partial<Pick<MonitorQuery, "filter" | "group" | "q">>>;
}
