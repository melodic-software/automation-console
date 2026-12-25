import vocabulary from "#github-actions-conventions/vocabulary" with { type: "json" };

import type {
  OrgRegistrySnapshot,
  TrustedActorEntry,
  WorkflowVocabulary,
} from "./registry-types.ts";

const DEFAULT_VOCABULARY: WorkflowVocabulary = Object.freeze({
  stages: vocabulary.stages,
  functions: vocabulary.functions,
  capabilities: vocabulary.capabilities,
  engines: vocabulary.engines,
});

const DEFAULT_TRUSTED_ACTORS: readonly TrustedActorEntry[] = Object.freeze([
  Object.freeze({ login: "dependabot[bot]", kind: "bot" as const }),
  Object.freeze({ login: "claude[bot]", kind: "bot" as const }),
  Object.freeze({ login: "cursor[bot]", kind: "bot" as const }),
  Object.freeze({ login: "cursoragent", kind: "bot" as const }),
]);

export function buildOrgRegistrySnapshot(input: {
  readonly source: "remote" | "default";
  readonly loadedAt: string | null;
  readonly vocabulary?: WorkflowVocabulary;
  readonly trustedActors?: readonly TrustedActorEntry[];
}): OrgRegistrySnapshot {
  const actors = input.trustedActors ?? DEFAULT_TRUSTED_ACTORS;
  const botLogins = new Set<string>();
  const humanLogins = new Set<string>();
  for (const actor of actors) {
    const login = actor.login.trim().toLowerCase();
    if (!login) continue;
    if (actor.kind === "bot") botLogins.add(login);
    else humanLogins.add(login);
  }
  return Object.freeze({
    source: input.source,
    loadedAt: input.loadedAt,
    vocabulary: input.vocabulary ?? DEFAULT_VOCABULARY,
    trustedActors: Object.freeze([...actors]),
    trustedBotLogins: botLogins,
    trustedHumanLogins: humanLogins,
  });
}

export const DEFAULT_ORG_REGISTRY: OrgRegistrySnapshot = buildOrgRegistrySnapshot({
  source: "default",
  loadedAt: null,
});

export type CoreLifecycleStageId =
  "intake" | "discovery" | "work" | "pr-pipeline" | "unblock" | "merge" | "sweep";

export const CORE_STAGE_SET: ReadonlySet<string> = new Set<CoreLifecycleStageId>([
  "intake",
  "discovery",
  "work",
  "pr-pipeline",
  "unblock",
  "merge",
  "sweep",
]);

export const DETERMINISTIC_CHECK_EXACT: ReadonlySet<string> = new Set([
  "checks",
  "run-checks",
  "repository-checks",
  "pr-require-checks",
  "pr-scan-dependencies",
  "pr-test-platforms",
  "pr-lint-dockerfile",
  "ci-status",
  "ci",
  "lint",
  "test",
  "build",
]);

export const MAINTENANCE_EXACT: ReadonlySet<string> = new Set([
  "maintenance",
  "code-tidying",
  "architecture-scanning",
  "file-demotion-issues",
  "recover-red-main",
  "red-main-recovery",
  "sync-standards",
]);

export const MAINTENANCE_PREFIXES = [
  "maintenance-",
  "upstream-",
  "post-merge-",
  "release-",
  "dependabot",
  "repin-",
  "bump-",
  "check-links",
  "hygiene-",
  "janitor-",
  "housekeeping-",
  "docs-sync",
] as const;

export const STAGE_EXACT_MAP: Readonly<Record<string, CoreLifecycleStageId>> = Object.freeze({
  intake: "intake",
  triage: "intake",
  "issue-triage": "intake",
  "triage-work-item": "intake",
  "work-triage": "intake",
  discovery: "discovery",
  dossier: "discovery",
  explore: "discovery",
  exploration: "discovery",
  research: "discovery",
  investigation: "discovery",
  "triage-explore": "discovery",
  "triage-research": "discovery",
  "prototype-issue": "discovery",
  work: "work",
  implement: "work",
  implementation: "work",
  "implement-work-item": "work",
  "resolve-issue": "work",
  "respond-mention": "work",
  "pr-pipeline": "pr-pipeline",
  "pull-request-review": "pr-pipeline",
  "review-pull-request": "pr-pipeline",
  "review-signal": "pr-pipeline",
  "command-label": "pr-pipeline",
  "code-review": "pr-pipeline",
  "security-review": "pr-pipeline",
  "spec-verify": "pr-pipeline",
  "external-reviewers": "pr-pipeline",
  "merge-risk": "pr-pipeline",
  "diff-partitioning": "pr-pipeline",
  unblock: "unblock",
  "unblock-pull-request": "unblock",
  "pull-request-unblocking": "unblock",
  "pull-request-unblock": "unblock",
  "pr-unblock": "unblock",
  merge: "merge",
  "merge-pull-request": "merge",
  "pull-request-merging": "merge",
  "pull-request-merge": "merge",
  "pr-merge": "merge",
  sweep: "sweep",
  "admit-work-items": "sweep",
  "work-admission": "sweep",
  "simplify-code": "sweep",
  "code-simplification": "sweep",
  simplify: "sweep",
  simplification: "sweep",
  replenish: "sweep",
});

export const CANONICAL_LANE_BY_STEM: Readonly<Record<string, string>> = Object.freeze({
  "triage-work-item": "work-triage",
  "issue-triage": "work-triage",
  "intake-triage": "work-triage",
  explore: "exploration",
  "triage-explore": "exploration",
  investigation: "exploration",
  "triage-research": "research",
  "implement-work-item": "work-implementation",
  "work-implement": "work-implementation",
  "work-resolve-issue": "work-implementation",
  "review-pull-request": "pull-request-review",
  "pr-review": "pull-request-review",
  "unblock-pull-request": "pull-request-unblocking",
  "pull-request-unblock": "pull-request-unblocking",
  "merge-pull-request": "pull-request-merging",
  "pull-request-merge": "pull-request-merging",
  "admit-work-items": "work-admission",
  "simplify-code": "code-simplification",
  "mutation-tests": "run-mutation-tests",
  "mutation-testing": "run-mutation-tests",
  "code-tidying": "tidy-code",
  "architecture-scanning": "scan-architecture",
  "telemetry-analysis": "analyze-telemetry",
  "telemetry-schedule": "analyze-telemetry",
  "red-main-recovery": "recover-red-main",
});

export const CAPABILITY_BY_LANE: Readonly<Record<string, string>> = Object.freeze({
  "pr-require-checks": "repository-checks",
  "run-checks": "repository-checks",
  "run-mutation-tests": "mutation-testing",
  "tidy-code": "code-tidying",
  "scan-architecture": "architecture-scanning",
  "analyze-telemetry": "telemetry-analysis",
});

const RETIRED_NON_AI_CAPABILITIES = ["pr-audit-workflows"] as const;

export const NON_AI_CAPABILITIES: ReadonlySet<string> = new Set([
  ...RETIRED_NON_AI_CAPABILITIES,
  "repository-checks",
  "run-checks",
  "diff-partitioning",
  "pull-request-merging",
  "merge-pull-request",
  "pr-merge",
  "pr-automerge",
  "automerge",
  "work-admission",
  "admit-work-items",
  "telemetry-analysis",
  "analyze-telemetry",
  "verify-trigger",
  "intake-label",
  "intake-reenter",
  "label",
  "reenter",
  "pr-check-managed-files",
  "check-managed-files",
  "pr-check-spelling",
  "check-spelling",
  "pr-lint-dockerfile",
  "lint-dockerfile",
  "pr-require-checks",
  "require-checks",
  "pr-scan-dependencies",
  "scan-dependencies",
  "pr-test-platforms",
  "test-platforms",
  "post-merge-detect-silent-revert",
  "detect-silent-revert",
  "post-merge-file-demotion-issues",
  "file-demotion-issues",
  "post-merge-test-mutation",
  "test-mutation",
  "run-mutation-tests",
  "mutation-testing",
  "release-deploy",
  "deploy",
  "release-publish-binaries",
  "publish-binaries",
  "release-publish-image",
  "publish-image",
  "release-publish-plugins",
  "publish-plugins",
  "release-tag",
  "tag",
  "maintenance-audit-fleet",
  "audit-fleet",
  "maintenance-bump-pinned-versions",
  "bump-pinned-versions",
  "maintenance-check-links",
  "check-links",
  "check-links-online",
  "maintenance-delete-stale-branches",
  "delete-stale-branches",
  "maintenance-file-dead-links",
  "file-dead-links",
  "maintenance-file-recurring-issues",
  "file-recurring-issues",
  "maintenance-scan-codeql",
  "scan-codeql",
  "maintenance-scan-secrets",
  "scan-secrets",
  "maintenance-sync-standards",
  "sync-standards",
  "maintenance-verify-governance",
  "verify-governance",
  "maintenance-verify-ruleset-drift",
  "verify-ruleset-drift",
]);
