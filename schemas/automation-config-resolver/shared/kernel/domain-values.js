export const HARNESS_IDS = Object.freeze(["claude-code", "codex", "gemini"]);
export const PROVIDER_IDS = Object.freeze(["anthropic", "openai", "google"]);
export const MODEL_LEVELS = Object.freeze(["frontier", "strong", "balanced", "fast"]);
export const DEFAULT_MODEL_LEVEL = "balanced";
export const EFFORT_LEVELS = Object.freeze(["low", "medium", "high", "xhigh", "max"]);
export const WORK_TYPES = Object.freeze([
    "coding",
    "security",
    "review",
    "triage",
    "exploration",
    "research",
    "architecture",
    "mutation-testing",
    "simplification",
    "tidying",
    "telemetry",
    "knowledge-work",
]);
export const REMEDIATION_KINDS = Object.freeze([
    "deterministic-check",
    "regression-test",
    "harness-fix",
    "skill-edit",
    "human-policy",
]);
export const AUTH_MODES = Object.freeze([
    "oauth-secret",
    "local-session",
    "metered-api-key",
    "self-hosted-none",
]);
export const SECRET_PROVIDERS = Object.freeze([
    "oidc-token-broker",
    "vault-exec",
    "custom-command",
    "env",
]);
export const ALLOWED_EFFECTS = Object.freeze([
    "read-only",
    "comment",
    "label",
    "issue-write",
    "branch-push",
    "pull-request-write",
    "merge-queue",
]);
export const STOP_REASONS = Object.freeze([
    "completed",
    "max-turns",
    "timeout",
    "budget-exhausted",
    "rate-limited",
    "auth-failed",
    "policy-blocked",
    "schema-invalid",
    "tool-error",
    "cancelled",
    "unknown-error",
]);
export const SCOPES = Object.freeze(["organization", "repository"]);
export const POLARITIES = Object.freeze(["enabled", "disabled"]);
export const UNSET_STATES = Object.freeze(["enabled", "disabled"]);
export const SWITCH_KINDS = Object.freeze([
    "safety-brake",
    "cost-gate",
    "capability-opt-in",
    "stage-opt-out",
    "circuit-breaker",
]);
export const FAILURE_CLASSES = Object.freeze([
    "auth",
    "credit-stop",
    "credential-stop",
    "rate-limit",
    "overloaded",
    "max-turns",
    "timeout",
    "install-failed",
    "no-execution",
    "sandbox-unavailable",
    "skipped-validation",
    "incomplete",
    "review-unposted",
    "shell-failed",
    "no-credential",
    "no-outcome",
    "policy-denied",
    "infra",
    "schema-invalid",
    "other",
]);
export const ROUTING_ENFORCEMENTS = Object.freeze([
    "catalog-enforced",
    "stage-override",
    "fallback-degraded",
    "byo-explicit",
]);
export const COST_SOURCES = Object.freeze([
    "cli-reported",
    "catalog-estimated",
    "subscription-included",
    "unknown",
]);
export const COMMAND_LIFECYCLE_STATES = Object.freeze([
    "queued",
    "preparing",
    "running",
    "validating",
    "completed",
    "failed",
    "handed-off",
    "cancelled",
]);
export const LIFECYCLE_EVENT_STATUSES = Object.freeze([
    ...COMMAND_LIFECYCLE_STATES,
    "waiting-human",
]);
export const AGENT_RUN_STATUSES = Object.freeze([
    "pass",
    "fail",
    "skip",
    "hold",
    "error",
    "cancelled",
]);
export const CANONICAL_TRANSCRIPT_KINDS = Object.freeze([
    "session.start",
    "turn.assistant",
    "tool.call",
    "tool.result",
    "rate_limit",
    "error",
    "log",
    "session.result",
]);
export const LIFECYCLE_EVENT_TYPES = Object.freeze([
    "stage.queued",
    "stage.started",
    "stage.progressed",
    "stage.completed",
    "stage.failed",
    "human.action_required",
    "signal.applied",
    "signal.removed",
]);
export const AUTONOMY_TIERS = Object.freeze([1, 2, 3]);
export const CANONICAL_TOOL_PERMISSIONS = Object.freeze([
    "read",
    "search",
    "edit",
    "write",
    "shell",
    "web",
]);
export const TOOL_PROFILES = Object.freeze(["readonly-inspect", "workspace-edit"]);
export const CONFIGURATION_SWITCHES = Object.freeze([
    Object.freeze({
        name: "AUTOMATION_LANES_ENABLED",
        scope: "organization",
        kind: "safety-brake",
        polarity: "enabled",
        failClosed: true,
        unsetState: "disabled",
        activationValue: "true",
    }),
    Object.freeze({
        name: "AUTOMATION_LANES_REPO_ENABLED",
        scope: "repository",
        kind: "safety-brake",
        polarity: "enabled",
        failClosed: true,
        unsetState: "disabled",
        activationValue: "true",
    }),
    Object.freeze({
        name: "DEPENDABOT_REVIEW_ENABLED",
        scope: "repository",
        kind: "capability-opt-in",
        polarity: "enabled",
        failClosed: true,
        unsetState: "disabled",
        activationValue: "true",
    }),
    Object.freeze({
        name: "QUEUE_REUSE_ENABLED",
        scope: "organization",
        overrideScopes: Object.freeze(["repository"]),
        kind: "capability-opt-in",
        polarity: "enabled",
        failClosed: true,
        unsetState: "disabled",
        activationValue: "true",
    }),
    Object.freeze({
        name: "METERED_API_KEYS_ENABLED",
        scope: "organization",
        kind: "cost-gate",
        polarity: "enabled",
        failClosed: true,
        unsetState: "disabled",
        activationValue: "true",
    }),
    Object.freeze({
        name: "PR_REVIEW_DISABLED",
        scope: "repository",
        overrideScopes: Object.freeze(["organization"]),
        kind: "stage-opt-out",
        polarity: "disabled",
        failClosed: false,
        unsetState: "enabled",
        activationValue: "true",
    }),
    Object.freeze({
        name: "SECURITY_REVIEW_DISABLED",
        scope: "repository",
        overrideScopes: Object.freeze(["organization"]),
        kind: "stage-opt-out",
        polarity: "disabled",
        failClosed: false,
        unsetState: "enabled",
        activationValue: "true",
    }),
    Object.freeze({
        name: "ANTHROPIC_PROVIDER_DISABLED",
        scope: "organization",
        overrideScopes: Object.freeze(["repository"]),
        kind: "circuit-breaker",
        polarity: "disabled",
        failClosed: false,
        unsetState: "enabled",
        activationValue: "true",
    }),
    Object.freeze({
        name: "OPENAI_PROVIDER_DISABLED",
        scope: "organization",
        overrideScopes: Object.freeze(["repository"]),
        kind: "circuit-breaker",
        polarity: "disabled",
        failClosed: false,
        unsetState: "enabled",
        activationValue: "true",
    }),
]);
export const SHA_PATTERN = /^[0-9a-f]{40}$/iu;
export const KEBAB_CASE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
export const ISO_DATE_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u;
export const BYTES_PER_KB = 1024;
export const CONWIP_DEFAULTS = Object.freeze({
    LOW_WATER: 10,
    HIGH_WATER: 25,
});
export const CHECK_SEVERITIES = Object.freeze({
    ERROR: "error",
    WARNING: "warning",
    INFO: "info",
});
export const MERGE_HOLD_LABELS = Object.freeze([
    "needs-human",
    "needs-session",
    "needs-owner-decision",
    "security: outside-actor",
    "do-not-merge",
    "wip",
]);
export const PULL_REQUEST_STATE = Object.freeze({
    OPEN: "OPEN",
    CLOSED: "CLOSED",
    MERGED: "MERGED",
});
export const PR_PIPELINE_STAGES = Object.freeze({
    CODE_REVIEW: "code-review",
    SECURITY_REVIEW: "security-review",
    SPEC_VERIFY: "spec-verify",
    EXTERNAL_REVIEWERS: "external-reviewers",
});
export const DEFAULT_PR_PIPELINE_STAGE_ORDER = Object.freeze([
    PR_PIPELINE_STAGES.CODE_REVIEW,
    PR_PIPELINE_STAGES.SECURITY_REVIEW,
    PR_PIPELINE_STAGES.SPEC_VERIFY,
    PR_PIPELINE_STAGES.EXTERNAL_REVIEWERS,
]);
