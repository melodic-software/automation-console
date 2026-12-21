/**
 * Agent-agnostic and human-friendly CLI for `automation-console`.
 * Supports schema-versioned `--json` / `--ndjson` and `--pretty` across
 * `status`, `bottlenecks`, `trace`, `worktree-audit`, `dashboard`, and `serve`/`daemon`.
 */

import process from "node:process";

import {
  collectUniqueStrings,
  extractScopeOptions,
  hasAnyLiveScopeTarget,
  loadSnapshotFile,
  parseMonitorCliArgs,
  parseRepoFlags,
  resolveCollectionConfig,
  resolveRunnerBillingFlag,
  VERSION,
} from "./cli-args.ts";
import {
  renderCommandHelp,
  renderRootHelp,
  resolveCommandSpec,
  validateCommandFlags,
} from "./cli-commands.ts";
import { type RunDashboardCliOptions, runDashboardCommand } from "./cli-dashboard.ts";
import {
  parseDashboardPort,
  parseDashboardTheme,
  parsePositiveIntFlag,
} from "./cli-dashboard-input.ts";
import {
  resolveCliCachePath,
  type StartLiveMonitorServerOptions,
  startLiveMonitorServer,
} from "./cli-serve.ts";
import { compactObject } from "./shared/guards.ts";
import type { MonitoredRepoConfig, RepoSnapshotInput } from "./shared/types.ts";
import { analyzeBottlenecks, renderBottlenecksOutput } from "./slices/bottlenecks/index.ts";
import {
  computeMainRedBreakdown,
  createMonitorDaemon,
  filterRecordsSince,
  loadMonitorConfig,
  parseSinceCutoff,
  readJsonlRecords,
} from "./slices/daemon/index.ts";
import { computeFleetStatus, renderStatusOutput } from "./slices/status/index.ts";
import { queryTraces, renderTraceOutput } from "./slices/trace/index.ts";
import { auditWorktrees, renderWorktreeAuditOutput } from "./slices/worktree-audit/index.ts";

export interface RunCliRuntime {
  readonly cwd?: string;
  readonly fetchImpl?: typeof fetch;
  readonly token?: string | null;
  readonly runGit?: (cwd: string, args: readonly string[]) => string;
  readonly observedAt?: string;
  readonly cacheFilePath?: string | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly log?: (line: string) => void;
}

export interface RunCliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly close?: () => Promise<void>;
  readonly triggerCycle?: () => void;
}

type ParsedCliValues = ReturnType<typeof parseMonitorCliArgs>["values"];

interface CliExecutionContext {
  readonly values: ParsedCliValues;
  readonly runtime: RunCliRuntime;
  readonly pretty: boolean;
  readonly ndjson: boolean;
  readonly observedAt: string;
  readonly configuredRepos: readonly MonitoredRepoConfig[];
  readonly org: string | undefined;
  readonly orgs: readonly string[];
  readonly users: readonly string[];
  readonly enterprises: readonly string[];
  readonly githubHost: string | undefined;
  readonly apiVersion: string | undefined;
  readonly registryRepo: string | undefined;
  readonly registryReposByOwner: Readonly<Record<string, string>> | undefined;
  readonly since: string | undefined;
  readonly sinceCutoffMs: number | null;
  readonly tokenCmd: string | undefined;
  readonly reposRoot: string | undefined;
  readonly staleDays: number | undefined;
  readonly perfBudgetMs: number | undefined;
  readonly collectRunnerBilling: boolean;
  readonly resolveCollection: () => ReturnType<typeof resolveCollectionConfig>;
  readonly log: (line: string) => void;
}

function parseSinceOrThrow(since: string | undefined): number | null {
  if (since === undefined) return null;
  try {
    return parseSinceCutoff(since)?.ms ?? null;
  } catch {
    throw new RangeError(`--since must be a valid ISO-8601 timestamp (got "${since}")`);
  }
}

function buildCliContext(values: ParsedCliValues, runtime: RunCliRuntime): CliExecutionContext {
  const fileConfig = loadMonitorConfig(values.config);
  const since = values.since?.trim() || fileConfig.since;
  const orgs = collectUniqueStrings(values.org, fileConfig.org, fileConfig.orgs);
  const users = collectUniqueStrings(values.user, fileConfig.user, fileConfig.users);
  const enterprises = collectUniqueStrings(
    values.enterprise,
    fileConfig.enterprise,
    fileConfig.enterprises,
  );
  const log =
    runtime.log ??
    ((line: string) => {
      process.stderr.write(`${line}\n`);
    });
  return {
    values,
    runtime,
    pretty: Boolean(values.pretty) && !values.json,
    ndjson: Boolean(values.ndjson),
    observedAt: runtime.observedAt ?? new Date().toISOString(),
    configuredRepos: [...fileConfig.repositories, ...parseRepoFlags(values.repo)],
    org: orgs.length === 1 && users.length === 0 && enterprises.length === 0 ? orgs[0] : undefined,
    orgs,
    users,
    enterprises,
    githubHost: values["github-host"]?.trim() || fileConfig.githubHost,
    apiVersion: values["api-version"]?.trim() || fileConfig.apiVersion,
    registryRepo: fileConfig.registryRepo,
    registryReposByOwner: fileConfig.registryReposByOwner,
    since,
    sinceCutoffMs: parseSinceOrThrow(since),
    tokenCmd: values["token-cmd"]?.trim() || undefined,
    reposRoot: values["repos-root"]?.trim() || undefined,
    staleDays: parsePositiveIntFlag(values["stale-days"], "--stale-days"),
    perfBudgetMs: parsePositiveIntFlag(values["perf-budget-ms"], "--perf-budget-ms"),
    collectRunnerBilling: resolveRunnerBillingFlag(
      values["runner-billing"],
      runtime.env ?? process.env,
      fileConfig.collectRunnerBilling,
    ),
    resolveCollection: () =>
      resolveCollectionConfig(values, runtime.env ?? process.env, fileConfig),
    log,
  };
}

function buildBaseDaemonOptions(
  ctx: CliExecutionContext,
): Parameters<typeof createMonitorDaemon>[0] {
  return {
    repos: ctx.configuredRepos,
    cacheFilePath: resolveCliCachePath(ctx.runtime),
    ...extractScopeOptions(ctx),
    ...compactObject({
      since: ctx.since,
      tokenCmd: ctx.tokenCmd,
      fetchImpl: ctx.runtime.fetchImpl,
      token: ctx.runtime.token,
      collectRunnerBilling: ctx.collectRunnerBilling || undefined,
    }),
  };
}

async function runStatusSubcommand(ctx: CliExecutionContext): Promise<RunCliResult> {
  if (ctx.values.snapshot) {
    const report = computeFleetStatus(loadSnapshotFile(ctx.values.snapshot), {
      observedAt: ctx.observedAt,
    });
    return {
      exitCode: 0,
      stdout: renderStatusOutput(report, { pretty: ctx.pretty, ndjson: ctx.ndjson }),
      stderr: "",
    };
  }
  const daemon = createMonitorDaemon({
    ...buildBaseDaemonOptions(ctx),
    enableLiveTelemetry: false,
    enableWorktreeAudit: false,
  });
  const state = await daemon.runCycle();
  daemon.stop();
  return {
    exitCode: 0,
    stdout: renderStatusOutput(state.status, { pretty: ctx.pretty, ndjson: ctx.ndjson }),
    stderr: "",
  };
}

async function runBottlenecksSubcommand(ctx: CliExecutionContext): Promise<RunCliResult> {
  const events = ctx.values.telemetry
    ? filterRecordsSince(
        await readJsonlRecords<Record<string, unknown>>(ctx.values.telemetry),
        ctx.sinceCutoffMs,
      )
    : [];
  let repoSnapshots: RepoSnapshotInput[] = [];
  if (ctx.values.snapshot) {
    repoSnapshots = loadSnapshotFile(ctx.values.snapshot);
  } else if (hasAnyLiveScopeTarget(ctx)) {
    const parsedObservedAtMs = Date.parse(ctx.observedAt);
    const daemon = createMonitorDaemon({
      ...buildBaseDaemonOptions(ctx),
      enableWorktreeAudit: false,
      ...compactObject({
        telemetryFile: ctx.values.telemetry || undefined,
        perfBudgetMs: ctx.perfBudgetMs,
        nowMs: Number.isFinite(parsedObservedAtMs) ? () => parsedObservedAtMs : undefined,
      }),
    });
    const state = await daemon.runCycle();
    daemon.stop();
    return {
      exitCode: 0,
      stdout: renderBottlenecksOutput(state.bottlenecks, {
        pretty: ctx.pretty,
        ndjson: ctx.ndjson,
      }),
      stderr: "",
    };
  }
  const mainRed = computeMainRedBreakdown(events, ctx.observedAt);
  const report = analyzeBottlenecks({
    events,
    repoSnapshots,
    observedAt: ctx.observedAt,
    mainRedDurationMs: mainRed.mainRedDurationMs,
    mainRedByRepo: mainRed.mainRedByRepo,
    ...compactObject({ perfBudgetMs: ctx.perfBudgetMs }),
  });
  return {
    exitCode: 0,
    stdout: renderBottlenecksOutput(report, { pretty: ctx.pretty, ndjson: ctx.ndjson }),
    stderr: "",
  };
}

async function runTraceSubcommand(ctx: CliExecutionContext): Promise<RunCliResult> {
  const records = ctx.values.telemetry
    ? filterRecordsSince(
        await readJsonlRecords<Record<string, unknown>>(ctx.values.telemetry),
        ctx.sinceCutoffMs,
      )
    : [];
  const entityKind = ctx.values.pr ? "pr" : ctx.values.issue ? "issue" : ctx.values["entity-kind"];
  const entityId = ctx.values.pr ?? ctx.values.issue ?? ctx.values["entity-id"];
  const report = queryTraces(records, {
    ...compactObject({
      traceId: ctx.values["trace-id"] || undefined,
      entityKind: entityKind || undefined,
      entityId: entityId || undefined,
    }),
    observedAt: ctx.observedAt,
  });
  return {
    exitCode: 0,
    stdout: renderTraceOutput(report, { pretty: ctx.pretty, ndjson: ctx.ndjson }),
    stderr: "",
  };
}

function runWorktreeAuditSubcommand(ctx: CliExecutionContext): RunCliResult {
  const repoDir = ctx.values["repo-dir"] ?? ctx.runtime.cwd ?? process.cwd();
  const report = auditWorktrees({
    repoDir,
    ...compactObject({ staleDays: ctx.staleDays, runGit: ctx.runtime.runGit }),
    observedAt: ctx.observedAt,
  });
  return {
    exitCode: 0,
    stdout: renderWorktreeAuditOutput(report, { pretty: ctx.pretty, ndjson: ctx.ndjson }),
    stderr: "",
  };
}

function buildLiveServerSharedOptions(ctx: CliExecutionContext) {
  return {
    ...extractScopeOptions(ctx),
    ...compactObject({
      since: ctx.since,
      tokenCmd: ctx.tokenCmd,
      telemetryPath: ctx.values.telemetry || undefined,
      perfBudgetMs: ctx.perfBudgetMs,
      reposRoot: ctx.reposRoot,
      staleDays: ctx.staleDays,
      runGit: ctx.runtime.runGit,
      fetchImpl: ctx.runtime.fetchImpl,
      token: ctx.runtime.token,
      collectRunnerBilling: ctx.collectRunnerBilling || undefined,
      cacheFilePath: ctx.runtime.cacheFilePath,
      lifecycleEventsPath: ctx.values["events-file"] || undefined,
      runArtifactsDir: ctx.values["artifacts-dir"] || undefined,
      hilRepos: ctx.values["hil-repo"],
    }),
  };
}

function runDashboardSubcommand(
  ctx: CliExecutionContext,
  fromServeDemo: boolean,
): Promise<RunCliResult> {
  const portRaw = fromServeDemo && ctx.values.port === undefined ? "0" : ctx.values.port;
  const opts: RunDashboardCliOptions = {
    demo: Boolean(ctx.values.demo),
    serve: fromServeDemo || Boolean(ctx.values.serve),
    host: ctx.values.bind ?? ctx.values.host ?? "127.0.0.1",
    collection: ctx.resolveCollection(),
    log: ctx.log,
    once: Boolean(ctx.values.once),
    pretty: ctx.pretty,
    ndjson: ctx.ndjson,
    observedAt: ctx.observedAt,
    configuredRepos: ctx.configuredRepos,
    loadSnapshotFile,
    ...buildLiveServerSharedOptions(ctx),
    ...compactObject({
      inputPath: ctx.values.input || undefined,
      snapshotPath: ctx.values.snapshot || undefined,
      outputPath: ctx.values.output || undefined,
      portRaw,
      title: ctx.values.title || undefined,
      themeRaw: ctx.values.theme || undefined,
      repoDir: ctx.values["repo-dir"]?.trim() || undefined,
    }),
  };
  return runDashboardCommand(opts);
}

function runServeSubcommand(ctx: CliExecutionContext): Promise<RunCliResult> {
  const theme = parseDashboardTheme(ctx.values.theme);
  const opts: StartLiveMonitorServerOptions = {
    kind: "serve",
    host: ctx.values.bind ?? ctx.values.host ?? "127.0.0.1",
    port: parseDashboardPort(ctx.values.port ?? "0"),
    once: Boolean(ctx.values.once),
    pretty: ctx.pretty,
    ndjson: ctx.ndjson,
    collection: ctx.resolveCollection(),
    log: ctx.log,
    renderOptions: compactObject({ title: ctx.values.title || undefined, theme }),
    configuredRepos: ctx.configuredRepos,
    fallbackWorktreeRepoDir: ctx.values["repo-dir"] ?? ctx.runtime.cwd ?? process.cwd(),
    ...buildLiveServerSharedOptions(ctx),
  };
  return startLiveMonitorServer(opts);
}

/**
 * Execute one `automation-console` CLI invocation and return `{ exitCode, stdout, stderr, close? }`.
 */
export async function runCli(
  argv: readonly string[],
  runtime: RunCliRuntime = {},
): Promise<RunCliResult> {
  const { values, positionals } = parseMonitorCliArgs(argv);
  if (values.version) return { exitCode: 0, stdout: `${VERSION}\n`, stderr: "" };

  const command = positionals[0];
  if (!command) {
    const help = renderRootHelp();
    return values.help
      ? { exitCode: 0, stdout: help, stderr: "" }
      : { exitCode: 2, stdout: "", stderr: help };
  }

  const spec = resolveCommandSpec(command);
  if (!spec) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: `Unknown command: ${command}\n\n${renderRootHelp()}`,
    };
  }
  if (values.help) return { exitCode: 0, stdout: renderCommandHelp(spec), stderr: "" };
  validateCommandFlags(spec, argv);

  const ctx = buildCliContext(values, runtime);
  if (spec.name === "status") return runStatusSubcommand(ctx);
  if (spec.name === "bottlenecks") return runBottlenecksSubcommand(ctx);
  if (spec.name === "trace") return runTraceSubcommand(ctx);
  if (spec.name === "worktree-audit") return runWorktreeAuditSubcommand(ctx);
  if (spec.name === "dashboard" || (spec.name === "serve" && values.demo)) {
    return runDashboardSubcommand(ctx, spec.name === "serve");
  }
  return runServeSubcommand(ctx);
}
