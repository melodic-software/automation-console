/**
 * Pure live validation and collector health check builder for the dashboard slice.
 * Zero I/O. Surfaces auth source, discovery status, rate-limit budget, cycle health,
 * `automation.json` convention validity, and PR staleness checks.
 */

import { pluralize } from "./copy-vocabulary.ts";
import {
  formatDurationMs,
  formatPercent,
  type MetricTone,
  type NormalizedDashboardSnapshot,
  type ValidationCheckItem,
} from "./formatters.ts";

const PR_AGE_WARN_MS = 86_400_000;
const PR_AGE_FAIL_MS = 259_200_000;

function checkTone(status: ValidationCheckItem["status"]): MetricTone {
  if (status === "pass") return "ok";
  if (status === "warn") return "warn";
  if (status === "fail") return "danger";
  return "neutral";
}

function makeCheck(
  id: string,
  label: string,
  status: ValidationCheckItem["status"],
  value: string,
  detail: string,
): ValidationCheckItem {
  return Object.freeze({ id, label, status, tone: checkTone(status), value, detail });
}

function buildAuthCheck(snapshot: NormalizedDashboardSnapshot): ValidationCheckItem {
  const tokenSource = snapshot.collector?.tokenSource ?? null;
  if (tokenSource === null) {
    return makeCheck(
      "auth-token",
      "GitHub Auth",
      "info",
      "offline",
      "Static snapshot input (no live API polling)",
    );
  }
  if (tokenSource === "token-cmd-failed") {
    return makeCheck(
      "auth-token",
      "GitHub Auth",
      "fail",
      "token-cmd-failed",
      "Explicit --token-cmd failed to produce a valid token",
    );
  }
  if (tokenSource === "unauthenticated") {
    return makeCheck(
      "auth-token",
      "GitHub Auth",
      "warn",
      "unauthenticated",
      "Unauthenticated mode (60 req/hr limit); configure --token-cmd or GH_TOKEN",
    );
  }
  return makeCheck(
    "auth-token",
    "GitHub Auth",
    "pass",
    tokenSource,
    "Authentication available through the configured provider",
  );
}

function buildDiscoveryCheck(
  snapshot: NormalizedDashboardSnapshot,
  isInitializing: boolean,
): ValidationCheckItem {
  const { status, collector, repoConventions } = snapshot;
  const orgLabel = collector?.org
    ? `org:${collector.org}`
    : (collector?.discoveryMode ?? "offline");
  const withConfig = repoConventions.filter((c) => c.hasAutomationConfig).length;
  const discoveryStatus: ValidationCheckItem["status"] =
    status.summary.repoCount > 0 ? "pass" : "info";
  const detail =
    withConfig > 0
      ? `${pluralize(withConfig, "repo")} with automation.json conventions loaded`
      : status.summary.repoCount > 0
        ? "Repositories monitored (no automation.json conventions attached)"
        : isInitializing
          ? "Initializing cycle #1... discovering monitored repositories"
          : "No repositories discovered or configured yet";
  return makeCheck(
    "repo-discovery",
    "Repo Discovery",
    discoveryStatus,
    `${status.summary.repoCount} repos (${orgLabel})`,
    detail,
  );
}

function buildRateCheck(snapshot: NormalizedDashboardSnapshot): ValidationCheckItem {
  const budget = snapshot.budget;
  if (!budget) {
    return makeCheck(
      "rate-limit",
      "Rate-Limit Budget",
      "info",
      "offline",
      "No live GitHub API budget telemetry attached",
    );
  }
  if (budget.limit !== null && budget.limit > 0 && budget.remaining !== null) {
    const headroom = Math.max(0, Math.min(1, budget.remaining / budget.limit));
    const totalCalls = budget.requestsSent + budget.notModifiedHits;
    const cacheRate = totalCalls > 0 ? budget.notModifiedHits / totalCalls : 0;
    const rateStatus: ValidationCheckItem["status"] =
      headroom < 0.15 ? "fail" : headroom < 0.35 ? "warn" : "pass";
    return makeCheck(
      "rate-limit",
      "Rate-Limit Budget",
      rateStatus,
      `${budget.remaining}/${budget.limit} (${formatPercent(headroom)})`,
      `ETag 304 hit rate ${formatPercent(cacheRate)} (${budget.notModifiedHits}/${totalCalls} calls), reset ${budget.resetAtIso ?? "n/a"}`,
    );
  }
  return makeCheck(
    "rate-limit",
    "Rate-Limit Budget",
    "info",
    `${budget.requestsSent} reqs / ${budget.notModifiedHits} 304s`,
    "Live client active; awaiting x-ratelimit headers from GitHub API",
  );
}

function buildCollectorCheck(
  snapshot: NormalizedDashboardSnapshot,
  isInitializing: boolean,
): ValidationCheckItem {
  const collector = snapshot.collector;
  const errorCount = collector?.errors.length ?? 0;
  const cycleCount = collector?.cycleCount ?? 0;
  if (errorCount > 0) {
    const detail =
      collector?.errors
        .slice(0, 2)
        .map((e) => `${e.repository}: ${e.message}`)
        .join("; ") ?? "Cycle error";
    return makeCheck(
      "collector-health",
      "Collector Cycle",
      "fail",
      pluralize(errorCount, "error"),
      detail,
    );
  }
  if (cycleCount > 0) {
    const detail = collector?.pollIntervalMs
      ? `Polling every ${Math.round(collector.pollIntervalMs / 1000)}s with zero errors`
      : "Zero collector errors";
    return makeCheck("collector-health", "Collector Cycle", "pass", `cycle #${cycleCount}`, detail);
  }
  if (isInitializing) {
    return makeCheck(
      "collector-health",
      "Collector Cycle",
      "info",
      "Initializing cycle #1...",
      "First collection in progress. Waiting for first cycle.",
    );
  }
  return makeCheck(
    "collector-health",
    "Collector Cycle",
    "info",
    "static",
    "Rendered from static input snapshot",
  );
}

function buildConfigCheck(snapshot: NormalizedDashboardSnapshot): ValidationCheckItem {
  const conventions = snapshot.repoConventions;
  if (conventions.length === 0) {
    return makeCheck(
      "config-conventions",
      "automation.json Schema",
      "info",
      "No data yet",
      "No repository convention files inspected yet",
    );
  }
  const withConfig = conventions.filter((c) => c.hasAutomationConfig).length;
  if (withConfig === 0) {
    return makeCheck(
      "config-conventions",
      "automation.json Schema",
      "info",
      `0/${conventions.length} configured`,
      "No automation.json files present in monitored repositories",
    );
  }
  const invalidCount = conventions.filter((c) => c.hasAutomationConfig && !c.configValid).length;
  const validCount = withConfig - invalidCount;
  if (invalidCount > 0) {
    return makeCheck(
      "config-conventions",
      "automation.json Schema",
      "warn",
      `${validCount}/${withConfig} valid`,
      `${pluralize(invalidCount, "invalid config")} loaded via lenient fallback`,
    );
  }
  return makeCheck(
    "config-conventions",
    "automation.json Schema",
    "pass",
    `${validCount}/${withConfig} valid`,
    `All ${pluralize(validCount, "discovered automation.json config")} passed schema validation`,
  );
}

function computeOldestPrStats(snapshot: NormalizedDashboardSnapshot): {
  readonly oldestAgeMs: number | null;
  readonly totalStalePrs: number;
} {
  let oldestAgeMs: number | null = null;
  let totalStalePrs = 0;
  for (const repo of snapshot.status.repositories) {
    if (typeof repo.oldestPrAgeMs === "number" && Number.isFinite(repo.oldestPrAgeMs)) {
      oldestAgeMs =
        oldestAgeMs === null ? repo.oldestPrAgeMs : Math.max(oldestAgeMs, repo.oldestPrAgeMs);
    }
    totalStalePrs += repo.stalePrCount ?? 0;
  }
  return { oldestAgeMs, totalStalePrs };
}

function buildPrAgeCheck(snapshot: NormalizedDashboardSnapshot): ValidationCheckItem {
  const { oldestAgeMs, totalStalePrs } = computeOldestPrStats(snapshot);
  const totalPrs = snapshot.status.summary.totalPrs;
  if (oldestAgeMs === null) {
    return makeCheck(
      "pr-age",
      "Open PR Age",
      totalPrs === 0 ? "pass" : "info",
      totalPrs === 0 ? "0 open PRs" : "No timestamps",
      totalPrs === 0 ? "No aging pull requests in queue" : "PR timestamps not attached to snapshot",
    );
  }
  if (oldestAgeMs >= PR_AGE_FAIL_MS) {
    return makeCheck(
      "pr-age",
      "Open PR Age",
      "fail",
      `oldest ${formatDurationMs(oldestAgeMs)}`,
      `${pluralize(totalStalePrs, "stale PR")} open over 24h (critical threshold 72h exceeded)`,
    );
  }
  if (oldestAgeMs >= PR_AGE_WARN_MS) {
    return makeCheck(
      "pr-age",
      "Open PR Age",
      "warn",
      `oldest ${formatDurationMs(oldestAgeMs)}`,
      `${pluralize(totalStalePrs, "stale PR")} open over 24h`,
    );
  }
  return makeCheck(
    "pr-age",
    "Open PR Age",
    "pass",
    `oldest ${formatDurationMs(oldestAgeMs)}`,
    `All ${pluralize(totalPrs, "open PR")} within 24h age threshold`,
  );
}

function buildTelemetryCheck(snapshot: NormalizedDashboardSnapshot): ValidationCheckItem {
  const totalSpans = snapshot.traces.traces.reduce((sum, tr) => sum + tr.spans.length, 0);
  const totalRuns = snapshot.bottlenecks.kpiRollup.workflowSkipRepeat.totalRuns;
  const totalMerges = snapshot.bottlenecks.kpiRollup.autonomousMerge.totalMerges;
  if (totalSpans > 0) {
    return makeCheck(
      "telemetry-freshness",
      "Telemetry coverage",
      "pass",
      `${snapshot.traces.traces.length} traces / ${totalSpans} spans`,
      `${totalRuns} workflow runs, ${totalMerges} merged PRs tracked`,
    );
  }
  if (totalRuns > 0 || totalMerges > 0) {
    return makeCheck(
      "telemetry-freshness",
      "Telemetry coverage",
      "pass",
      `${totalRuns} runs / ${totalMerges} merges`,
      "KPI telemetry available (0 correlated trace spans yet)",
    );
  }
  return makeCheck(
    "telemetry-freshness",
    "Telemetry coverage",
    "info",
    "No spans yet",
    "Awaiting workflow runs, OTel artifacts, or --telemetry JSONL",
  );
}

function buildDemotionCheck(snapshot: NormalizedDashboardSnapshot): ValidationCheckItem {
  const { status, collector } = snapshot;
  const errorCount = collector?.errors.length ?? 0;
  const demotedRepos = status.repositories.filter(
    (repo) => (repo.unattendedMergeDemotions?.length ?? 0) > 0,
  );
  const hasIssueGap = status.repositories.some(
    (r) => r.stale || r.gaps?.some((g) => g.source === "Issues"),
  );
  if (demotedRepos.length === 0 && (errorCount > 0 || hasIssueGap)) {
    return makeCheck(
      "unattended-merge",
      "Unattended Merge",
      "info",
      "Unknown",
      "Issue coverage is incomplete",
    );
  }
  if (status.summary.repoCount === 0) {
    return makeCheck(
      "unattended-merge",
      "Unattended Merge",
      "info",
      "No repos",
      "No monitored repositories attached yet",
    );
  }
  if (demotedRepos.length > 0) {
    const summary = demotedRepos
      .slice(0, 3)
      .map(
        (r) =>
          `${r.repository} (${(r.unattendedMergeDemotions ?? [])
            .slice(0, 3)
            .map((d) => `#${d.number}`)
            .join(", ")})`,
      )
      .join("; ");
    return makeCheck(
      "unattended-merge",
      "Unattended Merge",
      "warn",
      `${pluralize(demotedRepos.length, "repo")} demoted`,
      summary,
    );
  }
  return makeCheck(
    "unattended-merge",
    "Unattended Merge",
    "pass",
    "No demotions observed",
    `0 open demotion records across ${pluralize(status.summary.repoCount, "repo")}`,
  );
}

export function buildValidationChecks(
  snapshot: NormalizedDashboardSnapshot,
): readonly ValidationCheckItem[] {
  const collector = snapshot.collector;
  const isInitializing =
    collector !== null &&
    collector.discoveryMode !== "offline" &&
    (collector.cycleCount ?? 0) === 0;

  return Object.freeze([
    buildAuthCheck(snapshot),
    buildDiscoveryCheck(snapshot, isInitializing),
    buildRateCheck(snapshot),
    buildCollectorCheck(snapshot, isInitializing),
    buildConfigCheck(snapshot),
    buildDemotionCheck(snapshot),
    buildPrAgeCheck(snapshot),
    buildTelemetryCheck(snapshot),
  ]);
}
