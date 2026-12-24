import type {
  CollectorErrorEntry,
  MonitoredRepoConfig,
  RepoCapabilities,
  RepoConventionSummary,
  RepoLiveMetadata,
} from "../../shared/types.ts";
import {
  clampDiscoveryConcurrency,
  type DiscoverySource,
  discoverAccountRepositories,
  discoverOrgTargets,
  loadTargetConventions,
  resolveMaxPages,
  sourceLabel,
} from "./account-discovery.ts";
import { runWithConcurrency } from "./concurrency.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import type { OwnerRegistryProviderMap } from "./org-registry-provider.ts";
import type { RepoCapabilityProvider } from "./repo-capability-provider.ts";
import type { RepoConfigProvider } from "./repo-config-provider.ts";
import {
  attachLiveMetadataToConvention,
  type RepoMetadataProvider,
} from "./repo-metadata-provider.ts";
import { addRepoTarget, repoTargetKey } from "./repo-targets.ts";
import { scrubToken } from "./token-provider.ts";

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

export async function discoverOrgRepositories(
  options: DiscoverOrgRepositoriesOptions,
): Promise<OrgDiscoveryResult> {
  const org = options.org.trim();
  if (!org || /[\s/]/u.test(org)) {
    throw new RangeError(`--org must be a valid organization name (got "${options.org}")`);
  }
  const { scanned, targets } = await discoverOrgTargets(
    options.client,
    org,
    resolveMaxPages(options.maxPages),
    undefined,
  );
  const loaded = await loadTargetConventions(targets, options);
  return Object.freeze({
    org,
    scannedRepoCount: scanned,
    activeRepoCount: targets.length,
    ...loaded,
  });
}

function mergeRepoTargets(
  discovered: readonly MonitoredRepoConfig[],
  explicit: readonly MonitoredRepoConfig[],
): readonly MonitoredRepoConfig[] {
  const byKey = new Map<string, MonitoredRepoConfig>();
  for (const repo of discovered) {
    if (!repo.archived) byKey.set(repoTargetKey(repo), repo);
  }
  for (const repo of explicit) {
    if (repo.archived) byKey.delete(repoTargetKey(repo));
    else addRepoTarget(byKey, repo, true);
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
        repository: effectiveSources.map(sourceLabel).join(", "),
        message: scrubToken(msg, input.token),
      }),
    );
  }
}

async function loadExplicitRepoConfigs(
  input: RefreshTargetsInput,
  targets: readonly MonitoredRepoConfig[],
  isPeriodicCadence: boolean,
): Promise<void> {
  if (!input.shouldLoadExplicitConfig) return;
  const explicitKeys = new Set(input.explicitRepos.map(repoTargetKey));
  for (const target of targets) {
    if (!explicitKeys.has(repoTargetKey(target))) continue;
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
  await input.registryMap
    ?.loadForTargets(targets, isPeriodic ? "all" : "due")
    .catch(() => undefined);
  await loadExplicitRepoConfigs(input, targets, isPeriodic);
  if ((input.metadataProvider || input.capabilityProvider) && targets.length > 0) {
    const conc = clampDiscoveryConcurrency(input.discoveryConcurrency);
    await runWithConcurrency(targets, conc, (target) =>
      refreshTargetMetadataAndCapabilities(input, target, isPeriodic),
    );
  }
  return targets;
}
