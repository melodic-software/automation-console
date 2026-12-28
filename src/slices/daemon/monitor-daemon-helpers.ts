import type { EventEmitter } from "node:events";
import { type FSWatcher, watch } from "node:fs";

import { compactObject } from "../../shared/guards.ts";
import type {
  CollectionStatus,
  CollectorErrorEntry,
  CollectorMetadata,
  MonitoredRepoConfig,
  RateLimitBudgetState,
  RepoCapabilities,
  RepoConventionSummary,
  RepoLiveMetadata,
  RepoSnapshotInput,
} from "../../shared/types.ts";
import type { DiscoverySource } from "./account-discovery.ts";
import { resolveSiblingStatePath } from "./artifact-disk-cache.ts";
import { formatCycleLog } from "./collection-control.ts";
import {
  createDaemonObservabilityCollector,
  type DaemonObservabilityCollector,
} from "./daemon-observability.ts";
import { createGitHubEtagClient, type GitHubEtagClient } from "./github-etag-client.ts";
import {
  createCredentialRouter,
  createGitHubInstanceTransport,
  type GitHubInstanceTransport,
  resolveGitHubHostConfig,
} from "./github-transport.ts";
import { readJsonlRecords } from "./jsonl-io.ts";
import type { MonitorDaemonOptions } from "./monitor-config.ts";
import {
  createOwnerRegistryProviderMap,
  type OwnerRegistryProviderMap,
} from "./org-registry-provider.ts";
import {
  createRepoCapabilityProvider,
  type RepoCapabilityProvider,
} from "./repo-capability-provider.ts";
import { createGitHubRepoConfigProvider, type RepoConfigProvider } from "./repo-config-provider.ts";
import { createRepoMetadataProvider, type RepoMetadataProvider } from "./repo-metadata-provider.ts";
import { createTelemetryCollector, type TelemetryCollector } from "./telemetry-collector.ts";
import { filterRecordsSince } from "./telemetry-since.ts";
import {
  acceptsGitHubComToken,
  type ResolvedGitHubToken,
  resolveGitHubToken,
} from "./token-provider.ts";

export interface InitializedDaemonDeps {
  readonly resolved: { readonly token: string | null; readonly source: string };
  readonly transport: GitHubInstanceTransport;
  readonly client: GitHubEtagClient;
  readonly configProvider: RepoConfigProvider;
  readonly enableLiveTelemetry: boolean;
  readonly registryMap?: OwnerRegistryProviderMap;
  readonly metadataProvider?: RepoMetadataProvider;
  readonly capabilityProvider?: RepoCapabilityProvider;
  readonly telemetryCollector: TelemetryCollector;
  readonly obsCollector: DaemonObservabilityCollector;
}

export function resolveDaemonDiscoverySources(
  options: MonitorDaemonOptions,
): readonly DiscoverySource[] {
  if (options.discoverySources && options.discoverySources.length > 0) {
    return options.discoverySources;
  }
  const out: DiscoverySource[] = [];
  const seen = new Set<string>();
  const pushUnique = (source: DiscoverySource, key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    out.push(source);
  };
  for (const org of [options.org, ...(options.orgs ?? [])]) {
    const clean = org?.trim();
    if (clean) pushUnique({ kind: "org", login: clean }, `org:${clean.toLowerCase()}`);
  }
  for (const user of [options.user, ...(options.users ?? [])]) {
    const clean = user?.trim();
    if (clean) pushUnique({ kind: "user", login: clean }, `user:${clean.toLowerCase()}`);
  }
  for (const ent of [options.enterprise, ...(options.enterprises ?? [])]) {
    const clean = ent?.trim();
    if (clean) pushUnique({ kind: "enterprise", slug: clean }, `ent:${clean.toLowerCase()}`);
  }
  return Object.freeze(out);
}

export function buildCollectorMetadata(params: {
  readonly discoveryMode: CollectorMetadata["discoveryMode"];
  readonly primaryOrg?: string | undefined;
  readonly webBaseUrl: string;
  readonly eventSource: NonNullable<CollectorMetadata["eventSource"]>;
  readonly collection: CollectionStatus;
  readonly tokenSource: string;
  readonly cycleCount: number;
  readonly errors: readonly CollectorErrorEntry[];
  readonly timing: Partial<CollectorMetadata>;
}): CollectorMetadata {
  const lastCycleAt = params.timing.lastCycleAt ?? params.timing.completedAt;
  return Object.freeze({
    discoveryMode: params.discoveryMode,
    ...(params.primaryOrg ? { org: params.primaryOrg } : {}),
    ...(params.webBaseUrl === "https://github.com" ? {} : { webBaseUrl: params.webBaseUrl }),
    pollIntervalMs: params.collection.pollIntervalMs,
    collection: params.collection,
    eventSource: params.eventSource,
    tokenSource: params.tokenSource,
    cycleCount: params.cycleCount,
    errors: params.errors,
    ...params.timing,
    ...(lastCycleAt ? { lastCycleAt } : {}),
  });
}

function createDaemonTransportAndClient(params: {
  readonly options: MonitorDaemonOptions;
  readonly resolved: { readonly token: string | null; readonly source: string };
  readonly nowMs: () => number;
  readonly budgetReserve: number;
  readonly onWarning: (repository: string, message: string) => void;
}) {
  const { options, resolved, nowMs, budgetReserve, onWarning } = params;
  const credentials =
    options.credentialRouter ?? createCredentialRouter({ defaultToken: resolved });
  const transport = createGitHubInstanceTransport({
    host: options.githubHost,
    apiBaseUrl: options.apiBaseUrl,
    webBaseUrl: options.webBaseUrl,
    apiVersion: options.apiVersion,
    credentials,
    fetchImpl: options.fetchImpl,
  });
  const client = createGitHubEtagClient({
    host: transport.config.host,
    apiBaseUrl: transport.config.apiBaseUrl,
    apiVersion: transport.config.apiVersion,
    token: resolved.token,
    ...compactObject({
      credentialRouter: options.credentialRouter,
      fetchImpl: options.fetchImpl,
    }),
    nowMs,
    budgetReserve,
    etagCacheFilePath: resolveSiblingStatePath(
      options.cacheFilePath,
      options.etagCacheFilePath,
      "etag-cache.json",
    ),
    onWarning,
  });
  return { transport, client };
}

function resolveDaemonToken(options: MonitorDaemonOptions): ResolvedGitHubToken {
  if (options.token !== undefined) {
    const clean = options.token?.trim() ?? "";
    return clean
      ? { token: clean, source: "explicit" }
      : { token: null, source: "unauthenticated" };
  }
  const { host } = resolveGitHubHostConfig({ host: options.githubHost });
  const routerSuppliesTokenPerRequest =
    options.credentialRouter !== undefined && !acceptsGitHubComToken(host);
  if (routerSuppliesTokenPerRequest) {
    return { token: null, source: "credential-router" };
  }
  return resolveGitHubToken({ host, ...compactObject({ tokenCmd: options.tokenCmd }) });
}

export function initializeDaemonDeps(params: {
  readonly options: MonitorDaemonOptions;
  readonly nowMs: () => number;
  readonly budgetReserve: number;
  readonly onWarning: (repository: string, message: string) => void;
  readonly onLimit: (repository: string, message: string) => void;
}): InitializedDaemonDeps {
  const { options, nowMs, budgetReserve, onWarning, onLimit } = params;
  const resolved = resolveDaemonToken(options);
  const { transport, client } = createDaemonTransportAndClient({
    options,
    resolved,
    nowMs,
    budgetReserve,
    onWarning,
  });
  const configProvider = options.configProvider ?? createGitHubRepoConfigProvider(client);
  const enableLiveTelemetry =
    (options.enableLiveTelemetry ?? true) && options.fetchRepo === undefined;
  const registryMap = enableLiveTelemetry
    ? createOwnerRegistryProviderMap({
        client,
        defaultOrg: options.org ?? options.orgs?.[0],
        registryRepo: options.registryRepo,
        registryReposByOwner: options.registryReposByOwner,
        nowIso: () => new Date(nowMs()).toISOString(),
        onWarning,
      })
    : undefined;
  const metadataProvider = enableLiveTelemetry ? createRepoMetadataProvider(client) : undefined;
  const capabilityProvider = enableLiveTelemetry
    ? createRepoCapabilityProvider({ client, nowMs })
    : undefined;
  const telemetryCollector = createTelemetryCollector({
    client,
    nowMs,
    ...compactObject({
      since: options.since || undefined,
      collectRunnerBilling: options.collectRunnerBilling,
      cacheFilePath: options.cacheFilePath,
      problemLedgerPath: options.problemLedgerPath,
      localProblemsPath: options.localProblemsPath,
      maxColdArtifactsPerRepo: options.maxColdArtifactsPerRepo,
      maxArtifactPages: options.maxArtifactPages,
    }),
    onLimit,
    onWarning,
  });
  const obsCollector = createDaemonObservabilityCollector({
    options,
    client,
    primaryOrg: options.org ?? options.orgs?.[0],
    nowMs,
    onWarning,
  });
  return {
    resolved,
    transport,
    client,
    configProvider,
    enableLiveTelemetry,
    ...compactObject({ registryMap, metadataProvider, capabilityProvider }),
    telemetryCollector,
    obsCollector,
  };
}

const MISSING_FILE_CODES: ReadonlySet<unknown> = new Set(["ENOENT", "ENOTDIR"]);

function isMissingFileError(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && "code" in cause && MISSING_FILE_CODES.has(cause.code);
}

async function readTelemetryFileIfPresent(
  telemetryFile: string,
  cycleErrors: CollectorErrorEntry[],
): Promise<readonly Record<string, unknown>[]> {
  try {
    return await readJsonlRecords(telemetryFile);
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
    cycleErrors.push({
      repository: "*",
      message: `telemetry file ${telemetryFile} does not exist, so its records are missing here. A running dashboard reads it in the first cycle after it appears. Fix: start the run that writes the file, or restart with --telemetry and the right path; a relative path starts at the current folder. Not a fix: an empty file at that path`,
    });
    return [];
  }
}

export function watchTelemetryFile(telemetryFile: string, onChange: () => void): FSWatcher | null {
  try {
    return watch(telemetryFile, onChange);
  } catch {
    return null;
  }
}

export async function collectDaemonTelemetryRecords(params: {
  readonly telemetryFile?: string;
  readonly sinceCutoffMs: number | null;
  readonly enableLiveTelemetry: boolean;
  readonly telemetryCollector: TelemetryCollector;
  readonly targets: readonly MonitoredRepoConfig[];
  readonly snapshots: readonly RepoSnapshotInput[];
  readonly conventionByRepo: ReadonlyMap<string, RepoConventionSummary>;
  readonly registryMap?: OwnerRegistryProviderMap;
  readonly metadataByRepo: ReadonlyMap<string, RepoLiveMetadata>;
  readonly capabilitiesByRepo?: ReadonlyMap<string, RepoCapabilities>;
  readonly observedAt: string;
  readonly cycleErrors: CollectorErrorEntry[];
  readonly skipGitHubFetch?: boolean;
}): Promise<readonly Record<string, unknown>[]> {
  const fileTelemetryRecords = params.telemetryFile
    ? await readTelemetryFileIfPresent(params.telemetryFile, params.cycleErrors)
    : [];
  if (!params.enableLiveTelemetry) {
    return filterRecordsSince(fileTelemetryRecords, params.sinceCutoffMs);
  }
  return params.telemetryCollector.collectCycle({
    targets: params.targets,
    snapshots: params.snapshots,
    conventions: params.conventionByRepo,
    ...(params.registryMap ? { registryMap: params.registryMap } : {}),
    repoMetadata: params.metadataByRepo,
    ...(params.capabilitiesByRepo ? { capabilitiesByRepo: params.capabilitiesByRepo } : {}),
    fileEvents: fileTelemetryRecords,
    observedAt: params.observedAt,
    ...(params.skipGitHubFetch ? { skipGitHubFetch: true } : {}),
  });
}

export function resolveCycleLastSuccessAt(
  cycleErrors: readonly CollectorErrorEntry[],
  snapshots: readonly RepoSnapshotInput[],
  previousSuccessAt: string | undefined,
  completedAt: string,
): string | undefined {
  const hasIncomplete = cycleErrors.length > 0 || snapshots.some((s) => s.gaps?.length || s.stale);
  return hasIncomplete ? previousSuccessAt : completedAt;
}

export function buildDaemonMemoryStats(params: {
  readonly client: GitHubEtagClient;
  readonly telemetryCollector: TelemetryCollector;
  readonly snapshotCount: number;
  readonly conventionCount: number;
  readonly historyLength: number;
}) {
  return Object.freeze({
    etagCacheSize: params.client.getEtagCacheSize?.() ?? 0,
    etagCacheBytes: params.client.getEtagCacheBytes?.() ?? 0,
    artifactCacheSize: params.telemetryCollector.getArtifactCacheSize(),
    artifactCacheBytes: params.telemetryCollector.getArtifactCacheBytes(),
    snapshotCount: params.snapshotCount,
    conventionCount: params.conventionCount,
    historyLength: params.historyLength,
  });
}

export function publishCycleLogAndEvents<TState>(params: {
  readonly log?: ((line: string) => void) | undefined;
  readonly events: EventEmitter;
  readonly client: GitHubEtagClient;
  readonly cycle: number;
  readonly durationMs: number | null;
  readonly pollIntervalMs: number;
  readonly budgetBefore: RateLimitBudgetState;
  readonly cycleErrors: readonly CollectorErrorEntry[];
  readonly lastErrors: readonly CollectorErrorEntry[];
  readonly observedAt: string;
  readonly state: TState;
}): TState {
  params.log?.(
    formatCycleLog({
      cycle: params.cycle,
      errors: params.cycleErrors.length,
      durationMs: params.durationMs,
      pollIntervalMs: params.pollIntervalMs,
      before: params.budgetBefore,
      after: params.client.getBudgetState(),
      pools: params.client.getPoolBudgets?.() ?? [],
    }),
  );
  params.events.emit("update", params.state);
  if (params.cycleErrors.length > 0) {
    params.events.emit("cycle-error", {
      message: params.cycleErrors.map((e) => `${e.repository}: ${e.message}`).join("; "),
      errors: params.lastErrors,
      observedAt: params.observedAt,
    });
  }
  return params.state;
}

export function createUniqueLimitCollector() {
  let entries: CollectorErrorEntry[] = [];
  let keys = new Set<string>();
  return {
    reset(): void {
      entries = [];
      keys = new Set<string>();
    },
    add(repository: string, message: string): void {
      const key = `${repository}\0${message}`;
      if (keys.has(key)) return;
      keys.add(key);
      entries.push({ repository, message });
    },
    list(): CollectorErrorEntry[] {
      return entries;
    },
  };
}
