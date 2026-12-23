import type { MonitoredRepoConfig } from "../../shared/types.ts";

export function repoTargetKey(target: MonitoredRepoConfig): string {
  return `${target.owner}/${target.repo}`.toLowerCase();
}

export function addRepoTarget(
  byKey: Map<string, MonitoredRepoConfig>,
  target: MonitoredRepoConfig,
  keepKnownName: boolean,
): void {
  const key = repoTargetKey(target);
  const known = byKey.get(key);
  const { owner, repo } = known && keepKnownName ? known : target;
  byKey.set(key, Object.freeze({ ...known, ...target, owner, repo }));
}
