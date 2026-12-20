/**
 * Agent-agnostic and human-friendly CLI for `automation-console`.
 * Supports schema-versioned `--json` / `--ndjson` and `--pretty` across
 * `status`, `bottlenecks`, `trace`, `worktree-audit`, `dashboard`, and `serve`/`daemon`.
 */

import process from "node:process";

import {
  loadSnapshotFile,
  parseMonitorCliArgs,
  parseRepoFlags,
  resolveCollectionConfig,
  VERSION,
} from "./cli-args.ts";
import {
  renderCommandHelp,
  renderRootHelp,
  resolveCommandSpec,
  validateCommandFlags,
} from "./cli-commands.ts";
import { runDashboardCommand } from "./cli-dashboard.ts";
import {
  parseDashboardPort,
  parseDashboardTheme,
  parsePositiveIntFlag,
} from "./cli-dashboard-input.ts";
import { startLiveMonitorServer } from "./cli-serve.ts";
import type { RepoSnapshotInput } from "./shared/types.ts";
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
}

/**
 * Execute one `automation-console` CLI invocation and return `{ exitCode, stdout, stderr, close? }`.
 */
export async function runCli(
  argv: readonly string[],
  runtime: RunCliRuntime = {},
): Promise<RunCliResult> {
  const { values, positionals } = parseMonitorCliArgs(argv);

  if (values.version) {
    return { exitCode: 0, stdout: `${VERSION}\n`, stderr: "" };
  }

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
  if (values.help) {
    return { exitCode: 0, stdout: renderCommandHelp(spec), stderr: "" };
  }
  validateCommandFlags(spec, argv);

  const pretty = Boolean(values.pretty) && !values.json;
  const ndjson = Boolean(values.ndjson);
  const observedAt = runtime.observedAt ?? new Date().toISOString();

  const fileConfig = loadMonitorConfig(values.config);
  const configuredRepos = [...fileConfig.repositories, ...parseRepoFlags(values.repo)];
  const org = values.org?.trim() || fileConfig.org;
  const registryRepo = fileConfig.registryRepo;
  const since = values.since?.trim() || fileConfig.since;
  let sinceCutoffMs: number | null = null;
  if (since !== undefined) {
    try {
      sinceCutoffMs = parseSinceCutoff(since)?.ms ?? null;
    } catch {
      throw new RangeError(`--since must be a valid ISO-8601 timestamp (got "${since}")`);
    }
  }
  const tokenCmd = values["token-cmd"]?.trim() || undefined;
  const reposRoot = values["repos-root"]?.trim() || undefined;
  const staleDays = parsePositiveIntFlag(values["stale-days"], "--stale-days");
  const perfBudgetMs = parsePositiveIntFlag(values["perf-budget-ms"], "--perf-budget-ms");
  const resolveCollection = () =>
    resolveCollectionConfig(values, runtime.env ?? process.env, fileConfig);
  const log =
    runtime.log ??
    ((line: string) => {
      process.stderr.write(`${line}\n`);
    });

  if (spec.name === "status") {
    if (values.snapshot) {
      const report = computeFleetStatus(loadSnapshotFile(values.snapshot), { observedAt });
      return { exitCode: 0, stdout: renderStatusOutput(report, { pretty, ndjson }), stderr: "" };
    }
    const daemon = createMonitorDaemon({
      repos: configuredRepos,
      ...(org ? { org } : {}),
      ...(registryRepo ? { registryRepo } : {}),
      ...(since ? { since } : {}),
      ...(tokenCmd ? { tokenCmd } : {}),
      ...(runtime.fetchImpl ? { fetchImpl: runtime.fetchImpl } : {}),
      ...(runtime.token === undefined ? {} : { token: runtime.token }),
    });
    const state = await daemon.runCycle();
    daemon.stop();
    return {
      exitCode: 0,
      stdout: renderStatusOutput(state.status, { pretty, ndjson }),
      stderr: "",
    };
  }

  if (spec.name === "bottlenecks") {
    const events = values.telemetry
      ? filterRecordsSince(
          await readJsonlRecords<Record<string, unknown>>(values.telemetry),
          sinceCutoffMs,
        )
      : [];
    let repoSnapshots: RepoSnapshotInput[] = [];
    if (values.snapshot) {
      repoSnapshots = loadSnapshotFile(values.snapshot);
    } else if (org || configuredRepos.length > 0) {
      const parsedObservedAtMs = Date.parse(observedAt);
      const daemon = createMonitorDaemon({
        repos: configuredRepos,
        ...(org ? { org } : {}),
        ...(registryRepo ? { registryRepo } : {}),
        ...(tokenCmd ? { tokenCmd } : {}),
        ...(values.telemetry ? { telemetryFile: values.telemetry } : {}),
        ...(since ? { since } : {}),
        ...(perfBudgetMs === undefined ? {} : { perfBudgetMs }),
        ...(Number.isFinite(parsedObservedAtMs) ? { nowMs: () => parsedObservedAtMs } : {}),
        ...(runtime.fetchImpl ? { fetchImpl: runtime.fetchImpl } : {}),
        ...(runtime.token === undefined ? {} : { token: runtime.token }),
      });
      const state = await daemon.runCycle();
      daemon.stop();
      return {
        exitCode: 0,
        stdout: renderBottlenecksOutput(state.bottlenecks, { pretty, ndjson }),
        stderr: "",
      };
    }
    const mainRed = computeMainRedBreakdown(events, observedAt);
    const report = analyzeBottlenecks({
      events,
      repoSnapshots,
      observedAt,
      mainRedDurationMs: mainRed.mainRedDurationMs,
      mainRedByRepo: mainRed.mainRedByRepo,
      ...(perfBudgetMs === undefined ? {} : { perfBudgetMs }),
    });
    return {
      exitCode: 0,
      stdout: renderBottlenecksOutput(report, { pretty, ndjson }),
      stderr: "",
    };
  }

  if (spec.name === "trace") {
    const records = values.telemetry
      ? filterRecordsSince(
          await readJsonlRecords<Record<string, unknown>>(values.telemetry),
          sinceCutoffMs,
        )
      : [];
    const entityKind = values.pr ? "pr" : values.issue ? "issue" : values["entity-kind"];
    const entityId = values.pr ?? values.issue ?? values["entity-id"];
    const report = queryTraces(records, {
      ...(values["trace-id"] ? { traceId: values["trace-id"] } : {}),
      ...(entityKind ? { entityKind } : {}),
      ...(entityId ? { entityId } : {}),
      observedAt,
    });
    return { exitCode: 0, stdout: renderTraceOutput(report, { pretty, ndjson }), stderr: "" };
  }

  if (spec.name === "worktree-audit") {
    const repoDir = values["repo-dir"] ?? runtime.cwd ?? process.cwd();
    const report = auditWorktrees({
      repoDir,
      ...(staleDays === undefined ? {} : { staleDays }),
      ...(runtime.runGit ? { runGit: runtime.runGit } : {}),
      observedAt,
    });
    return {
      exitCode: 0,
      stdout: renderWorktreeAuditOutput(report, { pretty, ndjson }),
      stderr: "",
    };
  }

  if (spec.name === "dashboard" || (spec.name === "serve" && values.demo)) {
    const collection = resolveCollection();
    const serveFlag = spec.name === "serve" ? true : Boolean(values.serve);
    const portRaw = spec.name === "serve" && values.port === undefined ? "0" : values.port;
    return runDashboardCommand({
      demo: Boolean(values.demo),
      ...(values.input ? { inputPath: values.input } : {}),
      ...(values.snapshot ? { snapshotPath: values.snapshot } : {}),
      ...(values.telemetry ? { telemetryPath: values.telemetry } : {}),
      ...(values.output ? { outputPath: values.output } : {}),
      serve: serveFlag,
      host: values.bind ?? values.host ?? "127.0.0.1",
      ...(portRaw === undefined ? {} : { portRaw }),
      collection,
      log,
      once: Boolean(values.once),
      pretty,
      ndjson,
      ...(values.title ? { title: values.title } : {}),
      ...(values.theme ? { themeRaw: values.theme } : {}),
      ...(perfBudgetMs === undefined ? {} : { perfBudgetMs }),
      observedAt,
      ...(org ? { org } : {}),
      ...(registryRepo ? { registryRepo } : {}),
      ...(since ? { since } : {}),
      ...(tokenCmd ? { tokenCmd } : {}),
      ...(reposRoot ? { reposRoot } : {}),
      ...(staleDays === undefined ? {} : { staleDays }),
      ...(runtime.runGit ? { runGit: runtime.runGit } : {}),
      configuredRepos,
      loadSnapshotFile,
      ...(runtime.fetchImpl ? { fetchImpl: runtime.fetchImpl } : {}),
      ...(runtime.token === undefined ? {} : { token: runtime.token }),
      ...(runtime.cacheFilePath === undefined ? {} : { cacheFilePath: runtime.cacheFilePath }),
      ...(values["events-file"] ? { lifecycleEventsPath: values["events-file"] } : {}),
      ...(values["artifacts-dir"] ? { runArtifactsDir: values["artifacts-dir"] } : {}),
      ...(values["hil-repo"] ? { hilRepos: values["hil-repo"] } : {}),
    });
  }

  const collection = resolveCollection();
  const theme = parseDashboardTheme(values.theme);
  const port = parseDashboardPort(values.port ?? "0");
  const host = values.bind ?? values.host ?? "127.0.0.1";
  const repoDir = values["repo-dir"] ?? runtime.cwd ?? process.cwd();
  return startLiveMonitorServer({
    kind: "serve",
    host,
    port,
    once: Boolean(values.once),
    pretty,
    ndjson,
    collection,
    log,
    renderOptions: {
      ...(values.title ? { title: values.title } : {}),
      ...(theme ? { theme } : {}),
    },
    configuredRepos,
    ...(org ? { org } : {}),
    ...(registryRepo ? { registryRepo } : {}),
    ...(since ? { since } : {}),
    ...(tokenCmd ? { tokenCmd } : {}),
    ...(values.telemetry ? { telemetryPath: values.telemetry } : {}),
    ...(perfBudgetMs === undefined ? {} : { perfBudgetMs }),
    ...(reposRoot ? { reposRoot } : {}),
    fallbackWorktreeRepoDir: repoDir,
    ...(staleDays === undefined ? {} : { staleDays }),
    ...(runtime.runGit ? { runGit: runtime.runGit } : {}),
    ...(runtime.fetchImpl ? { fetchImpl: runtime.fetchImpl } : {}),
    ...(runtime.token === undefined ? {} : { token: runtime.token }),
    ...(runtime.cacheFilePath === undefined ? {} : { cacheFilePath: runtime.cacheFilePath }),
    ...(values["events-file"] ? { lifecycleEventsPath: values["events-file"] } : {}),
    ...(values["artifacts-dir"] ? { runArtifactsDir: values["artifacts-dir"] } : {}),
    ...(values["hil-repo"] ? { hilRepos: values["hil-repo"] } : {}),
  });
}
