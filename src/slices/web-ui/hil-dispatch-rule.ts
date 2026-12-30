const DISPATCHABLE_NAMES: ReadonlySet<string> = new Set([
  "ad-hoc-agent",
  "admit-work-items",
  "automation-event",
  "build",
  "check-managed-files",
  "check-spelling",
  "checks",
  "ci",
  "ci-status",
  "code-review",
  "code-simplification",
  "command-label",
  "diff-partitioning",
  "discovery",
  "exploration",
  "explore",
  "external-reviewers",
  "implement",
  "implement-work-item",
  "implementation",
  "intake",
  "issue-triage",
  "label",
  "lint",
  "lint-dockerfile",
  "merge",
  "merge-pull-request",
  "merge-risk",
  "prototype-issue",
  "pull-request-merge",
  "pull-request-merging",
  "pull-request-review",
  "pull-request-unblock",
  "pull-request-unblocking",
  "rate-merge-risk",
  "reenter",
  "replenish",
  "repository-checks",
  "require-checks",
  "research",
  "resolve-issue",
  "respond-mention",
  "review",
  "review-pull-request",
  "review-security",
  "review-signal",
  "run-checks",
  "scan-dependencies",
  "security-review",
  "simplification",
  "simplify",
  "simplify-code",
  "spec-verify",
  "sweep",
  "test",
  "test-platforms",
  "triage",
  "triage-explore",
  "triage-research",
  "triage-work-item",
  "unblock",
  "unblock-pull-request",
  "work",
]);

const DISPATCHABLE_PREFIX_RE =
  /^(?:automation\.checks\.|automerge(?:-|$)|checks-|discovery|intake-|investigation|pr-|work-)/u;
const EVAL_OR_MAINTENANCE_WORD_RE =
  /(?:^|[-_])(?:ablation|audit-workflows|benchmark|bump|check-links|dependabot|docs-sync|evals?|housekeeping|hygiene|janitor|mutation|release|repin|scan-architecture|telemetry|tidy-code)(?:$|[-_])/u;

export function isDispatchableWorkflowFile(fileName: string): boolean {
  const name = fileName
    .toLowerCase()
    .replace(/(?:\.ya?ml){1,3}$/u, "")
    .replace(/^(?:on-){1,2}(?=.)/u, "");
  return (
    !EVAL_OR_MAINTENANCE_WORD_RE.test(name) &&
    (DISPATCHABLE_NAMES.has(name) || DISPATCHABLE_PREFIX_RE.test(name))
  );
}
