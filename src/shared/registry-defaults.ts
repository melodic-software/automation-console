/**
 * Pure offline default org registry snapshot used when remote registry hydration
 * is disabled or unavailable. Zero Node builtins, zero I/O, zero org literals.
 */

import type {
  ModelCatalogEntry,
  ModelProviderTransport,
  OrgRegistrySnapshot,
  TrustedActorEntry,
  WorkflowVocabulary,
} from "./registry-types.ts";

const DEFAULT_VOCABULARY: WorkflowVocabulary = Object.freeze({
  stages: Object.freeze([
    Object.freeze({ name: "intake" }),
    Object.freeze({ name: "plan" }),
    Object.freeze({ name: "work" }),
    Object.freeze({ name: "pr" }),
    Object.freeze({ name: "post-merge" }),
    Object.freeze({ name: "release" }),
    Object.freeze({ name: "maintenance" }),
    Object.freeze({ name: "upstream" }),
  ]),
  functions: Object.freeze({
    intake: Object.freeze([
      Object.freeze({ name: "label", status: "in-use" }),
      Object.freeze({ name: "reenter", status: "in-use" }),
      Object.freeze({ name: "triage", status: "in-use" }),
    ]),
    plan: Object.freeze([]),
    work: Object.freeze([
      Object.freeze({ name: "prototype-issue", status: "in-use" }),
      Object.freeze({ name: "resolve-issue", status: "reserved" }),
      Object.freeze({ name: "respond-mention", status: "in-use" }),
      Object.freeze({ name: "unblock", status: "reserved" }),
    ]),
    pr: Object.freeze([
      Object.freeze({ name: "audit-workflows", status: "in-use" }),
      Object.freeze({ name: "automerge", status: "in-use" }),
      Object.freeze({ name: "check-managed-files", status: "in-use" }),
      Object.freeze({ name: "check-spelling", status: "in-use" }),
      Object.freeze({ name: "lint-dockerfile", status: "in-use" }),
      Object.freeze({ name: "merge", status: "reserved" }),
      Object.freeze({ name: "rate-merge-risk", status: "in-use" }),
      Object.freeze({ name: "require-checks", status: "in-use" }),
      Object.freeze({ name: "review", status: "in-use" }),
      Object.freeze({ name: "review-security", status: "in-use" }),
      Object.freeze({ name: "run-checks", status: "in-use" }),
      Object.freeze({ name: "run-plugin-evals", status: "in-use" }),
      Object.freeze({ name: "scan-dependencies", status: "in-use" }),
      Object.freeze({ name: "test-platforms", status: "reserved" }),
      Object.freeze({ name: "unblock", status: "in-use" }),
    ]),
    "post-merge": Object.freeze([
      Object.freeze({ name: "detect-silent-revert", status: "in-use" }),
      Object.freeze({ name: "file-demotion-issues", status: "in-use" }),
      Object.freeze({ name: "recover-red-main", status: "in-use" }),
      Object.freeze({ name: "test-mutation", status: "in-use" }),
    ]),
    release: Object.freeze([
      Object.freeze({ name: "deploy", status: "in-use" }),
      Object.freeze({ name: "publish-binaries", status: "in-use" }),
      Object.freeze({ name: "publish-image", status: "in-use" }),
      Object.freeze({ name: "publish-plugins", status: "reserved" }),
      Object.freeze({ name: "tag", status: "in-use" }),
    ]),
    maintenance: Object.freeze([
      Object.freeze({ name: "audit-fleet", status: "in-use" }),
      Object.freeze({ name: "bump-pinned-versions", status: "in-use" }),
      Object.freeze({ name: "check-links", status: "in-use" }),
      Object.freeze({ name: "delete-stale-branches", status: "in-use" }),
      Object.freeze({ name: "file-dead-links", status: "in-use" }),
      Object.freeze({ name: "file-recurring-issues", status: "in-use" }),
      Object.freeze({ name: "measure-skill-edit", status: "in-use" }),
      Object.freeze({ name: "refresh-model-catalog", status: "in-use" }),
      Object.freeze({ name: "scan-architecture", status: "reserved" }),
      Object.freeze({ name: "scan-codeql", status: "in-use" }),
      Object.freeze({ name: "scan-secrets", status: "in-use" }),
      Object.freeze({ name: "sync-standards", status: "in-use" }),
      Object.freeze({ name: "verify-governance", status: "in-use" }),
      Object.freeze({ name: "verify-ruleset-drift", status: "in-use" }),
    ]),
    upstream: Object.freeze([Object.freeze({ name: "apply-changelog", status: "reserved" })]),
  }),
  capabilities: Object.freeze([
    Object.freeze({ name: "admit-work-items" }),
    Object.freeze({ name: "analyze-telemetry" }),
    Object.freeze({ name: "check-links-online" }),
    Object.freeze({ name: "explore" }),
    Object.freeze({ name: "implement-work-item" }),
    Object.freeze({ name: "merge-pull-request" }),
    Object.freeze({ name: "research" }),
    Object.freeze({ name: "review-pull-request" }),
    Object.freeze({ name: "run-agent-stage" }),
    Object.freeze({ name: "run-checks" }),
    Object.freeze({ name: "run-mutation-tests" }),
    Object.freeze({ name: "scan-architecture" }),
    Object.freeze({ name: "simplify-code" }),
    Object.freeze({ name: "sync-standards" }),
    Object.freeze({ name: "tidy-code" }),
    Object.freeze({ name: "triage-work-item" }),
    Object.freeze({ name: "unblock-pull-request" }),
    Object.freeze({ name: "verify-trigger" }),
  ]),
  engines: Object.freeze(["bugbot", "claude", "codex", "gemini"]),
});

const DEFAULT_TRUSTED_ACTORS: readonly TrustedActorEntry[] = Object.freeze([
  Object.freeze({ login: "github-actions[bot]", kind: "bot" as const }),
  Object.freeze({ login: "dependabot[bot]", kind: "bot" as const }),
  Object.freeze({ login: "claude[bot]", kind: "bot" as const }),
  Object.freeze({ login: "chatgpt-codex-connector[bot]", kind: "bot" as const }),
  Object.freeze({ login: "cursor[bot]", kind: "bot" as const }),
  Object.freeze({ login: "cursoragent", kind: "bot" as const }),
]);

const DEFAULT_PROVIDER_TRANSPORTS: Readonly<Record<string, ModelProviderTransport>> = Object.freeze(
  {
    anthropic: Object.freeze({ transport: "cloud-subscription" }),
    openai: Object.freeze({ transport: "cloud-subscription" }),
    google: Object.freeze({ transport: "cloud-subscription" }),
    ollama: Object.freeze({ transport: "self-hosted" }),
    vllm: Object.freeze({ transport: "self-hosted" }),
    "openai-compatible": Object.freeze({ transport: "self-hosted" }),
  },
);

const DEFAULT_MODELS_BY_ID: Readonly<Record<string, ModelCatalogEntry>> = Object.freeze({});

/** Build an immutable `OrgRegistrySnapshot` with precomputed lowercased actor sets. */
export function buildOrgRegistrySnapshot(input: {
  readonly source: "remote" | "default";
  readonly loadedAt: string | null;
  readonly vocabulary?: WorkflowVocabulary;
  readonly trustedActors?: readonly TrustedActorEntry[];
  readonly providerTransports?: Readonly<Record<string, ModelProviderTransport>>;
  readonly modelsById?: Readonly<Record<string, ModelCatalogEntry>>;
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
    providerTransports: input.providerTransports ?? DEFAULT_PROVIDER_TRANSPORTS,
    modelsById: input.modelsById ?? DEFAULT_MODELS_BY_ID,
  });
}

export const DEFAULT_ORG_REGISTRY: OrgRegistrySnapshot = buildOrgRegistrySnapshot({
  source: "default",
  loadedAt: null,
});

export type CoreLifecycleStageId =
  "intake" | "dossier" | "work" | "pr-pipeline" | "unblock" | "merge" | "sweep";

export const CORE_STAGE_SET: ReadonlySet<string> = new Set<CoreLifecycleStageId>([
  "intake",
  "dossier",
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
  "pr-audit-workflows",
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
  "measure-skill-edit",
  "file-demotion-issues",
  "recover-red-main",
  "red-main-recovery",
  "sync-standards",
  "refresh-model-catalog",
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
  dossier: "dossier",
  explore: "dossier",
  exploration: "dossier",
  research: "dossier",
  investigation: "dossier",
  "triage-explore": "dossier",
  "triage-research": "dossier",
  "prototype-issue": "dossier",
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
  "eval-review-pipeline": "eval-review-pipeline",
  "recover-red-main": "recover-red-main",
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

export const NON_AI_CAPABILITIES: ReadonlySet<string> = new Set([
  "repository-checks",
  "run-checks",
  "diff-partitioning",
  "pull-request-merging",
  "merge-pull-request",
  "work-admission",
  "admit-work-items",
  "telemetry-analysis",
  "analyze-telemetry",
  "verify-trigger",
]);
