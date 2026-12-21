/**
 * ETag + TTL cached per-repository capability provider probing effective branch rules
 * (`GET /repos/{owner}/{repo}/rules/branches/{defaultBranch}`) with graceful 403/404 fallback.
 */

import {
  CANONICAL_MAIN_CI_STEMS,
  isExcludedFromMainBranchCi,
  isPrOnlyGateWorkflow,
  normalizeWorkflowStem,
} from "../../shared/taxonomy-resolver.ts";
import type {
  MonitoredRepoConfig,
  OrgRegistrySnapshot,
  RepoCapabilities,
  RepoLiveMetadata,
} from "../../shared/types.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";

function collectCheckTargets(requiredChecks: readonly string[]): ReadonlySet<string> {
  const targets = new Set<string>();
  for (const raw of requiredChecks) {
    const normalized = raw.trim().toLowerCase();
    if (!normalized) continue;
    targets.add(normalized);
    const slashIdx = normalized.indexOf("/");
    if (slashIdx > 0) {
      const prefix = normalized.slice(0, slashIdx).trim();
      if (prefix) targets.add(prefix);
    }
  }
  return targets;
}

/**
 * Resolve the primary main-branch CI workflow filename using active discovered workflows
 * (preserving an active `fallbackFile` match by stem when present) and probed branch ruleset
 * required status checks, excluding PR-only gates and non-main-CI workflows.
 */
export function resolvePrimaryCiWorkflowFile(
  capabilities: RepoCapabilities | undefined,
  repoMetadata: RepoLiveMetadata | undefined,
  fallbackFile: string,
  registry?: OrgRegistrySnapshot,
): string {
  const activeWorkflows = (repoMetadata?.workflows ?? []).filter((wf) => wf.state === "active");
  const fallbackStem = normalizeWorkflowStem(fallbackFile);
  const fallbackMatch = activeWorkflows.find(
    (wf) => normalizeWorkflowStem(wf.stem) === fallbackStem,
  );
  if (fallbackMatch) return fallbackMatch.fileName;

  const requiredChecks = capabilities?.requiredStatusChecks ?? [];
  if (requiredChecks.length > 0 && activeWorkflows.length > 0) {
    const checkSet = collectCheckTargets(requiredChecks);
    const candidates = activeWorkflows.filter((wf) => {
      const stem = normalizeWorkflowStem(wf.stem);
      if (isPrOnlyGateWorkflow(stem) || isExcludedFromMainBranchCi(stem, registry)) return false;
      return checkSet.has(wf.name.toLowerCase()) || checkSet.has(stem);
    });
    const preferred =
      candidates.find((wf) => CANONICAL_MAIN_CI_STEMS.has(normalizeWorkflowStem(wf.stem))) ??
      candidates[0];
    if (preferred) return preferred.fileName;
  }
  return fallbackFile;
}

const DEFAULT_CAPABILITY_TTL_MS = 5 * 60 * 1000;

interface SlimBranchRule {
  readonly type: string;
  readonly requiredChecks?: readonly string[] | undefined;
}

interface CacheEntry {
  readonly capabilities: RepoCapabilities;
  readonly expiresAtMs: number;
}

export interface RepoCapabilityProviderOptions {
  readonly client: GitHubEtagClient;
  readonly ttlMs?: number | undefined;
  readonly nowMs?: (() => number) | undefined;
}

export interface RepoCapabilityProvider {
  readonly loadCapabilities: (target: MonitoredRepoConfig) => Promise<RepoCapabilities>;
  readonly getCached: (repository: string) => RepoCapabilities | undefined;
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractRequiredChecks(params: Record<string, unknown> | null): readonly string[] {
  const list = Array.isArray(params?.required_status_checks) ? params.required_status_checks : [];
  const checks = new Set<string>();
  for (const item of list) {
    const rec = asObj(item);
    const context = typeof rec?.context === "string" ? rec.context.trim() : "";
    if (context) checks.add(context);
  }
  return Object.freeze([...checks].sort((a, b) => a.localeCompare(b)));
}

/**
 * Strip bulky GitHub effective branch rules payloads to only rule types and required check contexts.
 */
export function slimBranchRules(raw: unknown): readonly SlimBranchRule[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: SlimBranchRule[] = [];
  for (const item of raw) {
    const rec = asObj(item);
    const type = typeof rec?.type === "string" ? rec.type.trim().toLowerCase() : "";
    if (!type) continue;
    if (type === "required_status_checks") {
      out.push(
        Object.freeze({
          type,
          requiredChecks: extractRequiredChecks(asObj(rec?.parameters)),
        }),
      );
    } else if (type === "merge_queue") {
      out.push(Object.freeze({ type }));
    }
  }
  return Object.freeze(out);
}

function buildFallbackCapabilities(
  target: MonitoredRepoConfig,
  repository: string,
): RepoCapabilities {
  const ownerType = target.ownerType ?? "unknown";
  return Object.freeze({
    repository,
    visibility: target.visibility ?? "unknown",
    ownerType,
    hasMergeQueue: false,
    requiredStatusChecks: Object.freeze([]),
    supportsIssueFields: ownerType !== "User",
    rulesetProbed: false,
  });
}

function deriveCapabilitiesFromRules(
  target: MonitoredRepoConfig,
  repository: string,
  rules: readonly SlimBranchRule[],
): RepoCapabilities {
  let hasMergeQueue = false;
  const checks = new Set<string>();
  for (const rule of rules) {
    if (rule.type === "merge_queue") hasMergeQueue = true;
    for (const check of rule.requiredChecks ?? []) {
      checks.add(check);
    }
  }
  const ownerType = target.ownerType ?? "unknown";
  return Object.freeze({
    repository,
    visibility: target.visibility ?? "unknown",
    ownerType,
    hasMergeQueue,
    requiredStatusChecks: Object.freeze([...checks].sort((a, b) => a.localeCompare(b))),
    supportsIssueFields: ownerType !== "User",
    rulesetProbed: true,
  });
}

/**
 * Create an ETag + TTL cached repository capability provider probing effective branch rulesets
 * and degrading cleanly to conservative heuristics when rulesets are unreadable (403/404).
 */
export function createRepoCapabilityProvider(
  options: RepoCapabilityProviderOptions,
): RepoCapabilityProvider {
  const ttlMs = Math.max(0, options.ttlMs ?? DEFAULT_CAPABILITY_TTL_MS);
  const nowMs = options.nowMs ?? Date.now;
  const cache = new Map<string, CacheEntry>();

  return Object.freeze({
    async loadCapabilities(target: MonitoredRepoConfig): Promise<RepoCapabilities> {
      const repository = `${target.owner}/${target.repo}`;
      const now = nowMs();
      const hit = cache.get(repository);
      if (hit && hit.expiresAtMs > now) {
        return hit.capabilities;
      }

      const branch = target.defaultBranch?.trim() || "main";
      const route = `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/rules/branches/${encodeURIComponent(branch)}`;
      let capabilities: RepoCapabilities;
      try {
        const res = await options.client.getJson<readonly SlimBranchRule[]>(route, {
          project: slimBranchRules,
        });
        capabilities = deriveCapabilitiesFromRules(
          target,
          repository,
          Array.isArray(res.data) ? res.data : [],
        );
      } catch {
        capabilities = buildFallbackCapabilities(target, repository);
      }
      cache.set(repository, { capabilities, expiresAtMs: now + ttlMs });
      return capabilities;
    },
    getCached: (repository: string) => cache.get(repository)?.capabilities,
  });
}
