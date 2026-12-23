import { escapeHtml as esc } from "./escape.ts";
import type {
  AccentId,
  DensityMode,
  HubId,
  MonitorQuery,
  SignalMode,
  SubTabDefinition,
  ThemeMode,
} from "./registry-types.ts";
import { ACCENT_IDS } from "./styles/index.ts";

export type Query = MonitorQuery;

interface ResolvedHubRoute {
  readonly hub: HubId;
  readonly tab: string;
}

const LEGACY_VIEW_MAP: Readonly<Record<string, ResolvedHubRoute>> = Object.freeze({
  overview: { hub: "overview", tab: "" },
  pulls: { hub: "pulls", tab: "pulls" },
  prs: { hub: "pulls", tab: "pulls" },
  alerts: { hub: "pulls", tab: "alerts" },
  slow: { hub: "pulls", tab: "slow" },
  checks: { hub: "pulls", tab: "slow" },
  main: { hub: "pulls", tab: "main" },
  repositories: { hub: "repositories", tab: "repositories" },
  repos: { hub: "repositories", tab: "repositories" },
  configuration: { hub: "repositories", tab: "configuration" },
  config: { hub: "repositories", tab: "configuration" },
  delivery: { hub: "delivery", tab: "targets" },
  targets: { hub: "delivery", tab: "targets" },
  activity: { hub: "delivery", tab: "activity" },
  metrics: { hub: "delivery", tab: "metrics" },
  devex: { hub: "delivery", tab: "devex" },
  "outer-loop": { hub: "delivery", tab: "devex" },
  spend: { hub: "spend", tab: "workflows" },
  workflows: { hub: "spend", tab: "workflows" },
  limits: { hub: "spend", tab: "limits" },
  models: { hub: "spend", tab: "models" },
  credentials: { hub: "spend", tab: "credentials" },
  live: { hub: "live", tab: "stream" },
  hil: { hub: "live", tab: "stream" },
  diagnostics: { hub: "diagnostics", tab: "collection" },
  health: { hub: "diagnostics", tab: "collection" },
  collection: { hub: "diagnostics", tab: "collection" },
  traces: { hub: "diagnostics", tab: "traces" },
  worktrees: { hub: "diagnostics", tab: "worktrees" },
  sources: { hub: "diagnostics", tab: "sources" },
});

export const HUB_SUB_TABS: Readonly<Record<HubId, readonly SubTabDefinition[]>> = Object.freeze({
  overview: Object.freeze([]),
  pulls: Object.freeze([
    { id: "pulls", label: "Pull requests", legacyView: "pulls" },
    { id: "alerts", label: "Alerts", legacyView: "alerts" },
    { id: "slow", label: "Slow checks", legacyView: "slow" },
    { id: "main", label: "Main branch", legacyView: "main" },
  ]),
  repositories: Object.freeze([
    { id: "repositories", label: "Repositories", legacyView: "repositories" },
    { id: "configuration", label: "Configuration", legacyView: "configuration" },
  ]),
  delivery: Object.freeze([
    { id: "targets", label: "Exit targets", legacyView: "targets", fleetOnly: true },
    { id: "activity", label: "Stage activity", legacyView: "activity" },
    { id: "metrics", label: "KPI scorecard", legacyView: "metrics" },
    { id: "devex", label: "DevEx & outer loop", legacyView: "devex" },
  ]),
  spend: Object.freeze([
    { id: "workflows", label: "By workflow", legacyView: "workflows", fleetOnly: true },
    { id: "limits", label: "Turn limits", legacyView: "limits" },
    { id: "models", label: "By model", legacyView: "models", fleetOnly: true },
    { id: "credentials", label: "By credential", legacyView: "credentials", fleetOnly: true },
  ]),
  live: Object.freeze([{ id: "stream", label: "Live stream" }]),
  diagnostics: Object.freeze([
    { id: "collection", label: "Collection health", legacyView: "collection", fleetOnly: true },
    { id: "traces", label: "Correlated traces", legacyView: "traces" },
    { id: "worktrees", label: "Local worktrees", legacyView: "worktrees" },
    { id: "sources", label: "Data sources", legacyView: "sources", fleetOnly: true },
  ]),
});

function defaultTabFor(hub: HubId): string {
  return HUB_SUB_TABS[hub][0]?.id ?? "";
}

export const PAGE_SIZES = Object.freeze(["12", "24", "50", "100"] as const);
const THEMES: readonly ThemeMode[] = Object.freeze(["auto", "dark", "light"]);
const SIGNALS: readonly SignalMode[] = Object.freeze(["semantic", "monochrome"]);
const DENSITIES: readonly DensityMode[] = Object.freeze(["compact", "comfortable", "spacious"]);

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
  hub: "overview",
  tab: "",
  view: "overview",
  repo: "",
  q: "",
  filter: "",
  group: "",
  page: "1",
  size: "24",
  open: "",
  theme: "auto",
  accent: "emerald",
  signals: "semantic",
  density: "comfortable",
  flash: "",
});

function ownValue<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

function pick<T extends string>(value: string | null, states: readonly T[], fallback: T): T {
  return value && (states as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function resolveHubRoute(
  viewParam: string | null,
  tabParam?: string | null,
): ResolvedHubRoute {
  const key = (viewParam ?? "overview").trim().toLowerCase();
  const mapped = ownValue(LEGACY_VIEW_MAP, key) ?? { hub: "overview", tab: "" };
  const explicitTab = (tabParam ?? "").trim().toLowerCase();
  if (HUB_SUB_TABS[mapped.hub].some((tab) => tab.id === explicitTab)) {
    return { hub: mapped.hub, tab: explicitTab };
  }
  return { hub: mapped.hub, tab: mapped.tab || defaultTabFor(mapped.hub) };
}

export function parseQuery(params: URLSearchParams, fallbackTheme: ThemeMode = "auto"): Query {
  const route = resolveHubRoute(params.get("view"), params.get("tab"));
  const pageRaw = Number(params.get("page"));
  const rawAccent = params.get("accent");
  const mappedAccent = rawAccent ? (ownValue(LEGACY_ACCENT_MAP, rawAccent) ?? rawAccent) : null;
  const rawDensity = params.get("density") ?? params.get("spacing");
  const mappedDensity = rawDensity
    ? (ownValue(LEGACY_DENSITY_MAP, rawDensity) ?? rawDensity)
    : null;
  const rawSignals = params.get("signals");
  const mappedSignals = rawSignals === "palette" ? "monochrome" : rawSignals;

  return Object.freeze({
    hub: route.hub,
    tab: route.tab,
    view: route.hub,
    repo: (params.get("repo") ?? "").trim(),
    q: (params.get("q") ?? "").trim().slice(0, 240),
    filter: params.get("filter") ?? "",
    group: params.get("group") ?? "",
    open: params.get("open") ?? "",
    page: Number.isSafeInteger(pageRaw) && pageRaw > 0 ? String(pageRaw) : "1",
    size: pick(params.get("size"), PAGE_SIZES, DEFAULTS.size),
    theme: pick(params.get("theme"), THEMES, fallbackTheme),
    accent: pick(mappedAccent, ACCENT_IDS, DEFAULTS.accent),
    signals: pick(mappedSignals, SIGNALS, DEFAULTS.signals),
    density: pick(mappedDensity, DENSITIES, DEFAULTS.density),
    flash: (params.get("flash") ?? "").trim().slice(0, 48),
  });
}

function serializeEntries(q: Query): [string, string][] {
  const out: [string, string][] = [];
  if (q.hub !== DEFAULTS.hub) out.push(["view", q.hub]);
  const defaultTab = defaultTabFor(q.hub);
  if (q.tab && q.tab !== defaultTab) out.push(["tab", q.tab]);
  if (q.repo) out.push(["repo", q.repo]);
  if (q.q) out.push(["q", q.q]);
  if (q.filter) out.push(["filter", q.filter]);
  if (q.group) out.push(["group", q.group]);
  if (q.page !== DEFAULTS.page) out.push(["page", q.page]);
  if (q.size !== DEFAULTS.size) out.push(["size", q.size]);
  if (q.open) out.push(["open", q.open]);
  if (q.theme !== DEFAULTS.theme) out.push(["theme", q.theme]);
  if (q.accent !== DEFAULTS.accent) out.push(["accent", q.accent]);
  if (q.signals !== DEFAULTS.signals) out.push(["signals", q.signals]);
  if (q.density !== DEFAULTS.density) out.push(["density", q.density]);
  return out;
}

function rawUrl(q: Query, patch: Partial<Query> = {}): string {
  const merged: Query = { ...q, ...patch };
  const qs = new URLSearchParams(serializeEntries(merged)).toString();
  return qs ? `/?${qs}` : "/";
}

export function url(q: Query, patch: Partial<Query> = {}): string {
  return esc(rawUrl(q, patch));
}

export function rawTarget(q: Query, hub: HubId, patch: Partial<Query> = {}): string {
  const tab = patch.tab ?? defaultTabFor(hub);
  return rawUrl(q, {
    hub,
    view: hub,
    tab,
    filter: "",
    group: "",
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
    .filter(([k]) => !skip.has(k === "view" ? "hub" : k) && !skip.has(k))
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("");
}
