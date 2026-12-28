import * as ingress from "./cli-remote-ingress.ts";

type CliCommandName =
  "event-bridge" | "status" | "bottlenecks" | "trace" | "worktree-audit" | "dashboard" | "serve";

interface CliOptionDoc {
  readonly flag: string;
  readonly arg?: string;
  readonly summary: string;
  readonly hidden?: boolean;
}

interface CliCommandSpec {
  readonly name: CliCommandName;
  readonly aliases?: readonly string[];
  readonly summary: string;
  readonly options: readonly string[];
  readonly showEnv?: boolean;
  readonly examples: readonly string[];
}

const GLOBAL_OPTION_KEYS: readonly string[] = Object.freeze([
  "json",
  "ndjson",
  "pretty",
  "help",
  "version",
]);

function opt(flag: string, summary: string, arg?: string, hidden?: boolean): CliOptionDoc {
  return Object.freeze({
    flag,
    summary,
    ...(arg ? { arg } : {}),
    ...(hidden ? { hidden } : {}),
  });
}

const OPTION_DOCS: Readonly<Record<string, CliOptionDoc>> = Object.freeze({
  url: opt(
    "--url",
    "WebSocket endpoint. Set AUTOMATION_CONSOLE_EVENT_TOKEN for bearer auth",
    "<url>",
  ),
  json: opt("--json", "Schema-versioned JSON output (default)"),
  ndjson: opt("--ndjson", "Schema-versioned single-line NDJSON output"),
  pretty: opt("--pretty", "Human-readable Markdown table or summary output"),
  config: opt(
    "--config",
    "Monitor config JSON ({ org?, orgs?, user?, users?, enterprise?, enterprises?, githubHost?, apiVersion?, registryRepo?, registryReposByOwner?, repositories?, pollIntervalMs?, enabled?, budgetReserve?, since?, collectRunnerBilling? })",
    "<path>",
  ),
  org: opt(
    "--org",
    "Discover active non-archived repos with automation.json in GitHub org (repeatable)",
    "<org>",
  ),
  user: opt(
    "--user",
    "Discover active non-archived repos with automation.json for GitHub user (repeatable)",
    "<login>",
  ),
  enterprise: opt(
    "--enterprise",
    "Discover active repos across organizations in a GitHub Enterprise account (repeatable)",
    "<slug>",
  ),
  "github-host": opt(
    "--github-host",
    "GitHub hostname (default: github.com; e.g. <subdomain>.ghe.com)",
    "<host>",
  ),
  "api-version": opt(
    "--api-version",
    "GitHub REST X-GitHub-Api-Version header value (default: 2022-11-28)",
    "<date>",
  ),
  "token-cmd": opt("--token-cmd", "Command returning a GitHub token on stdout (no shell)", "<cmd>"),
  input: opt("--input", "Canonical snapshot, KPI rollup, or JSONL input for dashboard", "<path>"),
  output: opt("--output", "Output HTML file path for dashboard (default: stdout)", "<path>"),
  serve: opt("--serve", "Serve live dashboard on loopback (127.0.0.1 or ::1 only)"),
  demo: opt("--demo", "Load bundled offline acme/* fixtures (zero GitHub credentials required)"),
  bind: opt("--bind", "Deprecated alias for --host (127.0.0.1 or ::1)", "<addr>", true),
  host: opt("--host", "Loopback bind host (127.0.0.1 or ::1 only; default: 127.0.0.1)", "<addr>"),
  port: opt(
    "--port",
    "HTTP port (serve default: 0 ephemeral; dashboard --serve default: 8775)",
    "<n>",
  ),
  title: opt("--title", "Custom title for rendered HTML dashboard", "<text>"),
  theme: opt("--theme", "Dashboard theme: auto, dark, or light (default: auto)", "<mode>"),
  snapshot: opt("--snapshot", "Pre-recorded RepoSnapshotInput[] JSON file (offline)", "<path>"),
  telemetry: opt("--telemetry", "OTel spans / lane-outcome JSONL file", "<path>"),
  repo: opt("--repo", "Target repository (repeatable)", "<owner/repo>"),
  "repo-dir": opt("--repo-dir", "Git repository root for worktree-audit (default: cwd)", "<path>"),
  "repos-root": opt(
    "--repos-root",
    "Root directory of local repo clones for live worktree audit (default: ghq.root)",
    "<dir>",
  ),
  "stale-days": opt(
    "--stale-days",
    "Stale threshold in days (positive integer, default: 7)",
    "<n>",
  ),
  "trace-id": opt("--trace-id", "Filter trace command by 32-hex traceId", "<hex>"),
  "entity-kind": opt(
    "--entity-kind",
    "Filter trace by entity kind (issue, pr, repo, sweep)",
    "<kind>",
  ),
  "entity-id": opt("--entity-id", "Filter trace command by entity id", "<id>"),
  pr: opt("--pr", "Shorthand for --entity-kind pr --entity-id <number>", "<number>"),
  issue: opt("--issue", "Shorthand for --entity-kind issue --entity-id <number>", "<number>"),
  interval: opt("--interval", "Live refresh poll interval in seconds (default: 60)", "<sec>"),
  "interval-ms": opt("--interval-ms", "Live refresh poll interval in milliseconds", "<n>"),
  "reconcile-interval": opt(
    "--reconcile-interval",
    "Fallback interval (sec) while event source active",
    "<sec>",
  ),
  "event-cmd": opt("--event-cmd", "NDJSON event stream command (no shell)", "<cmd>"),
  "budget-reserve": opt(
    "--budget-reserve",
    "Min hourly GitHub API budget reserve (default: 2000)",
    "<n>",
  ),
  "perf-budget-ms": opt("--perf-budget-ms", "Check duration budget in ms (default: 300000)", "<n>"),
  since: opt("--since", "Ignore runs/artifacts/merged PRs before ISO timestamp", "<iso>"),
  "events-file": opt(
    "--events-file",
    "Tail lifecycle-event JSONL onto /api/events and /api/runs",
    "<path>",
  ),
  "artifacts-dir": opt(
    "--artifacts-dir",
    "Directory of per-run transcripts and run-result JSONs",
    "<dir>",
  ),
  "hil-repo": opt("--hil-repo", "Allow HIL routes for repository (repeatable)", "<owner/repo>"),
  "hil-org": opt("--hil-org", "Allow HIL routes for discovered repos in org (repeatable)", "<org>"),
  "runner-billing": opt(
    "--runner-billing",
    "Query cached GitHub Actions /actions/runs/{id}/timing billable runner minutes ($0.00)",
  ),
  "actions-budget-usd": opt(
    "--actions-budget-usd",
    "Monthly GitHub Actions private spend budget in USD (default: 300)",
    "<usd>",
  ),
  "org-var-prefix": opt(
    "--org-var-prefix",
    "Org Actions variable prefix to track (repeatable; default: RUNNER_ROLE_, AUTOMATION_, METERED_)",
    "<prefix>",
  ),
  "failover-workflow": opt(
    "--failover-workflow",
    "Configurable workflow filename for 1-click HIL failover/rollback via POST /api/hil/dispatch",
    "<file>",
  ),
  "failover-repo": opt(
    "--failover-repo",
    "Target repository (owner/repo) for 1-click HIL failover/rollback workflow dispatch",
    "<owner/repo>",
  ),
  "failover-tier": opt(
    "--failover-tier",
    "Configurable target tier ID for 1-click HIL failover dispatch (repeatable)",
    "<tier>",
  ),
  "rollback-tier": opt(
    "--rollback-tier",
    "Configurable rollback target tier ID for 1-click HIL rollback dispatch",
    "<tier>",
  ),
  "ccar-url": opt(
    "--ccar-url",
    "Optional loopback-only URL (127.0.0.1 / ::1 / localhost) for read-only ccar /api/status card",
    "<url>",
  ),
  ...ingress.REMOTE_INGRESS_OPTION_DOCS,
  once: opt("--once", "Run one monitor cycle and exit (for serve/daemon/dashboard --serve)"),
  help: opt("-h, --help", "Show help for root or a specific command"),
  version: opt("-v, --version", "Show version"),
});

const LIVE_SCOPE_OPTIONS = [
  "config",
  "org",
  "user",
  "enterprise",
  "github-host",
  "api-version",
  "repo",
  "token-cmd",
] as const;

const LIVE_SERVER_OPTIONS = [
  ...LIVE_SCOPE_OPTIONS,
  "telemetry",
  "repos-root",
  "repo-dir",
  "stale-days",
  "host",
  "bind",
  "port",
  "title",
  "theme",
  "interval",
  "interval-ms",
  "reconcile-interval",
  "event-cmd",
  "budget-reserve",
  "perf-budget-ms",
  "since",
  "events-file",
  "artifacts-dir",
  "hil-repo",
  "hil-org",
  "runner-billing",
  "actions-budget-usd",
  "org-var-prefix",
  "failover-workflow",
  "failover-repo",
  "failover-tier",
  "rollback-tier",
  "ccar-url",
  ...ingress.REMOTE_INGRESS_OPTION_KEYS,
  "once",
] as const;

const COMMAND_SPECS: readonly CliCommandSpec[] = Object.freeze([
  {
    name: "event-bridge",
    summary: "Stream WebSocket refresh events to NDJSON stdout",
    options: ["url"],
    examples: ["automation-console event-bridge --url wss://example.org/events"],
  },
  {
    name: "status",
    summary: "Multi-repo PR readiness, next PR, and open PR counts",
    options: [...LIVE_SCOPE_OPTIONS, "snapshot", "since"],
    examples: [
      "automation-console status --org <org> --pretty",
      "automation-console status --snapshot fixtures/demo-snapshot.json --json",
    ],
  },
  {
    name: "bottlenecks",
    summary: "KPI scorecard and ranked automation bottlenecks",
    options: [
      ...LIVE_SCOPE_OPTIONS,
      "snapshot",
      "telemetry",
      "perf-budget-ms",
      "since",
      "runner-billing",
    ],
    examples: [
      "automation-console bottlenecks --snapshot fixtures/demo-snapshot.json --telemetry fixtures/demo-telemetry.jsonl --pretty",
      "automation-console bottlenecks --org <org> --perf-budget-ms 180000",
    ],
  },
  {
    name: "trace",
    summary: "Correlated W3C trace timeline query (Issue -> Lane -> PR -> Merge)",
    options: ["telemetry", "since", "trace-id", "entity-kind", "entity-id", "pr", "issue"],
    examples: [
      "automation-console trace --telemetry fixtures/demo-telemetry.jsonl --pr 104 --pretty",
      "automation-console trace --telemetry fixtures/demo-telemetry.jsonl --trace-id <32-hex>",
    ],
  },
  {
    name: "worktree-audit",
    summary: "Strictly read-only git worktree audit",
    options: ["repo-dir", "stale-days"],
    examples: [
      "automation-console worktree-audit --pretty",
      "automation-console worktree-audit --repo-dir /path/to/repo --stale-days 14",
    ],
  },
  {
    name: "dashboard",
    summary: "Render self-contained HTML dashboard (file, stdout, --demo, or --serve)",
    options: ["demo", "input", "snapshot", "output", "serve", ...LIVE_SERVER_OPTIONS],
    showEnv: true,
    examples: [
      "automation-console dashboard --serve --demo --pretty",
      "automation-console dashboard --serve --org <org> --port 8775",
      "automation-console dashboard --demo --output report.html",
    ],
  },
  {
    name: "serve",
    aliases: ["daemon"],
    summary: "Run event-driven multi-repo daemon + loopback (127.0.0.1 / ::1) Web UI",
    options: ["demo", ...LIVE_SERVER_OPTIONS],
    showEnv: true,
    examples: [
      "automation-console serve --org <org> --port 8775 --pretty",
      "automation-console serve --config monitor.json --once",
    ],
  },
]);

const ENV_HELP_BLOCK = `Environment (used when the matching option is absent; overrides --config):
  AUTOMATION_CONSOLE_ENABLED             on or off: start with live collection switched on or off
  AUTOMATION_CONSOLE_INTERVAL            Live poll interval in seconds
  AUTOMATION_CONSOLE_RECONCILE_INTERVAL  Slow fallback interval in seconds while event source active
  AUTOMATION_CONSOLE_EVENT_CMD           NDJSON event stream command (no shell)
  AUTOMATION_CONSOLE_BUDGET_RESERVE      Same as --budget-reserve
  AUTOMATION_CONSOLE_RUNNER_BILLING      on or off: query cached GitHub Actions runner minutes timing
  AUTOMATION_CONSOLE_HIL_ORG             Comma/space-separated orgs for HIL actions (when --hil-repo/--hil-org omitted)
${ingress.REMOTE_INGRESS_ENV_HELP}
Changes made in the live dashboard's collection controls are saved beside the artifact
cache and override these defaults until "Use configured defaults" is chosen.`;

function formatOptionLine(key: string): string | null {
  const doc = OPTION_DOCS[key];
  if (!doc || doc.hidden) return null;
  const label = doc.arg ? `${doc.flag} ${doc.arg}` : doc.flag;
  return `  ${label.padEnd(23)} ${doc.summary}`;
}

function formatOptionLines(keys: readonly string[]): string[] {
  return keys.map(formatOptionLine).filter((line): line is string => line !== null);
}

export function resolveCommandSpec(rawCommand: string | undefined): CliCommandSpec | null {
  if (!rawCommand) return null;
  for (const spec of COMMAND_SPECS) {
    if (spec.name === rawCommand || spec.aliases?.includes(rawCommand)) {
      return spec;
    }
  }
  return null;
}

export function renderRootHelp(): string {
  const commandLines = COMMAND_SPECS.map((spec) => {
    const label = spec.aliases?.length ? `${spec.name} | ${spec.aliases.join(" | ")}` : spec.name;
    return `  ${label.padEnd(16)} ${spec.summary}`;
  });
  return [
    "Usage: automation-console <command> [options]",
    "",
    "Commands:",
    ...commandLines,
    "",
    "Global Options:",
    ...formatOptionLines(GLOBAL_OPTION_KEYS),
    "",
    "Run `automation-console <command> --help` for command-specific options and examples.",
    "",
    ENV_HELP_BLOCK,
    "",
  ].join("\n");
}

export function renderCommandHelp(spec: CliCommandSpec): string {
  const sections: string[] = [
    `Usage: automation-console ${spec.name} [options]`,
    "",
    spec.summary,
    "",
    "Options:",
    ...formatOptionLines([...new Set([...spec.options, ...GLOBAL_OPTION_KEYS])]),
    "",
    "Examples:",
    ...spec.examples.map((ex) => `  ${ex}`),
  ];
  if (spec.showEnv) sections.push("", ENV_HELP_BLOCK);
  sections.push("");
  return sections.join("\n");
}

function collectPassedLongFlags(argv: readonly string[]): string[] {
  const passed: string[] = [];
  for (const arg of argv) {
    if (arg === "--") break;
    if (!arg.startsWith("--") || arg.length <= 2) continue;
    const eqIndex = arg.indexOf("=");
    const key = eqIndex >= 0 ? arg.slice(2, eqIndex) : arg.slice(2);
    if (key in OPTION_DOCS) passed.push(key);
  }
  return passed;
}

export function validateCommandFlags(spec: CliCommandSpec, argv: readonly string[]): void {
  const allowed = new Set<string>([...spec.options, ...GLOBAL_OPTION_KEYS]);
  for (const key of collectPassedLongFlags(argv)) {
    if (allowed.has(key)) continue;
    const validFor = COMMAND_SPECS.filter((s) => s.options.includes(key)).map((s) => s.name);
    const scopeHint = validFor.length > 0 ? ` (valid for: ${validFor.join(", ")})` : "";
    throw new RangeError(
      `Option "--${key}" is not supported by "${spec.name}"${scopeHint}. Run "automation-console ${spec.name} --help".`,
    );
  }
}
