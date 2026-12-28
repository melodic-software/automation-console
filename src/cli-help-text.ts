import { REMOTE_INGRESS_ENV_HELP } from "./cli-remote-ingress.ts";

export const CONFIG_OPTION_HELP = [
  "Monitor config JSON object; unknown keys fail. Flags and environment variables override it, but",
  "--org, --user, --enterprise and --repo add to it.",
  "Keys: org, orgs, user, users, enterprise, enterprises, githubHost, apiVersion, registryRepo,",
  "registryReposByOwner, repositories, pollIntervalMs, reconcileIntervalMs, enabled, budgetReserve,",
  "since, collectRunnerBilling, actionsMonthlyBudgetUsd, orgVariablePrefixes, failoverWorkflow,",
  "failoverRepository, failoverTargetTiers, failoverRollbackTier, ccarUrl (loopback only).",
  'repositories is a list: [{ "owner", "repo", "defaultBranch"?, "maxConcurrent"?, "configPath"? }]',
].join(`\n${" ".repeat(26)}`);

export const ENV_HELP_BLOCK = `Environment (used when the matching option is absent; overrides --config):
  AUTOMATION_CONSOLE_ENABLED             on or off: start with live collection switched on or off (default: on)
  AUTOMATION_CONSOLE_INTERVAL            Live poll interval in seconds
  AUTOMATION_CONSOLE_RECONCILE_INTERVAL  Slow fallback interval in seconds while event source active
  AUTOMATION_CONSOLE_EVENT_CMD           NDJSON event stream command (no shell)
  AUTOMATION_CONSOLE_BUDGET_RESERVE      Same as --budget-reserve
  AUTOMATION_CONSOLE_RUNNER_BILLING      on or off: query cached GitHub Actions runner minutes timing (default: off)
  AUTOMATION_CONSOLE_HIL_ORG             Comma/space-separated orgs for HIL actions (when --hil-repo/--hil-org omitted)
${REMOTE_INGRESS_ENV_HELP}
GitHub token for github.com and *.ghe.com, first match wins:
  1. --token-cmd
  2. GH_TOKEN
  3. GITHUB_TOKEN
  4. gh-token-exec (GH_TOKEN_PROVIDER is passed to it as --provider)
  5. gh auth token, when gh-token-exec is not installed or AUTOMATION_CONSOLE_ALLOW_GH_AUTH_FALLBACK=1
Any other host uses only --token-cmd, then GH_ENTERPRISE_TOKEN.

Other environment:
  AUTOMATION_CONSOLE_EVENT_TOKEN         Bearer token for the WebSocket event bridge
  AUTOMATION_CONSOLE_PLUGINS_ROOT        Directory with the plugins that terminal session profiles name
                                         (default: the first plugins/ found under --repos-root or the --org clones)
  AUTOMATION_CONSOLE_TERMINAL_DOCK_ENABLED
    true or false: turn on terminal sessions in the live dashboard (default: false)
  AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED
    true or false: start terminal sessions without checking local capacity (default: false)
  AUTOMATION_CONSOLE_OTLP_INGEST_ENABLED
    true or false: accept OTLP/HTTP JSON on /v1/traces and /v1/logs (default: false)
  XDG_STATE_HOME                         Base of the automation-console/ cache and settings files (default: ~/.local/state)

Changes made in the live dashboard's collection controls are saved beside the artifact
cache and override these defaults until "Use configured defaults" is chosen.`;
