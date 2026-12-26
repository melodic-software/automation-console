/** Canonical CLI and environment configuration flags that enable HIL actions. */
export const HIL_CONFIG_FLAGS = "--hil-org / AUTOMATION_CONSOLE_HIL_ORG (or --hil-repo)";

/** Canonical 403 error message when a repository is outside the active HIL allowlist. */
export const HIL_REPO_NOT_ALLOWLISTED_MESSAGE = `Repository is not in the HIL allowlist (configure ${HIL_CONFIG_FLAGS})`;

/** Format an actionable allowlist hint referencing org-level and repo-level HIL configuration. */
export function formatHilRepoAllowlistHint(repository: string): string {
  const owner = repository.split("/")[0]?.trim();
  const orgFlag = owner ? `--hil-org ${owner}` : "--hil-org <org>";
  return `Start with ${orgFlag} / AUTOMATION_CONSOLE_HIL_ORG (or --hil-repo ${repository}) to allowlist this repository.`;
}

/** Format a form field hint describing HIL repository enablement plus additional requirements. */
export function formatHilFieldHint(extraRequirement: string): string {
  return `Requires an allowlisted repository (${HIL_CONFIG_FLAGS}) and ${extraRequirement}.`;
}

/** Format a read-only banner notice describing how to enable HIL capabilities. */
export function formatHilReadOnlyNotice(action: string): string {
  return `Read-only mode: start with ${HIL_CONFIG_FLAGS} to ${action}.`;
}
