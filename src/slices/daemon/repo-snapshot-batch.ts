/**
 * Bounded-concurrency multi-repo snapshot batch collector for `slices/daemon`.
 */

import type { PrSnapshotIR } from "../../shared/contracts/index.ts";
import type {
  CollectorErrorEntry,
  MonitoredRepoConfig,
  OrgRegistrySnapshot,
  RepoCapabilities,
  RepoConventionSummary,
  RepoSnapshotInput,
} from "../../shared/types.ts";
import { runWithConcurrency } from "./concurrency.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import type { OwnerRegistryProviderMap } from "./org-registry-provider.ts";
import { fetchRepoSnapshot } from "./repo-snapshot-fetcher.ts";
import { scrubToken } from "./token-provider.ts";

function hasVerifiedPassingCiChecks(pr: PrSnapshotIR): boolean {
  const ciChecks = pr.checks.filter((check) => check.kind === "check");
  return (
    ciChecks.some((check) => check.state === "SUCCESS") &&
    ciChecks.every(
      (check) =>
        check.state === "SUCCESS" || check.state === "SKIPPED" || check.state === "NEUTRAL",
    )
  );
}

/**
 * Retain prior passing CI evidence per PR number when constructing subsequent repo snapshots.
 */
function carryForwardPriorPassingCi(
  snapshot: RepoSnapshotInput,
  previousSnapshot: RepoSnapshotInput | undefined,
): RepoSnapshotInput {
  if (!previousSnapshot?.prs.length || !snapshot.prs.length) return snapshot;
  const previouslyPassedPrs = new Set<number>();
  for (const prevPr of previousSnapshot.prs) {
    if (prevPr.hadPreviousPassingCi || hasVerifiedPassingCiChecks(prevPr)) {
      previouslyPassedPrs.add(prevPr.number);
    }
  }
  if (previouslyPassedPrs.size === 0) return snapshot;

  let changed = false;
  const prs = snapshot.prs.map((pr) => {
    if (pr.hadPreviousPassingCi || !previouslyPassedPrs.has(pr.number)) {
      return pr;
    }
    changed = true;
    return Object.freeze({ ...pr, hadPreviousPassingCi: true });
  });
  return changed ? Object.freeze({ ...snapshot, prs: Object.freeze(prs) }) : snapshot;
}

export interface CollectRepoSnapshotsBatchInput {
  readonly targets: readonly MonitoredRepoConfig[];
  readonly client: GitHubEtagClient;
  readonly observedAt: string;
  readonly concurrency: number;
  readonly conventionByRepo: ReadonlyMap<string, RepoConventionSummary>;
  readonly snapshotByRepo: Map<string, RepoSnapshotInput>;
  readonly registry?: OrgRegistrySnapshot;
  readonly registryMap?: OwnerRegistryProviderMap;
  readonly capabilitiesByRepo?: ReadonlyMap<string, RepoCapabilities>;
  readonly token: string | null;
  readonly fetchRepo?: (
    target: MonitoredRepoConfig,
    observedAt: string,
  ) => Promise<RepoSnapshotInput>;
  readonly cycleErrors: CollectorErrorEntry[];
}

interface RepoFetchOutcome {
  readonly repoKey: string;
  readonly snap: RepoSnapshotInput | null;
  readonly warnings: readonly CollectorErrorEntry[];
  readonly error: string | null;
}

function pruneStaleSnapshotCache(
  targets: readonly MonitoredRepoConfig[],
  snapshotByRepo: Map<string, RepoSnapshotInput>,
): void {
  const targetKeys = new Set(targets.map((t) => `${t.owner}/${t.repo}`));
  if (targetKeys.size === 0) return;
  for (const key of snapshotByRepo.keys()) {
    if (!targetKeys.has(key)) snapshotByRepo.delete(key);
  }
}

function applyBatchOutcome(
  outcome: RepoFetchOutcome,
  snapshotByRepo: Map<string, RepoSnapshotInput>,
  cycleErrors: CollectorErrorEntry[],
  snapshots: RepoSnapshotInput[],
): void {
  cycleErrors.push(...outcome.warnings);
  if (outcome.snap !== null) {
    const previousSnapshot = snapshotByRepo.get(outcome.repoKey);
    const enrichedSnap = carryForwardPriorPassingCi(outcome.snap, previousSnapshot);
    const lastSuccessAt =
      enrichedSnap.gaps?.length || outcome.warnings.length
        ? previousSnapshot?.lastSuccessAt
        : enrichedSnap.observedAt;
    const snapshot = Object.freeze({
      ...enrichedSnap,
      ...(lastSuccessAt ? { lastSuccessAt } : {}),
    });
    snapshotByRepo.set(outcome.repoKey, snapshot);
    snapshots.push(snapshot);
    return;
  }
  if (outcome.error === null) return;
  cycleErrors.push(Object.freeze({ repository: outcome.repoKey, message: outcome.error }));
  const previous = snapshotByRepo.get(outcome.repoKey);
  if (previous) snapshots.push(Object.freeze({ ...previous, stale: true }));
}

/**
 * Fetch open PR/issue snapshots for `targets` with bounded concurrency,
 * preserving target order, recording scrubbed warnings/errors, and falling back
 * to the last known snapshot per repository on transient failure.
 */
export async function collectRepoSnapshotsBatch(
  input: CollectRepoSnapshotsBatchInput,
): Promise<RepoSnapshotInput[]> {
  pruneStaleSnapshotCache(input.targets, input.snapshotByRepo);
  const outcomes = await runWithConcurrency(
    input.targets,
    input.concurrency,
    async (target): Promise<RepoFetchOutcome> => {
      const repoKey = `${target.owner}/${target.repo}`;
      const convention = input.conventionByRepo.get(repoKey);
      const warnings: CollectorErrorEntry[] = [];
      try {
        const registryForRepo = input.registryMap?.getForOwner(target.owner) ?? input.registry;
        const capabilities = input.capabilitiesByRepo?.get(repoKey);
        const snap = input.fetchRepo
          ? await input.fetchRepo(target, input.observedAt)
          : await fetchRepoSnapshot(input.client, target, input.observedAt, convention, {
              onWarning: (warning) =>
                warnings.push(
                  Object.freeze({
                    repository: repoKey,
                    message: scrubToken(warning, input.token),
                  }),
                ),
              registry: registryForRepo,
              capabilities,
            });
        return { repoKey, snap, warnings, error: null };
      } catch (error) {
        return {
          repoKey,
          snap: null,
          warnings,
          error: scrubToken(error instanceof Error ? error.message : String(error), input.token),
        };
      }
    },
  );

  const snapshots: RepoSnapshotInput[] = [];
  for (const outcome of outcomes) {
    applyBatchOutcome(outcome, input.snapshotByRepo, input.cycleErrors, snapshots);
  }
  return snapshots;
}
