import { readTrimmedStr } from "../../shared/telemetry-usage.ts";
import type {
  CollectorErrorEntry,
  CollectorMetadata,
  MonitoredRepoConfig,
  RepoConventionSummary,
  RepoOwnerType,
  RepoVisibility,
} from "../../shared/types.ts";
import { runWithConcurrency } from "./concurrency.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimOrgRepos } from "./github-payload-slim.ts";
import type { RepoConfigProvider } from "./repo-config-provider.ts";

const DEFAULT_CONCURRENCY = 6;
const MAX_CONCURRENCY = 16;
const DEFAULT_MAX_PAGES = 10;
const PER_PAGE = 100;

const ENTERPRISE_ORGS_QUERY = `
query EnterpriseOrganizations($slug: String!, $endCursor: String) {
  enterprise(slug: $slug) {
    organizations(first: 100, after: $endCursor) {
      pageInfo { hasNextPage endCursor }
      nodes { login }
    }
  }
}`;

export type DiscoverySource =
  | { readonly kind: "org"; readonly login: string }
  | { readonly kind: "user"; readonly login: string }
  | { readonly kind: "enterprise"; readonly slug: string }
  | { readonly kind: "explicit"; readonly repos: readonly MonitoredRepoConfig[] };

export interface DiscoverAccountRepositoriesOptions {
  readonly client: GitHubEtagClient;
  readonly sources: readonly DiscoverySource[];
  readonly configProvider: RepoConfigProvider;
  readonly concurrency?: number | undefined;
  readonly maxPages?: number | undefined;
  readonly includeWithoutConfig?: boolean | undefined;
  readonly host?: string | undefined;
}

export interface AccountDiscoveryResult {
  readonly scannedRepoCount: number;
  readonly activeRepoCount: number;
  readonly repositories: readonly MonitoredRepoConfig[];
  readonly conventions: readonly RepoConventionSummary[];
  readonly skippedWithoutConfig: number;
  readonly errors: readonly CollectorErrorEntry[];
}

interface RawRepoItem {
  readonly name?: unknown;
  readonly owner?: { readonly login?: unknown; readonly type?: unknown } | null;
  readonly archived?: unknown;
  readonly disabled?: unknown;
  readonly private?: unknown;
  readonly visibility?: unknown;
  readonly default_branch?: unknown;
}

interface EnterpriseOrgsResponse {
  readonly enterprise?: {
    readonly organizations?: {
      readonly pageInfo?: { readonly hasNextPage?: unknown; readonly endCursor?: unknown } | null;
      readonly nodes?: readonly ({ readonly login?: unknown } | null)[] | null;
    } | null;
  } | null;
}

function assertValidAccountIdentifier(value: string, label: string): string {
  const clean = value.trim();
  if (!clean || /[\s/]/u.test(clean)) {
    throw new RangeError(`${label} must be a valid GitHub identifier (got "${value}")`);
  }
  return clean;
}

function normalizeVisibility(rawVis: unknown, rawPrivate: unknown): RepoVisibility | undefined {
  if (typeof rawVis === "string") {
    const v = rawVis.trim().toLowerCase();
    if (v === "public" || v === "private" || v === "internal") return v;
  }
  if (typeof rawPrivate === "boolean") {
    return rawPrivate ? "private" : "public";
  }
  return undefined;
}

function normalizeOwnerType(rawType: unknown, fallback: RepoOwnerType): RepoOwnerType {
  if (rawType === "Organization" || rawType === "User") return rawType;
  return fallback;
}

async function fetchPaginatedRepos(
  client: GitHubEtagClient,
  baseRoute: string,
  maxPages: number,
): Promise<RawRepoItem[]> {
  const out: RawRepoItem[] = [];
  const sep = baseRoute.includes("?") ? "&" : "?";
  for (let page = 1; page <= maxPages; page += 1) {
    const res = await client.getJson<RawRepoItem[]>(
      `${baseRoute}${sep}per_page=${PER_PAGE}&page=${page}`,
      { project: slimOrgRepos },
    );
    const items = Array.isArray(res.data) ? res.data : [];
    out.push(...items);
    if (items.length < PER_PAGE) break;
  }
  return out;
}

async function resolveAuthenticatedViewerLogin(client: GitHubEtagClient): Promise<string | null> {
  if (!client.hasToken) return null;
  try {
    const res = await client.getJson<{ readonly login?: unknown }>("/user");
    return readTrimmedStr(res.data?.login) ?? null;
  } catch {
    return null;
  }
}

function collectOrgLoginsFromNodes(
  nodes: readonly ({ readonly login?: unknown } | null)[] | null | undefined,
  seen: Set<string>,
  out: string[],
): void {
  for (const node of nodes ?? []) {
    const login = typeof node?.login === "string" ? node.login.trim() : "";
    if (!login || seen.has(login.toLowerCase())) continue;
    seen.add(login.toLowerCase());
    out.push(login);
  }
}

async function listEnterpriseOrgLogins(
  client: GitHubEtagClient,
  slug: string,
  maxPages: number,
): Promise<string[]> {
  const logins: string[] = [];
  const seen = new Set<string>();
  let endCursor: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const data: EnterpriseOrgsResponse = await client.postGraphql<EnterpriseOrgsResponse>(
      ENTERPRISE_ORGS_QUERY,
      { slug, endCursor },
    );
    const orgs = data?.enterprise?.organizations;
    collectOrgLoginsFromNodes(orgs?.nodes, seen, logins);
    const pageInfo = orgs?.pageInfo;
    const nextCursor = typeof pageInfo?.endCursor === "string" ? pageInfo.endCursor : null;
    if (!pageInfo?.hasNextPage || !nextCursor) break;
    endCursor = nextCursor;
  }
  return logins;
}

function mapSingleRawRepoItem(
  item: RawRepoItem,
  fallbackOwner: string,
  fallbackOwnerType: RepoOwnerType,
  host: string | undefined,
): MonitoredRepoConfig | null {
  if (item?.archived || item?.disabled) return null;
  const repoName = readTrimmedStr(item?.name);
  if (!repoName) return null;
  const ownerLogin = readTrimmedStr(item?.owner?.login) ?? fallbackOwner;
  const defaultBranch = readTrimmedStr(item?.default_branch);
  const visibility = normalizeVisibility(item?.visibility, item?.private);
  const ownerType = normalizeOwnerType(item?.owner?.type, fallbackOwnerType);
  return Object.freeze({
    owner: ownerLogin,
    repo: repoName,
    ...(defaultBranch ? { defaultBranch } : {}),
    ...(visibility ? { visibility } : {}),
    ownerType,
    ...(host ? { host } : {}),
  });
}

export async function discoverOrgTargets(
  client: GitHubEtagClient,
  login: string,
  maxPages: number,
  host: string | undefined,
): Promise<{ readonly scanned: number; readonly targets: MonitoredRepoConfig[] }> {
  const org = assertValidAccountIdentifier(login, "--org");
  const raw = await fetchPaginatedRepos(
    client,
    `/orgs/${encodeURIComponent(org)}/repos?type=all&sort=pushed`,
    maxPages,
  );
  return {
    scanned: raw.length,
    targets: raw
      .map((item) => mapSingleRawRepoItem(item, org, "Organization", host))
      .filter((t): t is MonitoredRepoConfig => t !== null),
  };
}

async function discoverUserTargets(
  client: GitHubEtagClient,
  login: string,
  maxPages: number,
  host: string | undefined,
  viewerLogin: string | null,
): Promise<{ readonly scanned: number; readonly targets: MonitoredRepoConfig[] }> {
  const user = assertValidAccountIdentifier(login, "--user");
  const isSelf = viewerLogin !== null && viewerLogin.toLowerCase() === user.toLowerCase();
  const route = isSelf
    ? "/user/repos?affiliation=owner&sort=pushed"
    : `/users/${encodeURIComponent(user)}/repos?type=all&sort=pushed`;
  const raw = await fetchPaginatedRepos(client, route, maxPages);
  const owned = raw.filter(
    (item) => (readTrimmedStr(item?.owner?.login) ?? user).toLowerCase() === user.toLowerCase(),
  );
  return {
    scanned: owned.length,
    targets: owned
      .map((item) => mapSingleRawRepoItem(item, user, "User", host))
      .filter((t): t is MonitoredRepoConfig => t !== null),
  };
}

async function discoverSourceTargets(
  source: DiscoverySource,
  ctx: {
    readonly client: GitHubEtagClient;
    readonly maxPages: number;
    readonly host: string | undefined;
    readonly getViewerLogin: () => Promise<string | null>;
  },
): Promise<{ readonly scanned: number; readonly targets: MonitoredRepoConfig[] }> {
  if (source.kind === "org") {
    return discoverOrgTargets(ctx.client, source.login, ctx.maxPages, ctx.host);
  }
  if (source.kind === "user") {
    const viewer = await ctx.getViewerLogin();
    return discoverUserTargets(ctx.client, source.login, ctx.maxPages, ctx.host, viewer);
  }
  if (source.kind === "explicit") {
    const targets = source.repos.map((repo) =>
      Object.freeze({
        ...repo,
        ...(ctx.host && !repo.host ? { host: ctx.host } : {}),
      }),
    );
    return { scanned: targets.length, targets };
  }
  const slug = assertValidAccountIdentifier(source.slug, "--enterprise");
  const orgLogins = await listEnterpriseOrgLogins(ctx.client, slug, ctx.maxPages);
  let scanned = 0;
  const targets: MonitoredRepoConfig[] = [];
  for (const orgLogin of orgLogins) {
    const res = await discoverOrgTargets(ctx.client, orgLogin, ctx.maxPages, ctx.host);
    scanned += res.scanned;
    targets.push(...res.targets);
  }
  return { scanned, targets };
}

export function sourceLabel(source: DiscoverySource): string {
  if (source.kind === "org") return `org:${source.login}`;
  if (source.kind === "user") return `user:${source.login}`;
  if (source.kind === "enterprise") return `enterprise:${source.slug}`;
  return "explicit";
}

export function resolveDiscoveryMode(
  sources: readonly DiscoverySource[],
): CollectorMetadata["discoveryMode"] {
  const dynamicSources = sources.filter((s) => s.kind !== "explicit");
  if (dynamicSources.length === 0) return "configured";
  if (dynamicSources.length === 1) {
    const only = dynamicSources[0];
    if (only?.kind === "org") return "org";
    if (only?.kind === "user") return "user";
    if (only?.kind === "enterprise") return "enterprise";
  }
  return "multi";
}

async function collectTargetsFromSources(
  options: DiscoverAccountRepositoriesOptions,
  maxPages: number,
  errors: CollectorErrorEntry[],
): Promise<{ readonly scannedRepoCount: number; readonly activeTargets: MonitoredRepoConfig[] }> {
  let viewerCache: Promise<string | null> | null = null;
  const getViewerLogin = () => {
    viewerCache ??= resolveAuthenticatedViewerLogin(options.client);
    return viewerCache;
  };
  let scannedRepoCount = 0;
  const byKey = new Map<string, MonitoredRepoConfig>();
  for (const source of options.sources) {
    try {
      const res = await discoverSourceTargets(source, {
        client: options.client,
        maxPages,
        host: options.host,
        getViewerLogin,
      });
      scannedRepoCount += res.scanned;
      for (const target of res.targets) {
        const key = `${target.owner}/${target.repo}`;
        const prev = byKey.get(key);
        byKey.set(key, prev ? Object.freeze({ ...prev, ...target }) : target);
      }
    } catch (error) {
      errors.push(
        Object.freeze({
          repository: sourceLabel(source),
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }
  return { scannedRepoCount, activeTargets: [...byKey.values()] };
}

export function clampDiscoveryConcurrency(concurrency: number | undefined): number {
  return Math.max(1, Math.min(MAX_CONCURRENCY, concurrency ?? DEFAULT_CONCURRENCY));
}

export function resolveMaxPages(maxPages: number | undefined): number {
  return Math.max(1, maxPages ?? DEFAULT_MAX_PAGES);
}

export async function loadTargetConventions(
  targets: readonly MonitoredRepoConfig[],
  options: Pick<
    DiscoverAccountRepositoriesOptions,
    "configProvider" | "concurrency" | "includeWithoutConfig"
  >,
  sourceErrors: readonly CollectorErrorEntry[] = [],
) {
  const concurrency = clampDiscoveryConcurrency(options.concurrency);
  const errors = [...sourceErrors];
  const outcomes = await runWithConcurrency(targets, concurrency, async (target) => {
    try {
      return { target, result: await options.configProvider.loadRepoConfig(target), error: null };
    } catch (error) {
      return {
        target,
        result: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
  const repositories: MonitoredRepoConfig[] = [];
  const conventions: RepoConventionSummary[] = [];
  let skippedWithoutConfig = 0;
  for (const outcome of outcomes) {
    if (outcome.error !== null) {
      errors.push(
        Object.freeze({
          repository: `${outcome.target.owner}/${outcome.target.repo}`,
          message: outcome.error,
        }),
      );
      continue;
    }
    const summary = outcome.result?.summary;
    if (!summary) continue;
    if (!summary.hasAutomationConfig) {
      skippedWithoutConfig += 1;
      if (!options.includeWithoutConfig) continue;
    }
    repositories.push(Object.freeze({ ...outcome.target }));
    conventions.push(summary);
  }
  repositories.sort((a, b) => `${a.owner}/${a.repo}`.localeCompare(`${b.owner}/${b.repo}`));
  conventions.sort((a, b) => a.repository.localeCompare(b.repository));
  return {
    repositories: Object.freeze(repositories),
    conventions: Object.freeze(conventions),
    skippedWithoutConfig,
    errors: Object.freeze(errors),
  };
}

export async function discoverAccountRepositories(
  options: DiscoverAccountRepositoriesOptions,
): Promise<AccountDiscoveryResult> {
  const sourceErrors: CollectorErrorEntry[] = [];
  const { scannedRepoCount, activeTargets } = await collectTargetsFromSources(
    options,
    resolveMaxPages(options.maxPages),
    sourceErrors,
  );
  const loaded = await loadTargetConventions(activeTargets, options, sourceErrors);
  return Object.freeze({ scannedRepoCount, activeRepoCount: activeTargets.length, ...loaded });
}
