import { ownValue } from "../../shared/guards.ts";
import { escapeHtml as esc } from "./escape.ts";
import type {
  AccentId,
  DensityMode,
  HubId,
  LayoutMode,
  MonitorQuery,
  SignalMode,
  ThemeMode,
} from "./registry-types.ts";
import { ACCENT_IDS } from "./styles/index.ts";

/** Parsed query parameters for rendering monitor views and links. */
export type Query = MonitorQuery;

interface SubTabEntry {
  readonly id: string;
  readonly label: string;
}

interface ResolvedHubRoute {
  readonly hub: HubId;
  readonly tab: string;
}

const LEGACY_VIEW_MAP: Readonly<Record<string, ResolvedHubRoute>> = Object.freeze({
  "needs-you": { hub: "needs-you", tab: "" },
  needsyou: { hub: "needs-you", tab: "" },
  overview: { hub: "needs-you", tab: "" },
  incidents: { hub: "incidents", tab: "active" },
  bottlenecks: { hub: "incidents", tab: "active" },
  pulls: { hub: "incidents", tab: "pulls" },
  prs: { hub: "incidents", tab: "pulls" },
  alerts: { hub: "incidents", tab: "alerts" },
  slow: { hub: "incidents", tab: "slow" },
  checks: { hub: "incidents", tab: "slow" },
  main: { hub: "incidents", tab: "main" },
  "health-waste": { hub: "health-waste", tab: "matrix" },
  repositories: { hub: "health-waste", tab: "matrix" },
  repos: { hub: "health-waste", tab: "matrix" },
  configuration: { hub: "health-waste", tab: "configuration" },
  config: { hub: "health-waste", tab: "configuration" },
  delivery: { hub: "health-waste", tab: "targets" },
  targets: { hub: "health-waste", tab: "targets" },
  activity: { hub: "health-waste", tab: "activity" },
  metrics: { hub: "health-waste", tab: "metrics" },
  devex: { hub: "health-waste", tab: "devex" },
  "outer-loop": { hub: "health-waste", tab: "devex" },
  spend: { hub: "health-waste", tab: "workflows" },
  workflows: { hub: "health-waste", tab: "workflows" },
  limits: { hub: "health-waste", tab: "limits" },
  models: { hub: "health-waste", tab: "models" },
  credentials: { hub: "health-waste", tab: "credentials" },
  diagnostics: { hub: "health-waste", tab: "collection" },
  health: { hub: "health-waste", tab: "collection" },
  collection: { hub: "health-waste", tab: "collection" },
  traces: { hub: "health-waste", tab: "traces" },
  trace: { hub: "health-waste", tab: "traces" },
  worktrees: { hub: "health-waste", tab: "worktrees" },
  sources: { hub: "health-waste", tab: "sources" },
  sessions: { hub: "sessions", tab: "workspace" },
  live: { hub: "sessions", tab: "live" },
  hil: { hub: "sessions", tab: "live" },
});

/** Primary sub-tabs rendered inside each of the 4 operator use-case views. */
export const HUB_SUB_TABS: Readonly<Record<HubId, readonly SubTabEntry[]>> = Object.freeze({
  "needs-you": Object.freeze([]),
  incidents: Object.freeze([
    Object.freeze({ id: "active", label: "Active incidents" }),
    Object.freeze({ id: "pulls", label: "Pull requests" }),
    Object.freeze({ id: "alerts", label: "Alerts" }),
    Object.freeze({ id: "slow", label: "Slow checks" }),
    Object.freeze({ id: "main", label: "Main branch" }),
  ]),
  "health-waste": Object.freeze([
    Object.freeze({ id: "matrix", label: "Fleet matrix" }),
    Object.freeze({ id: "workflows", label: "Spend & waste" }),
    Object.freeze({ id: "targets", label: "Delivery & DevEx" }),
    Object.freeze({ id: "configuration", label: "Configuration" }),
    Object.freeze({ id: "collection", label: "Diagnostics" }),
  ]),
  sessions: Object.freeze([
    Object.freeze({ id: "workspace", label: "Terminal workspace" }),
    Object.freeze({ id: "live", label: "Live activity" }),
  ]),
});

const EXTRA_VALID_TABS: Readonly<Record<HubId, readonly string[]>> = Object.freeze({
  "needs-you": Object.freeze([]),
  incidents: Object.freeze([]),
  "health-waste": Object.freeze([
    "spend",
    "delivery",
    "diagnostics",
    "repositories",
    "activity",
    "metrics",
    "devex",
    "limits",
    "models",
    "credentials",
    "traces",
    "worktrees",
    "sources",
  ]),
  sessions: Object.freeze(["stream"]),
});

const TAB_CANONICAL_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  spend: "workflows",
  delivery: "targets",
  diagnostics: "collection",
  repositories: "matrix",
  stream: "live",
});

function defaultTabOf(hub: HubId): string {
  return HUB_SUB_TABS[hub][0]?.id ?? "";
}

/** Standard row pagination page sizes displayed in table controls. */
export const PAGE_SIZES = Object.freeze(["10", "15", "25", "50"] as const);
const ACCEPTED_PAGE_SIZES = Object.freeze(["10", "12", "15", "24", "25", "50", "100"] as const);
const THEMES: readonly ThemeMode[] = Object.freeze(["auto", "dark", "light"]);
const SIGNALS: readonly SignalMode[] = Object.freeze(["semantic", "monochrome"]);
const DENSITIES: readonly DensityMode[] = Object.freeze(["compact", "comfortable", "spacious"]);
const LAYOUTS: readonly LayoutMode[] = Object.freeze(["grid", "grouped"]);
const SAFE_SORT_RE = /^[a-z0-9_-]{1,32}$/u;

const LEGACY_ACCENT_MAP: Readonly<Record<string, AccentId>> = Object.freeze({
  green: "emerald",
  blue: "cyan",
  orange: "amber",
  gray: "slate",
});

const LEGACY_DENSITY_MAP: Readonly<Record<string, DensityMode>> = Object.freeze({
  regular: "comfortable",
  relaxed: "spacious",
});

const DEFAULTS: Query = Object.freeze({
  hub: "needs-you",
  tab: "",
  view: "needs-you",
  repo: "",
  q: "",
  filter: "",
  group: "",
  sort: "",
  layout: "grid",
  page: "1",
  size: "15",
  open: "",
  theme: "auto",
  accent: "emerald",
  signals: "semantic",
  density: "comfortable",
  flash: "",
});

function pick<T extends string>(value: string | null, states: readonly T[], fallback: T): T {
  return value && (states as readonly string[]).includes(value) ? (value as T) : fallback;
}

function isTabValidForHub(hub: HubId, tab: string): boolean {
  if (!tab) return false;
  return HUB_SUB_TABS[hub].some((entry) => entry.id === tab) || EXTRA_VALID_TABS[hub].includes(tab);
}

/** Resolve any canonical or legacy ?view= and ?tab= combination into one of the 4 hubs. */
export function resolveHubRoute(
  viewParam: string | null,
  tabParam?: string | null,
): ResolvedHubRoute {
  const key = (viewParam ?? "needs-you").trim().toLowerCase();
  const mapped = ownValue(LEGACY_VIEW_MAP, key) ?? { hub: "needs-you", tab: "" };
  const rawTab = (tabParam ?? "").trim().toLowerCase();
  const normalizedTab = ownValue(TAB_CANONICAL_ALIASES, rawTab) ?? rawTab;
  if (isTabValidForHub(mapped.hub, normalizedTab)) {
    return { hub: mapped.hub, tab: normalizedTab };
  }
  return mapped;
}

function resolveMappedPref(params: URLSearchParams): {
  readonly accent: AccentId;
  readonly density: DensityMode;
  readonly signals: SignalMode;
} {
  const rawAccent = params.get("accent");
  const mappedAccent = rawAccent ? (ownValue(LEGACY_ACCENT_MAP, rawAccent) ?? rawAccent) : null;
  const rawDensity = params.get("density") ?? params.get("spacing");
  const mappedDensity = rawDensity
    ? (ownValue(LEGACY_DENSITY_MAP, rawDensity) ?? rawDensity)
    : null;
  const rawSignals = params.get("signals");
  const mappedSignals = rawSignals === "palette" ? "monochrome" : rawSignals;
  return {
    accent: pick(mappedAccent, ACCENT_IDS, DEFAULTS.accent),
    density: pick(mappedDensity, DENSITIES, DEFAULTS.density),
    signals: pick(mappedSignals, SIGNALS, DEFAULTS.signals),
  };
}

/** Parse URL search parameters into a sanitized, immutable console query object. */
export function parseQuery(params: URLSearchParams, fallbackTheme: ThemeMode = "auto"): Query {
  const route = resolveHubRoute(params.get("view"), params.get("tab"));
  const pageRaw = Number(params.get("page"));
  const rawSort = (params.get("sort") ?? "").trim().toLowerCase();
  const prefs = resolveMappedPref(params);

  return Object.freeze({
    hub: route.hub,
    tab: route.tab,
    view: route.hub,
    repo: (params.get("repo") ?? "").trim(),
    q: (params.get("q") ?? "").trim().slice(0, 240),
    filter: params.get("filter") ?? "",
    group: params.get("group") ?? "",
    sort: SAFE_SORT_RE.test(rawSort) ? rawSort : "",
    layout: pick(params.get("layout"), LAYOUTS, DEFAULTS.layout),
    open: params.get("open") ?? "",
    page: Number.isSafeInteger(pageRaw) && pageRaw > 0 ? String(pageRaw) : "1",
    size: pick(params.get("size"), ACCEPTED_PAGE_SIZES, DEFAULTS.size),
    theme: pick(params.get("theme"), THEMES, fallbackTheme),
    accent: prefs.accent,
    signals: prefs.signals,
    density: prefs.density,
    flash: (params.get("flash") ?? "").trim().slice(0, 48),
  });
}

const SERIALIZED_KEYS: readonly (readonly [keyof Query, string])[] = Object.freeze([
  ["repo", "repo"],
  ["q", "q"],
  ["filter", "filter"],
  ["group", "group"],
  ["sort", "sort"],
  ["layout", "layout"],
  ["page", "page"],
  ["size", "size"],
  ["open", "open"],
  ["theme", "theme"],
  ["accent", "accent"],
  ["signals", "signals"],
  ["density", "density"],
]);

function serializeEntries(q: Query): [string, string][] {
  const out: [string, string][] = [];
  if (q.hub !== DEFAULTS.hub) out.push(["view", q.hub]);
  if (q.tab && q.tab !== defaultTabOf(q.hub)) out.push(["tab", q.tab]);
  for (const [field, param] of SERIALIZED_KEYS) {
    const val = q[field];
    if (val && val !== DEFAULTS[field]) out.push([param, val]);
  }
  return out;
}

function rawUrl(q: Query, patch: Partial<Query> = {}): string {
  const merged: Query = { ...q, ...patch };
  const qs = new URLSearchParams(serializeEntries(merged)).toString();
  return qs ? `/?${qs}` : "/";
}

/** Build an HTML-escaped console URL preserving active preferences and applying a patch. */
export function url(q: Query, patch: Partial<Query> = {}): string {
  return esc(rawUrl(q, patch));
}

/** Build an unescaped URL targeting a specific hub while clearing view-local filters. */
export function rawTarget(q: Query, hub: HubId, patch: Partial<Query> = {}): string {
  const tab = patch.tab ?? defaultTabOf(hub);
  return rawUrl(q, {
    hub,
    view: hub,
    tab,
    filter: "",
    group: "",
    sort: "",
    q: "",
    page: "1",
    open: "",
    flash: "",
    ...patch,
  });
}

/** Build an HTML-escaped URL targeting a specific hub while clearing view-local filters. */
export function target(q: Query, hub: HubId, patch: Partial<Query> = {}): string {
  return esc(rawTarget(q, hub, patch));
}

/** Render hidden form inputs preserving active query fields outside the excluded keys. */
export function hidden(q: Query, exclude: readonly (keyof Query)[]): string {
  const skip = new Set<string>(exclude);
  return serializeEntries(q)
    .filter(([k]) => !skip.has(k))
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("");
}
