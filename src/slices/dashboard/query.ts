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
  inbox: { hub: "needs-you", tab: "" },
  "needs-you": { hub: "needs-you", tab: "" },
  needsyou: { hub: "needs-you", tab: "" },
  overview: { hub: "needs-you", tab: "" },
  sessions: { hub: "sessions", tab: "workspace" },
  runs: { hub: "runs", tab: "live" },
  live: { hub: "runs", tab: "live" },
  hil: { hub: "runs", tab: "live" },
  system: { hub: "system", tab: "incidents" },
  incidents: { hub: "system", tab: "incidents" },
  bottlenecks: { hub: "system", tab: "incidents" },
  pulls: { hub: "system", tab: "pulls" },
  prs: { hub: "system", tab: "pulls" },
  alerts: { hub: "system", tab: "alerts" },
  slow: { hub: "system", tab: "slow" },
  checks: { hub: "system", tab: "slow" },
  main: { hub: "system", tab: "main" },
  "health-waste": { hub: "system", tab: "matrix" },
  repositories: { hub: "system", tab: "matrix" },
  repos: { hub: "system", tab: "matrix" },
  configuration: { hub: "system", tab: "configuration" },
  config: { hub: "system", tab: "configuration" },
  delivery: { hub: "system", tab: "targets" },
  targets: { hub: "system", tab: "targets" },
  activity: { hub: "system", tab: "activity" },
  metrics: { hub: "system", tab: "metrics" },
  devex: { hub: "system", tab: "devex" },
  "outer-loop": { hub: "system", tab: "devex" },
  spend: { hub: "system", tab: "workflows" },
  workflows: { hub: "system", tab: "workflows" },
  limits: { hub: "system", tab: "limits" },
  models: { hub: "system", tab: "models" },
  credentials: { hub: "system", tab: "credentials" },
  diagnostics: { hub: "system", tab: "collection" },
  health: { hub: "system", tab: "collection" },
  collection: { hub: "system", tab: "collection" },
  traces: { hub: "system", tab: "traces" },
  trace: { hub: "system", tab: "traces" },
  worktrees: { hub: "system", tab: "worktrees" },
  sources: { hub: "system", tab: "sources" },
});

export const HUB_SUB_TABS: Readonly<Record<HubId, readonly SubTabEntry[]>> = Object.freeze({
  "needs-you": Object.freeze([]),
  sessions: Object.freeze([Object.freeze({ id: "workspace", label: "Terminal workspace" })]),
  runs: Object.freeze([Object.freeze({ id: "live", label: "Live runs & controls" })]),
  system: Object.freeze([
    Object.freeze({ id: "incidents", label: "Incidents" }),
    Object.freeze({ id: "matrix", label: "Fleet & Levers" }),
    Object.freeze({ id: "workflows", label: "Spend & Waste" }),
    Object.freeze({ id: "targets", label: "Delivery & Traces" }),
    Object.freeze({ id: "worktrees", label: "Worktrees & Diagnostics" }),
  ]),
});

const EXTRA_VALID_TABS: Readonly<Record<HubId, readonly string[]>> = Object.freeze({
  "needs-you": Object.freeze([]),
  sessions: Object.freeze(["live", "stream"]),
  runs: Object.freeze(["stream"]),
  system: Object.freeze([
    "active",
    "pulls",
    "alerts",
    "slow",
    "main",
    "configuration",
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
    "collection",
    "sources",
  ]),
});

const TAB_CANONICAL_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  spend: "workflows",
  delivery: "targets",
  diagnostics: "collection",
  repositories: "matrix",
  stream: "live",
});

const SYSTEM_BREADCRUMB_MAP: Readonly<Record<string, readonly [string, string]>> = Object.freeze({
  incidents: ["Incidents", "Active incidents"],
  active: ["Incidents", "Active incidents"],
  pulls: ["Incidents", "Pull requests"],
  alerts: ["Incidents", "Alerts"],
  slow: ["Incidents", "Slow checks"],
  main: ["Incidents", "Main branch"],
  matrix: ["Fleet & Levers", "Fleet matrix & levers"],
  configuration: ["Fleet & Levers", "Configuration"],
  workflows: ["Spend & Waste", "By workflow"],
  limits: ["Spend & Waste", "Turn limits"],
  models: ["Spend & Waste", "By model"],
  credentials: ["Spend & Waste", "By credential"],
  targets: ["Delivery & Traces", "Exit targets"],
  activity: ["Delivery & Traces", "Stage activity"],
  metrics: ["Delivery & Traces", "KPI scorecard"],
  devex: ["Delivery & Traces", "DevEx & outer loop"],
  traces: ["Delivery & Traces", "Correlated traces"],
  worktrees: ["Worktrees & Diagnostics", "Local worktrees"],
  collection: ["Worktrees & Diagnostics", "Collection health"],
  sources: ["Worktrees & Diagnostics", "Data sources"],
});

export function resolveBreadcrumbLabel(hub: HubId, tab: string, fallback: string): string {
  if (hub !== "system") return fallback;
  const pair = ownValue(SYSTEM_BREADCRUMB_MAP, tab || "incidents") ?? [
    "Incidents",
    "Active incidents",
  ];
  return `System / ${pair[0]} / ${pair[1]}`;
}

function defaultTabOf(hub: HubId): string {
  return HUB_SUB_TABS[hub][0]?.id ?? "";
}

export const PAGE_SIZES = Object.freeze(["10", "15", "25", "50"] as const);
const LEGACY_PAGE_SIZE_MAP: Readonly<Record<string, (typeof PAGE_SIZES)[number]>> = Object.freeze({
  "12": "15",
  "24": "25",
  "100": "50",
});
const THEMES: readonly ThemeMode[] = Object.freeze(["auto", "dark", "light"]);
const SIGNALS: readonly SignalMode[] = Object.freeze(["semantic", "monochrome"]);
const DENSITIES: readonly DensityMode[] = Object.freeze(["compact", "comfortable", "spacious"]);
const LAYOUTS: readonly LayoutMode[] = Object.freeze(["grid", "grouped"]);
const VALID_SORT_KEYS = new Set([
  "priority",
  "priority-asc",
  "severity",
  "severity-asc",
  "updated-desc",
  "updated-asc",
  "repo-asc",
  "repo-desc",
  "title-asc",
  "title-desc",
  "health",
  "health-asc",
  "prs-desc",
  "prs-asc",
  "blocked-desc",
  "blocked-asc",
  "wip-desc",
  "wip-asc",
  "oldest-desc",
  "oldest-asc",
]);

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

export function parseQuery(params: URLSearchParams, fallbackTheme: ThemeMode = "auto"): Query {
  const route = resolveHubRoute(params.get("view"), params.get("tab"));
  const pageRaw = Number(params.get("page"));
  const rawSort = (params.get("sort") ?? "").trim().toLowerCase();
  const rawSize = params.get("size");
  const mappedSize = rawSize ? (ownValue(LEGACY_PAGE_SIZE_MAP, rawSize) ?? rawSize) : null;
  const prefs = resolveMappedPref(params);

  return Object.freeze({
    hub: route.hub,
    tab: route.tab,
    view: route.hub,
    repo: (params.get("repo") ?? "").trim(),
    q: (params.get("q") ?? "").trim().slice(0, 240),
    filter: params.get("filter") ?? "",
    group: params.get("group") ?? "",
    sort: VALID_SORT_KEYS.has(rawSort) ? rawSort : "",
    layout: pick(params.get("layout"), LAYOUTS, DEFAULTS.layout),
    open: params.get("open") ?? "",
    page: Number.isSafeInteger(pageRaw) && pageRaw > 0 ? String(pageRaw) : "1",
    size: pick(mappedSize, PAGE_SIZES, DEFAULTS.size),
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

export function rawUrl(q: Query, patch: Partial<Query> = {}): string {
  const merged: Query = { ...q, ...patch };
  const qs = new URLSearchParams(serializeEntries(merged)).toString();
  return qs ? `/?${qs}` : "/";
}

export function url(q: Query, patch: Partial<Query> = {}): string {
  return esc(rawUrl(q, patch));
}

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

export function target(q: Query, hub: HubId, patch: Partial<Query> = {}): string {
  return esc(rawTarget(q, hub, patch));
}

export function hidden(q: Query, exclude: readonly (keyof Query)[]): string {
  const skip = new Set<string>(exclude);
  return serializeEntries(q)
    .filter(([k]) => !skip.has(k))
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("");
}
