export declare const HARNESS_IDS: readonly ["claude-code", "codex-cli", "gemini-cli", "opencode", "openai-compatible-http"];
export type HarnessId = (typeof HARNESS_IDS)[number];
export declare const PROVIDER_IDS: readonly ["anthropic", "openai", "google", "ollama", "vllm", "openai-compatible", "custom-command"];
export type ProviderId = (typeof PROVIDER_IDS)[number];
export declare const CAPABILITY_TIERS: readonly ["frontier", "strong", "balanced", "fast"];
export type CapabilityTier = (typeof CAPABILITY_TIERS)[number];
export declare const DEFAULT_CAPABILITY_TIER: Exclude<CapabilityTier, "fast">;
export declare const EFFORT_LEVELS: readonly ["low", "medium", "high", "xhigh", "max"];
export type EffortLevel = (typeof EFFORT_LEVELS)[number];
export declare const WORK_TYPES: readonly ["coding", "security", "review", "triage", "exploration", "research", "architecture", "mutation-testing", "simplification", "tidying", "telemetry", "knowledge-work"];
export type WorkType = (typeof WORK_TYPES)[number];
export declare const REMEDIATION_KINDS: readonly ["deterministic-check", "regression-test", "harness-fix", "skill-edit", "human-policy"];
export type RemediationKind = (typeof REMEDIATION_KINDS)[number];
export declare const AUTH_MODES: readonly ["oauth-secret", "local-session", "metered-api-key", "self-hosted-none"];
export type AuthMode = (typeof AUTH_MODES)[number];
export declare const SECRET_PROVIDERS: readonly ["oidc-token-broker", "vault-exec", "custom-command", "env"];
export type SecretProvider = (typeof SECRET_PROVIDERS)[number];
export declare const ALLOWED_EFFECTS: readonly ["read-only", "comment", "label", "issue-write", "branch-push", "pull-request-write", "merge-queue"];
export type AllowedEffect = (typeof ALLOWED_EFFECTS)[number];
export declare const STOP_REASONS: readonly ["completed", "max-turns", "timeout", "budget-exhausted", "rate-limited", "auth-failed", "policy-blocked", "schema-invalid", "tool-error", "cancelled", "unknown-error"];
export type StopReason = (typeof STOP_REASONS)[number];
export declare const SCOPES: readonly ["organization", "repository"];
export type SwitchScope = (typeof SCOPES)[number];
export declare const POLARITIES: readonly ["enabled", "disabled"];
export type SwitchPolarity = (typeof POLARITIES)[number];
export declare const UNSET_STATES: readonly ["enabled", "disabled"];
export type SwitchUnsetState = (typeof UNSET_STATES)[number];
export declare const SWITCH_KINDS: readonly ["safety-brake", "cost-gate", "capability-opt-in", "stage-opt-out", "circuit-breaker"];
export type SwitchKind = (typeof SWITCH_KINDS)[number];
export declare const FAILURE_CLASSES: readonly ["auth", "credit-stop", "credential-stop", "rate-limit", "overloaded", "max-turns", "timeout", "install-failed", "no-execution", "sandbox-unavailable", "skipped-validation", "incomplete", "review-unposted", "shell-failed", "no-credential", "no-outcome", "policy-denied", "infra", "schema-invalid", "other"];
export type FailureClass = (typeof FAILURE_CLASSES)[number];
export declare const ROUTING_ENFORCEMENTS: readonly ["catalog-enforced", "stage-override", "fallback-degraded", "byo-explicit"];
export type RoutingEnforcement = (typeof ROUTING_ENFORCEMENTS)[number];
export declare const COST_SOURCES: readonly ["cli-reported", "catalog-estimated", "subscription-included", "unknown"];
export type CostSource = (typeof COST_SOURCES)[number];
export declare const LIFECYCLE_EVENT_TYPES: readonly ["stage.queued", "stage.started", "stage.progressed", "stage.completed", "stage.failed", "human.action_required", "signal.applied", "signal.removed"];
export type LifecycleEventType = (typeof LIFECYCLE_EVENT_TYPES)[number];
export declare const AUTONOMY_TIERS: readonly [1, 2, 3];
export type AutonomyTier = (typeof AUTONOMY_TIERS)[number];
export declare const CANONICAL_CAPABILITIES: readonly ["read", "search", "edit", "write", "shell", "web"];
export type CanonicalCapability = (typeof CANONICAL_CAPABILITIES)[number];
export interface BotActorAccount {
    readonly id: number;
    readonly login: string;
}
export declare const BOT_ACTORS: Readonly<{
    DEPENDABOT: Readonly<{
        id: 49699333;
        login: "dependabot[bot]";
    }>;
    WEB_FLOW: Readonly<{
        id: 19864447;
        login: "web-flow";
    }>;
    CODEX_CONNECTOR: Readonly<{
        id: 199175422;
        login: "chatgpt-codex-connector[bot]";
    }>;
}>;
export declare const GITHUB_BOT_ACCOUNTS: Readonly<{
    DEPENDABOT: Readonly<{
        id: 49699333;
        login: "dependabot[bot]";
    }>;
    WEB_FLOW: Readonly<{
        id: 19864447;
        login: "web-flow";
    }>;
    CODEX_CONNECTOR: Readonly<{
        id: 199175422;
        login: "chatgpt-codex-connector[bot]";
    }>;
}>;
export declare const DEPENDABOT_USER_ID: number;
export declare const DEPENDABOT_USER_LOGIN: string;
export declare const WEB_FLOW_USER_ID: number;
export declare const WEB_FLOW_USER_LOGIN: string;
export declare const CODEX_BOT_USER_ID: number;
export declare const CODEX_BOT_USER_LOGIN: string;
export interface ConfigurationSwitchDefinition {
    readonly name: string;
    readonly scope: SwitchScope;
    readonly overrideScopes?: readonly SwitchScope[] | undefined;
    readonly kind: SwitchKind;
    readonly polarity: SwitchPolarity;
    readonly failClosed: boolean;
    readonly unsetState: SwitchUnsetState;
    readonly activationValue: "true";
}
export declare const CONFIGURATION_SWITCHES: readonly ConfigurationSwitchDefinition[];
export declare const SHA_PATTERN: RegExp;
export declare const KEBAB_CASE_PATTERN: RegExp;
export declare const ISO_DATE_PATTERN: RegExp;
export declare const BYTES_PER_KB = 1024;
export declare const CONWIP_DEFAULTS: Readonly<{
    LOW_WATER: 10;
    HIGH_WATER: 25;
}>;
export declare const CHECK_SEVERITIES: Readonly<{
    ERROR: "error";
    WARNING: "warning";
    INFO: "info";
}>;
export type CheckSeverity = (typeof CHECK_SEVERITIES)[keyof typeof CHECK_SEVERITIES];
export declare const MERGE_HOLD_LABELS: readonly ["needs-human", "needs-session", "needs-owner-decision", "security: outside-actor", "do-not-merge", "wip"];
export declare const PULL_REQUEST_STATE: Readonly<{
    OPEN: "OPEN";
    CLOSED: "CLOSED";
    MERGED: "MERGED";
}>;
export type PullRequestState = (typeof PULL_REQUEST_STATE)[keyof typeof PULL_REQUEST_STATE];
export declare const PR_PIPELINE_STAGES: Readonly<{
    CODE_REVIEW: "code-review";
    SECURITY_REVIEW: "security-review";
    SPEC_VERIFY: "spec-verify";
    EXTERNAL_REVIEWERS: "external-reviewers";
}>;
export declare const DEFAULT_PR_PIPELINE_STAGE_ORDER: readonly ["code-review", "security-review", "spec-verify", "external-reviewers"];
