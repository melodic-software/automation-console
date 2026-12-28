import process from "node:process";

import {
  collectUniqueStrings,
  extractScopeOptions,
  hasAnyLiveScopeTarget,
  type parseMonitorCliArgs,
  parsePositiveNumberFlag,
  parseRepoFlags,
  resolveCollectionConfig,
  resolveRunnerBillingFlag,
} from "./cli-args.ts";
import { type RunDashboardCliOptions, runDashboardCommand } from "./cli-dashboard.ts";
import {
  analyzeOfflineEvents,
  parseDashboardPort,
  parseDashboardTheme,
  parsePositiveIntFlag,
  readTelemetrySince,
} from "./cli-dashboard-input.ts";
import { resolveCliInvocation } from "./cli-preflight.ts";
import { resolveRemoteIngressOptions } from "./cli-remote-ingress.ts";
import {
  type CliCommandResult,
  okResult,
  resolveCliCachePath,
  type StartLiveMonitorServerOptions,
  startLiveMonitorServer,
} from "./cli-serve.ts";
import { loadSnapshotFile } from "./cli-snapshot-file.ts";
import { compactObject, describeEmptyPath } from "./shared/guards.ts";
import type { MonitoredRepoConfig, RepoSnapshotInput } from "./shared/types.ts";
import { renderBottlenecksOutput } from "./slices/bottlenecks/index.ts";
import {
  createMonitorDaemon,
  EVENT_TOKEN_ENV,
  loadMonitorConfig,
  parseSinceCutoff,
  startWebSocketEventBridge,
  validateLoopbackCcarUrl,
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

export type RunCliResult = CliCommandResult;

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
  readonly eventCmd: string | undefined;
  readonly reposRoot: string | undefined;
  readonly staleDays: number | undefined;
  readonly perfBudgetMs: number | undefined;
  readonly collectRunnerBilling: boolean;
  readonly actionsMonthlyBudgetUsd: number | undefined;
  readonly orgVariablePrefixes: readonly string[] | undefined;
  readonly failoverWorkflow: string | undefined;
  readonly failoverRepository: string | undefined;
  readonly failoverTargetTiers: readonly string[] | undefined;
  readonly failoverRollbackTier: string | undefined;
  readonly ccarUrl: string | undefined;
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

function resolveObservabilityCliOptions(
  values: ParsedCliValues,
  fileConfig: ReturnType<typeof loadMonitorConfig>,
) {
  return {
    actionsMonthlyBudgetUsd:
      parsePositiveNumberFlag(values["actions-budget-usd"], "--actions-budget-usd") ??
      fileConfig.actionsMonthlyBudgetUsd,
    orgVariablePrefixes: values["org-var-prefix"]?.length
      ? collectUniqueStrings(values["org-var-prefix"])
      : fileConfig.orgVariablePrefixes,
    failoverWorkflow: values["failover-workflow"]?.trim() || fileConfig.failoverWorkflow,
    failoverRepository: values["failover-repo"]?.trim() || fileConfig.failoverRepository,
    failoverTargetTiers: values["failover-tier"]?.length
      ? collectUniqueStrings(values["failover-tier"])
      : fileConfig.failoverTargetTiers,
    failoverRollbackTier: values["rollback-tier"]?.trim() || fileConfig.failoverRollbackTier,
    ccarUrl: values["ccar-url"]?.trim()
      ? validateLoopbackCcarUrl(values["ccar-url"])
      : fileConfig.ccarUrl,
  };
}

function refuseEmptyInputPaths(values: ParsedCliValues): void {
  for (const name of ["snapshot", "telemetry"] as const) {
    if (values[name]?.trim() === "") throw new RangeError(describeEmptyPath(`--${name}`));
  }
}

function buildCliContext(values: ParsedCliValues, runtime: RunCliRuntime): CliExecutionContext {
  refuseEmptyInputPaths(values);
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
    eventCmd:
      values["event-cmd"]?.trim() ||
      (runtime.env ?? process.env).AUTOMATION_CONSOLE_EVENT_CMD?.trim() ||
      undefined,
    reposRoot: values["repos-root"]?.trim() || undefined,
    staleDays: parsePositiveIntFlag(values["stale-days"], "--stale-days"),
    perfBudgetMs: parsePositiveIntFlag(values["perf-budget-ms"], "--perf-budget-ms"),
    collectRunnerBilling: resolveRunnerBillingFlag(
      values["runner-billing"],
      runtime.env ?? process.env,
      fileConfig.collectRunnerBilling,
    ),
    ...resolveObservabilityCliOptions(values, fileConfig),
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
      eventCmd: ctx.eventCmd,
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
    return okResult(renderStatusOutput(report, { pretty: ctx.pretty, ndjson: ctx.ndjson }));
  }
  const daemon = createMonitorDaemon({
    ...buildBaseDaemonOptions(ctx),
    enableLiveTelemetry: false,
    enableWorktreeAudit: false,
  });
  const state = await daemon.runCycle();
  daemon.stop();
  return okResult(renderStatusOutput(state.status, { pretty: ctx.pretty, ndjson: ctx.ndjson }));
}

async function runBottlenecksSubcommand(ctx: CliExecutionContext): Promise<RunCliResult> {
  const events = await readTelemetrySince(ctx.values.telemetry, ctx.sinceCutoffMs);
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
    return okResult(
      renderBottlenecksOutput(state.bottlenecks, {
        pretty: ctx.pretty,
        ndjson: ctx.ndjson,
      }),
    );
  }
  const { bottlenecks } = analyzeOfflineEvents({
    events,
    repoSnapshots,
    observedAt: ctx.observedAt,
    perfBudgetMs: ctx.perfBudgetMs,
    githubHost: ctx.githubHost,
  });
  return okResult(renderBottlenecksOutput(bottlenecks, { pretty: ctx.pretty, ndjson: ctx.ndjson }));
}

async function runTraceSubcommand(ctx: CliExecutionContext): Promise<RunCliResult> {
  const records = await readTelemetrySince(ctx.values.telemetry, ctx.sinceCutoffMs);
  const entityKind = ctx.values.pr ? "pr" : ctx.values.issue ? "issue" : ctx.values["entity-kind"];
  const entityId = ctx.values.pr || ctx.values.issue || ctx.values["entity-id"];
  const report = queryTraces(records, {
    ...compactObject({
      traceId: ctx.values["trace-id"] || undefined,
      entityKind: entityKind || undefined,
      entityId: entityId || undefined,
    }),
    observedAt: ctx.observedAt,
  });
  return okResult(renderTraceOutput(report, { pretty: ctx.pretty, ndjson: ctx.ndjson }));
}

function runWorktreeAuditSubcommand(ctx: CliExecutionContext): RunCliResult {
  const repoDir = ctx.values["repo-dir"] ?? ctx.runtime.cwd ?? process.cwd();
  const report = auditWorktrees({
    repoDir,
    ...compactObject({ staleDays: ctx.staleDays, runGit: ctx.runtime.runGit }),
    observedAt: ctx.observedAt,
  });
  return okResult(renderWorktreeAuditOutput(report, { pretty: ctx.pretty, ndjson: ctx.ndjson }));
}

function buildLiveServerSharedOptions(ctx: CliExecutionContext) {
  return {
    ...extractScopeOptions(ctx),
    ...compactObject({
      since: ctx.since,
      tokenCmd: ctx.tokenCmd,
      eventCmd: ctx.eventCmd,
      telemetryPath: ctx.values.telemetry || undefined,
      perfBudgetMs: ctx.perfBudgetMs,
      reposRoot: ctx.reposRoot,
      staleDays: ctx.staleDays,
      runGit: ctx.runtime.runGit,
      fetchImpl: ctx.runtime.fetchImpl,
      token: ctx.runtime.token,
      collectRunnerBilling: ctx.collectRunnerBilling || undefined,
      actionsMonthlyBudgetUsd: ctx.actionsMonthlyBudgetUsd,
      orgVariablePrefixes: ctx.orgVariablePrefixes,
      failoverWorkflow: ctx.failoverWorkflow,
      failoverRepository: ctx.failoverRepository,
      failoverTargetTiers: ctx.failoverTargetTiers,
      failoverRollbackTier: ctx.failoverRollbackTier,
      ccarUrl: ctx.ccarUrl,
      cacheFilePath: ctx.runtime.cacheFilePath,
      lifecycleEventsPath: ctx.values["events-file"] || undefined,
      runArtifactsDir: ctx.values["artifacts-dir"] || undefined,
      hilRepos: ctx.values["hil-repo"],
      hilOrgs: ctx.values["hil-org"],
      remoteIngress: resolveRemoteIngressOptions(ctx.values, ctx.runtime.env ?? process.env),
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

export async function runCli(
  argv: readonly string[],
  runtime: RunCliRuntime = {},
): Promise<RunCliResult> {
  const invocation = resolveCliInvocation(argv);
  if ("result" in invocation) return invocation.result;
  const { values, spec } = invocation;

  if (spec.name === "event-bridge") {
    const stop = startWebSocketEventBridge({
      url: values.url ?? "",
      token: (runtime.env ?? process.env)[EVENT_TOKEN_ENV],
      write: (line) => process.stdout.write(line),
    });
    return { ...okResult(""), close: async () => stop() };
  }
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
