export const ALLOWED_HIL_WORKFLOWS = Object.freeze([
  "ad-hoc-agent.yml",
  "on-ad-hoc-agent.yml",
  "explore.yml",
  "research.yml",
  "triage-work-item.yml",
  "implement-work-item.yml",
  "review-pull-request.yml",
  "unblock-pull-request.yml",
  "simplify-code.yml",
  "tidy-code.yml",
  "scan-architecture.yml",
  "run-mutation-tests.yml",
  "admit-work-items.yml",
  "analyze-telemetry.yml",
  "merge-pull-request.yml",
  "run-checks.yml",
] as const);

export interface HilLabelPolicy {
  readonly name: string;
  readonly allowedTargets: readonly ("issue" | "pull_request")[];
}

const BOTH_TARGETS = Object.freeze(["issue", "pull_request"] as const);
const ISSUE_ONLY_TARGETS = Object.freeze(["issue"] as const);
const PR_ONLY_TARGETS = Object.freeze(["pull_request"] as const);
const lp = (name: string, allowedTargets: readonly ("issue" | "pull_request")[]): HilLabelPolicy =>
  Object.freeze({ name, allowedTargets });

export const DEFAULT_HIL_LABEL_POLICIES: readonly HilLabelPolicy[] = Object.freeze([
  lp("needs-exploration", BOTH_TARGETS),
  lp("needs-research", BOTH_TARGETS),
  lp("run:implement", ISSUE_ONLY_TARGETS),
  lp("session-owned", BOTH_TARGETS),
  lp("needs-human", PR_ONLY_TARGETS),
  lp("do-not-merge", PR_ONLY_TARGETS),
]);

export const ALLOWED_HIL_LABELS = Object.freeze(
  DEFAULT_HIL_LABEL_POLICIES.map((p) => p.name),
) as readonly string[];

export const ALLOWED_DISPATCH_INPUT_KEYS = Object.freeze([
  "issue-number",
  "pr-number",
  "work-item-id",
  "targets",
  "scope",
  "command-label",
  "stage",
  "engines",
  "provider",
  "model",
  "capability-tier",
  "effort",
  "harness",
  "head-sha",
  "run-id",
  "workflow-name",
  "close-cleared",
  "lookback-days",
  "max-concurrent",
  "pipeline-outcome",
  "verify-hold",
  "config-path",
  "traceparent",
  "preamble",
  "dry-run",
  "reason",
  "target-tier",
  "override-reason",
  "simulated-spend",
  "task_instructions",
  "capability",
  "mode",
  "hold",
  "exclude_paths",
  "base_branch",
  "retention_days",
  "issue_artifact_ref",
  "context_repos",
  "context_repo_ids",
  "prefetch_urls",
] as const);
