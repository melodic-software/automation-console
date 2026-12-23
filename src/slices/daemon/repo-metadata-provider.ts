/**
 * Layer 2 ETag-cached per-repository workflow and label metadata discovery for `slices/daemon`.
 */

import { deriveOuterLoopAdoption } from "../../shared/kpi-types.ts";
import type {
  DiscoveredLabel,
  DiscoveredWorkflow,
  MonitoredRepoConfig,
  RepoConventionSummary,
  RepoLiveMetadata,
} from "../../shared/types.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";

/** Merge discovered workflows, labels, and policy-file flags into a repo convention map entry. */
export function attachLiveMetadataToConvention(
  conventionByRepo: Map<string, RepoConventionSummary>,
  repoKey: string,
  meta: RepoLiveMetadata,
): void {
  const existing = conventionByRepo.get(repoKey);
  if (!existing) return;
  const hasPolicyFile = Boolean(existing.hasPolicyFile || meta.hasPolicyFile);
  const outerLoop = deriveOuterLoopAdoption({
    enabledStages: existing.enabledStages,
    disabledStages: existing.disabledStages,
    explicitEnabledStages: existing.explicitEnabledStages,
    declaredCapabilities: existing.declaredCapabilities,
    discoveredWorkflows: meta.workflows,
    hasPolicyFile,
    existing: existing.outerLoop,
  });
  conventionByRepo.set(
    repoKey,
    Object.freeze({
      ...existing,
      ...(meta.workflows.length > 0 ? { discoveredWorkflows: meta.workflows } : {}),
      ...(meta.labels.length > 0 ? { discoveredLabels: meta.labels } : {}),
      ...(hasPolicyFile ? { hasPolicyFile: true } : {}),
      outerLoop,
    }),
  );
}

export interface RepoMetadataProvider {
  readonly loadRepoMetadata: (target: MonitoredRepoConfig) => Promise<RepoLiveMetadata>;
  readonly getCached: (repository: string) => RepoLiveMetadata | undefined;
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseDiscoveredWorkflow(item: unknown): DiscoveredWorkflow | null {
  const rec = asObj(item);
  const wfPath = typeof rec?.path === "string" ? rec.path.trim() : "";
  if (!wfPath) return null;
  const fileName = wfPath.replaceAll("\\", "/").split("/").pop() ?? "";
  const stem = fileName.replace(/\.ya?ml$/iu, "").toLowerCase();
  if (!fileName || !stem) return null;
  const name = typeof rec?.name === "string" && rec.name.trim() ? rec.name.trim() : stem;
  const state = typeof rec?.state === "string" && rec.state.trim() ? rec.state.trim() : "active";
  return Object.freeze({ path: wfPath, fileName, stem, name, state });
}

function slimWorkflowsPayload(raw: unknown): readonly DiscoveredWorkflow[] {
  const obj = asObj(raw);
  const list = Array.isArray(obj?.workflows) ? obj.workflows : [];
  const out: DiscoveredWorkflow[] = [];
  for (const item of list) {
    const wf = parseDiscoveredWorkflow(item);
    if (wf) out.push(wf);
  }
  out.sort((a, b) => a.fileName.localeCompare(b.fileName));
  return Object.freeze(out);
}

function slimLabelsPayload(raw: unknown): readonly DiscoveredLabel[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: DiscoveredLabel[] = [];
  for (const item of list) {
    const rec = asObj(item);
    const name = typeof rec?.name === "string" ? rec.name.trim() : "";
    if (!name) continue;
    const description =
      typeof rec?.description === "string" && rec.description.trim()
        ? rec.description.trim()
        : undefined;
    out.push(Object.freeze({ name, ...(description ? { description } : {}) }));
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return Object.freeze(out);
}

const POLICY_FILE_NAMES = new Set(["policy.md", "owner-threat-model.md"]);

function slimReviewDirHasPolicy(raw: unknown): boolean {
  if (!Array.isArray(raw)) return false;
  for (const item of raw) {
    const rec = asObj(item);
    const name = typeof rec?.name === "string" ? rec.name.trim().toLowerCase() : "";
    if (POLICY_FILE_NAMES.has(name)) return true;
  }
  return false;
}

/**
 * Create an ETag-cached Layer 2 per-repo metadata provider discovering active
 * `/actions/workflows`, `/labels`, and `docs/review/{policy,owner-threat-model}.md`
 * without failing collection on 404/offline errors.
 */
export function createRepoMetadataProvider(client: GitHubEtagClient): RepoMetadataProvider {
  const cache = new Map<string, RepoLiveMetadata>();

  return Object.freeze({
    async loadRepoMetadata(target: MonitoredRepoConfig): Promise<RepoLiveMetadata> {
      const repository = `${target.owner}/${target.repo}`;
      const ownerEnc = encodeURIComponent(target.owner);
      const repoEnc = encodeURIComponent(target.repo);
      const workflowsRoute = `/repos/${ownerEnc}/${repoEnc}/actions/workflows?per_page=100`;
      const labelsRoute = `/repos/${ownerEnc}/${repoEnc}/labels?per_page=100`;
      const policyDirRoute = `/repos/${ownerEnc}/${repoEnc}/contents/docs/review`;

      const [workflows, labels, hasPolicyFile] = await Promise.all([
        client
          .getJson<readonly DiscoveredWorkflow[]>(workflowsRoute, { project: slimWorkflowsPayload })
          .then((res) => res.data)
          .catch(() => cache.get(repository)?.workflows ?? Object.freeze([])),
        client
          .getJson<readonly DiscoveredLabel[]>(labelsRoute, { project: slimLabelsPayload })
          .then((res) => res.data)
          .catch(() => cache.get(repository)?.labels ?? Object.freeze([])),
        client
          .getJson<boolean>(policyDirRoute, { project: slimReviewDirHasPolicy })
          .then((res) => Boolean(res.data))
          .catch(() => cache.get(repository)?.hasPolicyFile ?? false),
      ]);

      const meta: RepoLiveMetadata = Object.freeze({
        repository,
        workflows,
        labels,
        hasPolicyFile,
      });
      cache.set(repository, meta);
      return meta;
    },
    getCached: (repository: string) => cache.get(repository),
  });
}
