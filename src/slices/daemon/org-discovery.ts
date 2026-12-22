/**
 * Dynamic GitHub organization repository discovery with ETag caching,
 * bounded concurrency, and decoupled `automation.json` convention inspection.
 */

import type {
  CollectorErrorEntry,
  MonitoredRepoConfig,
  RepoCapabilities,
  RepoConventionSummary,
  RepoLiveMetadata,
  RepoOwnerType,
  RepoVisibility,
} from "../../shared/types.ts";
import { type DiscoverySource, discoverAccountRepositories } from "./account-discovery.ts";
import { runWithConcurrency } from "./concurrency.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimOrgRepos } from "./github-payload-slim.ts";
import type { OrgRegistryProvider, OwnerRegistryProviderMap } from "./org-registry-provider.ts";
import type { RepoCapabilityProvider } from "./repo-capability-provider.ts";
import type { RepoConfigProvider } from "./repo-config-provider.ts";
import {
  attachLiveMetadataToConvention,
  type RepoMetadataProvider,
} from "./repo-metadata-provider.ts";
import { scrubToken } from "./token-provider.ts";

const DEFAULT_CONCURRENCY = 6;
const MAX_CONCURRENCY = 16;
const DEFAULT_MAX_PAGES = 10;
const PER_PAGE = 100;

interface RawOrgRepo {
  readonly name?: unknown;
  readonly owner?: { readonly login?: unknown; readonly type?: unknown } | null;
  readonly archived?: unknown;
  readonly disabled?: unknown;
  readonly private?: unknown;
  readonly visibility?: unknown;
  readonly default_branch?: unknown;
}

function readVisibility(item: RawOrgRepo): RepoVisibility | undefined {
  const v = typeof item.visibility === "string" ? item.visibility.trim().toLowerCase() : "";
  if (v === "public" || v === "private" || v === "internal") return v;
  return typeof item.private === "boolean" ? (item.private ? "private" : "public") : undefined;
}
function readOwnerType(item: RawOrgRepo): RepoOwnerType {
  return item.owner?.type === "User" ? "User" : "Organization";
}

export interface DiscoverOrgRepositoriesOptions {
  readonly client: GitHubEtagClient;
  readonly org: string;
  readonly configProvider: RepoConfigProvider;
  readonly concurrency?: number;
  readonly maxPages?: number;
  readonly includeWithoutConfig?: boolean;
}

export interface OrgDiscoveryResult {
  readonly org: string;
  readonly scannedRepoCount: number;
  readonly activeRepoCount: number;
  readonly repositories: readonly MonitoredRepoConfig[];
  readonly conventions: readonly RepoConventionSummary[];
  readonly skippedWithoutConfig: number;
  readonly errors: readonly CollectorErrorEntry[];
}

function toActiveOrgTarget(item: RawOrgRepo, org: string): MonitoredRepoConfig | null {
  if (
    (typeof item?.archived === "boolean" && item.archived) ||
    (typeof item?.disabled === "boolean" && item.disabled)
  ) {
    return null;
  }
  const repoName = typeof item?.name === "string" ? item.name.trim() : "";
  if (!repoName) return null;
  const ownerLogin =
    typeof item?.owner?.login === "string" && item.owner.login.trim() !== ""
      ? item.owner.login.trim()
      : org;
  const defaultBranch =
    typeof item?.default_branch === "string" && item.default_branch.trim() !== ""
      ? item.default_branch.trim()
      : undefined;
  const visibility = readVisibility(item);
  return Object.freeze({
    owner: ownerLogin,
    repo: repoName,
    ...(defaultBranch ? { defaultBranch } : {}),
    ...(visibility ? { visibility } : {}),
    ownerType: readOwnerType(item),
  });
}

async function fetchOrgRepoPages(
  client: GitHubEtagClient,
  org: string,
  maxPages: number,
): Promise<RawOrgRepo[]> {
  const rawRepos: RawOrgRepo[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const res = await client.getJson<RawOrgRepo[]>(
      `/orgs/${encodeURIComponent(org)}/repos?type=all&sort=pushed&per_page=${PER_PAGE}&page=${page}`,
      { project: slimOrgRepos },
    );
    const pageItems = Array.isArray(res.data) ? res.data : [];
    rawRepos.push(...pageItems);
    if (pageItems.length < PER_PAGE) break;
  }
  return rawRepos;
}

/**
 * Discover active, non-archived repositories in `org` that declare `automation.json`.
 * Uses conditional ETag requests via `client` and bounded worker concurrency.
 */
export async function discoverOrgRepositories(
  options: DiscoverOrgRepositoriesOptions,
): Promise<OrgDiscoveryResult> {
  const org = options.org.trim();
  if (!org || /[\s/]/u.test(org)) {
    throw new RangeError(`--org must be a valid organization name (got "${options.org}")`);
  }
  const concurrency = Math.max(
    1,
    Math.min(MAX_CONCURRENCY, options.concurrency ?? DEFAULT_CONCURRENCY),
  );
  const rawRepos = await fetchOrgRepoPages(
    options.client,
    org,
    Math.max(1, options.maxPages ?? DEFAULT_MAX_PAGES),
  );
  const activeTargets = rawRepos
    .map((item) => toActiveOrgTarget(item, org))
    .filter((t): t is MonitoredRepoConfig => t !== null);

  const outcomes = await runWithConcurrency(activeTargets, concurrency, async (target) => {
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
  const errors: CollectorErrorEntry[] = [];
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
  return Object.freeze({
    org,
    scannedRepoCount: rawRepos.length,
    activeRepoCount: activeTargets.length,
    repositories: Object.freeze(repositories),
    conventions: Object.freeze(conventions),
    skippedWithoutConfig,
    errors: Object.freeze(errors),
  });
}

/** Merge discovered and explicitly configured repositories, deduplicating by `owner/repo`. */
function mergeRepoTargets(
  discovered: readonly MonitoredRepoConfig[],
  explicit: readonly MonitoredRepoConfig[],
): readonly MonitoredRepoConfig[] {
  const byKey = new Map<string, MonitoredRepoConfig>();
  for (const repo of discovered) byKey.set(`${repo.owner}/${repo.repo}`, repo);
  for (const repo of explicit) {
    const key = `${repo.owner}/${repo.repo}`;
    const existing = byKey.get(key);
    byKey.set(key, existing ? Object.freeze({ ...existing, ...repo }) : repo);
  }
  return Object.freeze(
    [...byKey.values()].sort((a, b) =>
      `${a.owner}/${a.repo}`.localeCompare(`${b.owner}/${b.repo}`),
    ),
  );
}

function isSourceDiscoveryError(repository: string): boolean {
  return /^(?:org|user|enterprise):/u.test(repository);
}

/**
 * Retain previously discovered repositories whose source or config lookup transiently errored,
 * while pruning repositories confirmed absent, archived, or ineligible.
 */
export function mergeRediscoveredRepos(
  previous: readonly MonitoredRepoConfig[],
  discovered: readonly MonitoredRepoConfig[],
  errors: readonly CollectorErrorEntry[],
): readonly MonitoredRepoConfig[] {
  if (previous.length === 0 || errors.length === 0) return discovered;
  const erroredRepos = new Set<string>();
  const erroredOwners = new Set<string>();
  let preserveAll = false;
  for (const err of errors) {
    if (err.repository.startsWith("enterprise:")) preserveAll = true;
    else if (/^(?:org|user):/u.test(err.repository)) {
      erroredOwners.add(err.repository.slice(err.repository.indexOf(":") + 1).toLowerCase());
    } else erroredRepos.add(err.repository);
  }
  const preserved = previous.filter(
    (repo) =>
      preserveAll ||
      erroredRepos.has(`${repo.owner}/${repo.repo}`) ||
      erroredOwners.has(repo.owner.toLowerCase()),
  );
  return preserved.length === 0 ? discovered : mergeRepoTargets(preserved, discovered);
}

export interface RefreshTargetsState {
  discoveredRepos: readonly MonitoredRepoConfig[];
  lastDiscoverySucceeded: boolean;
}

export interface RefreshTargetsInput {
  readonly client: GitHubEtagClient;
  readonly configProvider: RepoConfigProvider;
  readonly registryProvider?: OrgRegistryProvider;
  readonly registryMap?: OwnerRegistryProviderMap;
  readonly metadataProvider?: RepoMetadataProvider;
  readonly metadataByRepo?: Map<string, RepoLiveMetadata>;
  readonly capabilityProvider?: RepoCapabilityProvider;
  readonly capabilitiesByRepo?: Map<string, RepoCapabilities>;
  readonly org?: string;
  readonly sources?: readonly DiscoverySource[];
  readonly host?: string;
  readonly explicitRepos: readonly MonitoredRepoConfig[];
  readonly conventionByRepo: Map<string, RepoConventionSummary>;
  readonly state: RefreshTargetsState;
  readonly cycleCount: number;
  readonly discoveryIntervalCycles: number;
  readonly discoveryConcurrency?: number;
  readonly shouldLoadExplicitConfig: boolean;
  readonly token: string | null;
  readonly cycleErrors: CollectorErrorEntry[];
}

async function refreshTargetMetadataAndCapabilities(
  input: RefreshTargetsInput,
  target: MonitoredRepoConfig,
  isPeriodicCadence: boolean,
): Promise<void> {
  const key = `${target.owner}/${target.repo}`;
  if (input.metadataProvider && input.metadataByRepo) {
    const cachedMeta = isPeriodicCadence ? undefined : input.metadataByRepo.get(key);
    const meta = cachedMeta ?? (await input.metadataProvider.loadRepoMetadata(target));
    if (!cachedMeta) input.metadataByRepo.set(key, meta);
    attachLiveMetadataToConvention(input.conventionByRepo, key, meta);
  }
  if (input.capabilityProvider && input.capabilitiesByRepo) {
    const caps = await input.capabilityProvider.loadCapabilities(target);
    input.capabilitiesByRepo.set(key, caps);
  }
}

async function runDiscoverySources(
  input: RefreshTargetsInput,
  effectiveSources: readonly DiscoverySource[],
): Promise<void> {
  try {
    const discovered =
      effectiveSources.length === 1 && effectiveSources[0]?.kind === "org" && !input.host
        ? await discoverOrgRepositories({
            client: input.client,
            org: effectiveSources[0].login,
            configProvider: input.configProvider,
            ...(input.discoveryConcurrency === undefined
              ? {}
              : { concurrency: input.discoveryConcurrency }),
          })
        : await discoverAccountRepositories({
            client: input.client,
            sources: effectiveSources,
            configProvider: input.configProvider,
            ...(input.host ? { host: input.host } : {}),
            ...(input.discoveryConcurrency === undefined
              ? {}
              : { concurrency: input.discoveryConcurrency }),
          });
    input.state.lastDiscoverySucceeded = !discovered.errors.some((e) =>
      isSourceDiscoveryError(e.repository),
    );
    input.state.discoveredRepos = mergeRediscoveredRepos(
      input.state.discoveredRepos,
      discovered.repositories,
      discovered.errors,
    );
    for (const summary of discovered.conventions) {
      input.conventionByRepo.set(summary.repository, summary);
    }
    for (const err of discovered.errors) {
      input.cycleErrors.push(
        Object.freeze({
          repository: err.repository,
          message: scrubToken(err.message, input.token),
        }),
      );
    }
  } catch (error) {
    input.state.lastDiscoverySucceeded = false;
    const msg = error instanceof Error ? error.message : String(error);
    input.cycleErrors.push(
      Object.freeze({
        repository: input.org ? `org:${input.org}` : "discovery",
        message: scrubToken(msg, input.token),
      }),
    );
  }
}

async function loadExplicitRepoConfigs(
  input: RefreshTargetsInput,
  isPeriodicCadence: boolean,
): Promise<void> {
  if (!input.shouldLoadExplicitConfig) return;
  for (const target of input.explicitRepos) {
    const key = `${target.owner}/${target.repo}`;
    if (!isPeriodicCadence && input.conventionByRepo.has(key)) continue;
    try {
      const cfg = await input.configProvider.loadRepoConfig(target);
      input.conventionByRepo.set(key, cfg.summary);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      input.cycleErrors.push(
        Object.freeze({
          repository: key,
          message: `automation.json convention load failed: ${scrubToken(msg, input.token)}`,
        }),
      );
    }
  }
}

function resolveEffectiveSources(input: RefreshTargetsInput): readonly DiscoverySource[] {
  if (input.sources && input.sources.length > 0) return input.sources;
  return input.org ? [{ kind: "org", login: input.org }] : [];
}

export async function refreshMonitoredTargets(
  input: RefreshTargetsInput,
): Promise<readonly MonitoredRepoConfig[]> {
  const isPeriodic =
    input.cycleCount === 1 || (input.cycleCount - 1) % input.discoveryIntervalCycles === 0;
  const sources = resolveEffectiveSources(input);
  if (sources.length > 0 && (isPeriodic || !input.state.lastDiscoverySucceeded)) {
    await runDiscoverySources(input, sources);
  }
  const targets = mergeRepoTargets(input.state.discoveredRepos, input.explicitRepos);
  if (isPeriodic) {
    const regTask =
      input.registryMap?.loadForTargets(targets) ?? input.registryProvider?.loadRegistry();
    await regTask?.catch(() => undefined);
  }
  await loadExplicitRepoConfigs(input, isPeriodic);
  if ((input.metadataProvider || input.capabilityProvider) && targets.length > 0) {
    const conc = Math.max(
      1,
      Math.min(MAX_CONCURRENCY, input.discoveryConcurrency ?? DEFAULT_CONCURRENCY),
    );
    await runWithConcurrency(targets, conc, (target) =>
      refreshTargetMetadataAndCapabilities(input, target, isPeriodic),
    );
  }
  return targets;
}
