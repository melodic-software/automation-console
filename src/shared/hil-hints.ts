export const HIL_CONFIG_FLAGS = "--hil-org / AUTOMATION_CONSOLE_HIL_ORG (or --hil-repo)";

export const HIL_REPO_NOT_ALLOWLISTED_MESSAGE = `Repository is not in the HIL allowlist (configure ${HIL_CONFIG_FLAGS})`;

export function formatHilRepoAllowlistHint(repository: string): string {
  const owner = repository.split("/")[0]?.trim();
  const orgFlag = owner ? `--hil-org ${owner}` : "--hil-org <org>";
  return `Start with ${orgFlag} / AUTOMATION_CONSOLE_HIL_ORG (or --hil-repo ${repository}) to allowlist this repository.`;
}

export function formatHilFieldHint(extraRequirement: string): string {
  return `Requires an allowlisted repository (${HIL_CONFIG_FLAGS}) and ${extraRequirement}.`;
}

export function formatHilReadOnlyNotice(action: string): string {
  return `Read-only mode: start with ${HIL_CONFIG_FLAGS} to ${action}.`;
}
