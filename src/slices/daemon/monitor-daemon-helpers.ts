import { existsSync } from "node:fs";

import type {
  CollectorErrorEntry,
  MonitoredRepoConfig,
  RepoConventionSummary,
  RepoLiveMetadata,
  RepoSnapshotInput,
} from "../../shared/types.ts";
import { resolveSiblingStatePath } from "./artifact-disk-cache.ts";
import { createGitHubEtagClient, type GitHubEtagClient } from "./github-etag-client.ts";
import { readJsonlRecords } from "./jsonl-io.ts";
import type { MonitorDaemonOptions } from "./monitor-config.ts";
import { createOrgRegistryProvider, type OrgRegistryProvider } from "./org-registry-provider.ts";
import { createGitHubRepoConfigProvider, type RepoConfigProvider } from "./repo-config-provider.ts";
import { createRepoMetadataProvider, type RepoMetadataProvider } from "./repo-metadata-provider.ts";
import { createTelemetryCollector, type TelemetryCollector } from "./telemetry-collector.ts";
import { filterRecordsSince } from "./telemetry-since.ts";
import { resolveGitHubToken } from "./token-provider.ts";

export interface InitializedDaemonDeps {
  readonly resolved: { readonly token: string | null; readonly source: string };
  readonly client: GitHubEtagClient;
  readonly configProvider: RepoConfigProvider;
  readonly enableLiveTelemetry: boolean;
  readonly registryProvider?: OrgRegistryProvider;
  readonly metadataProvider?: RepoMetadataProvider;
  readonly telemetryCollector: TelemetryCollector;
}

export function initializeDaemonDeps(params: {
  readonly options: MonitorDaemonOptions;
  readonly nowMs: () => number;
  readonly budgetReserve: number;
  readonly onWarning: (repository: string, message: string) => void;
  readonly onLimit: (repository: string, message: string) => void;
}): InitializedDaemonDeps {
  const { options, nowMs, budgetReserve, onWarning, onLimit } = params;
  const resolved =
    options.token === undefined
      ? resolveGitHubToken({
          ...(options.tokenCmd ? { tokenCmd: options.tokenCmd } : {}),
        })
      : { token: options.token, source: "explicit" };
  const client = createGitHubEtagClient({
    token: resolved.token,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    nowMs,
    budgetReserve,
    etagCacheFilePath: resolveSiblingStatePath(
      options.cacheFilePath,
      options.etagCacheFilePath,
      "etag-cache.json",
    ),
    onWarning,
  });
  const configProvider = options.configProvider ?? createGitHubRepoConfigProvider(client);
  const enableLiveTelemetry =
    (options.enableLiveTelemetry ?? true) && options.fetchRepo === undefined;
  const registryProvider = enableLiveTelemetry
    ? createOrgRegistryProvider({
        client,
        org: options.org,
        registryRepo: options.registryRepo,
        nowIso: () => new Date(nowMs()).toISOString(),
      })
    : undefined;
  const metadataProvider = enableLiveTelemetry ? createRepoMetadataProvider(client) : undefined;
  const telemetryCollector = createTelemetryCollector({
    client,
    nowMs,
    ...(options.since ? { since: options.since } : {}),
    ...(options.cacheFilePath === undefined ? {} : { cacheFilePath: options.cacheFilePath }),
    ...(options.maxColdArtifactsPerRepo === undefined
      ? {}
      : { maxColdArtifactsPerRepo: options.maxColdArtifactsPerRepo }),
    ...(options.maxArtifactPages === undefined
      ? {}
      : { maxArtifactPages: options.maxArtifactPages }),
    onLimit,
    onWarning,
  });
  return {
    resolved,
    client,
    configProvider,
    enableLiveTelemetry,
    ...(registryProvider ? { registryProvider } : {}),
    ...(metadataProvider ? { metadataProvider } : {}),
    telemetryCollector,
  };
}

export function pruneRemovedConventions(
  targets: readonly MonitoredRepoConfig[],
  conventionByRepo: Map<string, RepoConventionSummary>,
): void {
  if (targets.length === 0) return;
  const targetKeys = new Set(targets.map((t) => `${t.owner}/${t.repo}`));
  for (const key of conventionByRepo.keys()) {
    if (!targetKeys.has(key)) conventionByRepo.delete(key);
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
  readonly registryProvider?: OrgRegistryProvider;
  readonly metadataByRepo: ReadonlyMap<string, RepoLiveMetadata>;
  readonly observedAt: string;
}): Promise<readonly Record<string, unknown>[]> {
  const fileTelemetryRecords =
    params.telemetryFile && existsSync(params.telemetryFile)
      ? filterRecordsSince(
          await readJsonlRecords<Record<string, unknown>>(params.telemetryFile),
          params.sinceCutoffMs,
        )
      : [];
  if (!params.enableLiveTelemetry) return fileTelemetryRecords;
  return params.telemetryCollector.collectCycle({
    targets: params.targets,
    snapshots: params.snapshots,
    conventions: params.conventionByRepo,
    ...(params.registryProvider ? { registry: params.registryProvider.getCached() } : {}),
    repoMetadata: params.metadataByRepo,
    fileEvents: fileTelemetryRecords,
    observedAt: params.observedAt,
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
