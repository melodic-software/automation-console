import { DISABLED_EVENT_SOURCE, type EventSourceStatus } from "../../shared/collection-status.ts";
import { isCollectorInitializing } from "../dashboard/index.ts";
import type { DashboardSnapshot } from "./render-cache.ts";

type HealthPillarState = "healthy" | "degraded" | "failing" | "unconfigured";

interface HealthPillarStatus {
  readonly state: HealthPillarState;
  readonly detail: string;
}

interface HealthPillarsReport {
  readonly collector: HealthPillarStatus;
  readonly apiBudget: HealthPillarStatus;
  readonly mainBranches: HealthPillarStatus;
  readonly localHost: HealthPillarStatus;
  readonly credentials: HealthPillarStatus;
}

export interface HealthEvaluation {
  readonly eventSource: EventSourceStatus;
  readonly ok: boolean;
  readonly status: "healthy" | "degraded" | "failing";
  readonly pillars: HealthPillarsReport;
}

function pillar(state: HealthPillarState, detail: string): HealthPillarStatus {
  return Object.freeze({ state, detail });
}

const API_BUDGET_DEGRADED_RATIO = 0.25;
const UNAUTHENTICATED_TOKEN_SOURCES = new Set(["", "none", "missing", "unauthenticated"]);

function evaluateCollectorPillar(snap: DashboardSnapshot): HealthPillarStatus {
  const collector = snap.collector;
  if (!collector) {
    return pillar("unconfigured", "Static snapshot (no live collector)");
  }
  const collection = collector.collection;
  if (collection?.state === "paused") {
    return pillar("degraded", collection.message || "Collection paused");
  }
  if (collection?.state === "budget-reserve") {
    return pillar("degraded", collection.message || "Paused by API budget reserve");
  }
  const errors = collector.errors ?? [];
  const fatalError = errors.find((e) => Boolean(e.fatal));
  if (fatalError) {
    return pillar("failing", fatalError.message || "Collector cycle failed");
  }
  if (isCollectorInitializing(collector)) {
    return errors.length > 0
      ? pillar("failing", errors[0]?.message || "Initial collection cycle failed")
      : pillar("healthy", "Initializing first collection cycle");
  }
  const active = evaluateActiveCollectorRepos(snap, collector, errors);
  const state = collector.eventSource?.state;
  if (active.state === "healthy" && (state === "error" || state === "reconnecting")) {
    return pillar("degraded", `Event source ${state}. Polling continues.`);
  }
  return active;
}

function evaluateActiveCollectorRepos(
  snap: DashboardSnapshot,
  collector: NonNullable<DashboardSnapshot["collector"]>,
  errors: readonly { readonly repository: string; readonly message: string }[],
): HealthPillarStatus {
  const repos = snap.status.repositories;
  const staleCount = repos.filter((r) => Boolean(r.stale)).length;
  const gapCount = repos.filter((r) => (r.gaps?.length ?? 0) > 0).length;
  const allStale = repos.length > 0 && staleCount === repos.length;
  const emptyWithErrors = repos.length === 0 && errors.length > 0;
  if (allStale || emptyWithErrors) {
    return pillar("failing", errors[0]?.message || `All ${repos.length} repositories stale`);
  }
  if (errors.length > 0 || staleCount > 0 || gapCount > 0) {
    return pillar(
      "degraded",
      `${errors.length} error(s), ${staleCount} stale, ${gapCount} repo(s) with gaps`,
    );
  }
  return pillar("healthy", `Cycle #${collector.cycleCount ?? 0} complete`);
}

function evaluateApiBudgetPillar(snap: DashboardSnapshot): HealthPillarStatus {
  const budget = snap.budget;
  const reserveActive = snap.collector?.collection?.state === "budget-reserve";
  if (!budget || budget.limit === null || budget.remaining === null || budget.limit <= 0) {
    return reserveActive
      ? pillar("degraded", "GitHub API budget reserve active")
      : pillar("unconfigured", "No rate-limit telemetry recorded");
  }
  const ratio = budget.remaining / budget.limit;
  const pct = Math.round(ratio * 100);
  if (budget.remaining <= 0) {
    return pillar("failing", `0 / ${budget.limit} requests remaining`);
  }
  return pillar(
    reserveActive || ratio < API_BUDGET_DEGRADED_RATIO ? "degraded" : "healthy",
    `${budget.remaining} / ${budget.limit} requests remaining (${pct}%)`,
  );
}

function evaluateMainBranchesPillar(snap: DashboardSnapshot): HealthPillarStatus {
  const mainRedByRepo = snap.mainRedByRepo ?? snap.bottlenecks.mainRedByRepo ?? [];
  const incompleteRepos = snap.bottlenecks.mainRedIncompleteRepos ?? [];
  const repoCount = snap.status.summary.repoCount;
  if (repoCount === 0 && mainRedByRepo.length === 0 && incompleteRepos.length === 0) {
    return pillar("unconfigured", "No monitored repositories");
  }
  const currentlyRed = mainRedByRepo.filter((r) => Boolean(r.currentlyRed));
  if (currentlyRed.length > 0) {
    const names = currentlyRed
      .slice(0, 3)
      .map((r) => r.repository)
      .join(", ");
    return pillar("failing", `${currentlyRed.length} repo(s) currently red on main: ${names}`);
  }
  if (incompleteRepos.length > 0 || mainRedByRepo.some((r) => r.durationMs > 0)) {
    return pillar(
      "degraded",
      incompleteRepos.length > 0
        ? `${incompleteRepos.length} repo(s) with incomplete main CI history`
        : `${mainRedByRepo.length} repo(s) rolling off recent red main`,
    );
  }
  return pillar("healthy", `All ${repoCount} repo(s) green on main`);
}

function readCollectedWorktrees(snap: DashboardSnapshot) {
  const desc = Object.getOwnPropertyDescriptor(snap, "worktrees");
  if (!desc || typeof desc.get === "function") return null;
  return (desc.value as DashboardSnapshot["worktrees"]) ?? null;
}

function evaluateLocalHostPillar(snap: DashboardSnapshot): HealthPillarStatus {
  const wt = readCollectedWorktrees(snap);
  if (!wt) {
    return pillar("unconfigured", "Local worktree audit not configured");
  }
  const unchecked = wt.uncheckedCount ?? 0;
  if (wt.dirtyCount > 0 || wt.staleCount > 0 || wt.lockedCount > 0 || unchecked > 0) {
    return pillar(
      "degraded",
      `${wt.totalWorktrees} worktree(s): ${wt.dirtyCount} dirty, ${wt.staleCount} stale, ${wt.lockedCount} locked, ${unchecked} unchecked`,
    );
  }
  return pillar("healthy", `${wt.totalWorktrees} clean worktree(s)`);
}

function evaluateCcarCredentials(
  ccar: NonNullable<DashboardSnapshot["ccarHealth"]>,
): HealthPillarStatus {
  if (!ccar.available) {
    return pillar("failing", ccar.error || "Credential health endpoint unavailable");
  }
  const criticalAlerts = ccar.alerts.filter((a) => a.level === "critical" || a.level === "error");
  if (ccar.refreshErrors.length > 0 || criticalAlerts.length > 0) {
    return pillar(
      "failing",
      `${ccar.refreshErrors.length} refresh error(s), ${criticalAlerts.length} critical alert(s)`,
    );
  }
  if (ccar.stale.length > 0 || ccar.alerts.length > 0 || ccar.diagnosticsErrorCount > 0) {
    return pillar("degraded", `${ccar.stale.length} stale, ${ccar.alerts.length} alert(s)`);
  }
  return pillar("healthy", `${ccar.activeLanes.length} active credential lane(s)`);
}

function evaluateCredentialsPillar(snap: DashboardSnapshot): HealthPillarStatus {
  if (snap.ccarHealth) return evaluateCcarCredentials(snap.ccarHealth);
  if (!snap.collector) {
    return pillar("unconfigured", "No credential telemetry configured");
  }
  const src = snap.collector.tokenSource?.trim().toLowerCase() ?? "";
  if (src === "token-cmd-failed") {
    return pillar("failing", "Explicit --token-cmd failed to produce a valid token");
  }
  if (UNAUTHENTICATED_TOKEN_SOURCES.has(src)) {
    return pillar("degraded", "No GitHub token configured (unauthenticated)");
  }
  return pillar("healthy", `GitHub token via ${snap.collector.tokenSource}`);
}

export function evaluateHealthReport(snap: DashboardSnapshot): HealthEvaluation {
  const pillars: HealthPillarsReport = Object.freeze({
    collector: evaluateCollectorPillar(snap),
    apiBudget: evaluateApiBudgetPillar(snap),
    mainBranches: evaluateMainBranchesPillar(snap),
    localHost: evaluateLocalHostPillar(snap),
    credentials: evaluateCredentialsPillar(snap),
  });
  const states = Object.values(pillars).map((p) => p.state);
  const status = states.includes("failing")
    ? "failing"
    : states.includes("degraded")
      ? "degraded"
      : "healthy";
  const ok =
    pillars.collector.state !== "failing" &&
    pillars.apiBudget.state !== "failing" &&
    pillars.credentials.state !== "failing";
  return Object.freeze({
    ok,
    status,
    pillars,
    eventSource: snap.collector?.eventSource ?? DISABLED_EVENT_SOURCE,
  });
}
