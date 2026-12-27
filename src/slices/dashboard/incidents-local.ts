import {
  isCountWithoutTextProblemEntry,
  scopeHarnessProblemsReport,
} from "../../shared/harness-problems.ts";
import type { WorktreeAuditEntry } from "../../shared/types.ts";
import { pluralize, stripGraphqlNodeIds } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { repoGithubUrl, shortName } from "./evidence.ts";
import type { Query } from "./query.ts";
import { fnv1a32 } from "./svg-charts.ts";

export type IncidentKind =
  | "main-broken"
  | "post-merge"
  | "wip-cap"
  | "conflicts"
  | "ci"
  | "harness"
  | "worktree"
  | "recovered";

export interface IncidentItem {
  readonly id: string;
  readonly kind: IncidentKind;
  readonly severityRank: number;
  readonly repository: string;
  readonly shortRepo: string;
  readonly number?: number | undefined;
  readonly title: string;
  readonly badgeLabel: string;
  readonly badgeTone: "ok" | "warn" | "danger" | "info" | "neutral";
  readonly summary: string;
  readonly reasons: readonly string[];
  readonly updatedAt: string;
  readonly url: string | null;
  readonly headSha?: string | undefined;
  readonly runId?: string | undefined;
}

interface HarnessCluster {
  readonly repo: string;
  readonly message: string;
  readonly contractViolation: boolean;
  count: number;
  readonly runKeys: Set<string>;
  latestAt: string;
  runId: string | undefined;
}

function upsertHarnessCluster(
  clusters: Map<string, HarnessCluster>,
  input: {
    readonly repo: string;
    readonly message: string;
    readonly countDelta: number;
    readonly runKey: string;
    readonly recordedAt: string;
    readonly runId: string | undefined;
    readonly contractViolation: boolean;
  },
): void {
  const key = `${input.repo}\0${input.message.toLowerCase()}`;
  const existing = clusters.get(key);
  if (existing) {
    existing.count += input.countDelta;
    existing.runKeys.add(input.runKey);
    if (input.recordedAt > existing.latestAt) {
      existing.latestAt = input.recordedAt;
      if (input.runId) existing.runId = input.runId;
    }
    return;
  }
  clusters.set(key, {
    repo: input.repo,
    message: input.message,
    contractViolation: input.contractViolation,
    count: input.countDelta,
    runKeys: new Set([input.runKey]),
    latestAt: input.recordedAt,
    runId: input.runId,
  });
}

function formatClusterRepoMeta(
  vm: Model,
  repo: string,
): {
  readonly repository: string;
  readonly shortRepo: string;
  readonly url: string | null;
} {
  if (repo === "unknown") return { repository: "", shortRepo: "Fleet", url: null };
  if (repo === "local-sidecar") return { repository: "", shortRepo: "Local sidecar", url: null };
  return {
    repository: repo,
    shortRepo: shortName(vm, repo),
    url: repoGithubUrl(repo, "/actions", vm.snapshot.collector?.webBaseUrl),
  };
}

function buildHarnessClusterIncident(vm: Model, key: string, c: HarnessCluster): IncidentItem {
  const repoMeta = formatClusterRepoMeta(vm, c.repo);
  const runs = c.runKeys.size;
  const summary = c.contractViolation
    ? `${pluralize(c.count, "problem")} counted without text across ${pluralize(runs, "run")}`
    : `${pluralize(c.count, "problem")} across ${pluralize(runs, "run")}`;
  return {
    id: `harness:${c.repo}:${fnv1a32(key).toString(16).padStart(8, "0")}`,
    kind: "harness",
    severityRank: 2,
    repository: repoMeta.repository,
    shortRepo: repoMeta.shortRepo,
    title: c.message,
    badgeLabel: c.contractViolation ? "Contract violation" : "Harness cluster",
    badgeTone: c.contractViolation || runs >= 3 ? "danger" : "warn",
    summary,
    reasons: [c.message],
    updatedAt: c.latestAt,
    url: repoMeta.url,
    runId: c.runId,
  };
}

export function collectHarnessClusters(vm: Model, q: Pick<Query, "repo">): IncidentItem[] {
  const scoped = scopeHarnessProblemsReport(vm.snapshot.bottlenecks.harnessProblems, q.repo);
  if (scoped.entries.length === 0) return [];
  const clusters = new Map<string, HarnessCluster>();
  scoped.entries.forEach((entry, idx) => {
    const runKey = entry.runId ? `${entry.repository}\0${entry.runId}` : `anon\0${idx}`;
    const recordedAt = entry.recordedAt || vm.observedAt;
    if (isCountWithoutTextProblemEntry(entry)) {
      const msg = `${entry.stage}: telemetry contract violation (count reported without problem text)`;
      upsertHarnessCluster(clusters, {
        repo: entry.repository,
        message: msg.slice(0, 120),
        countDelta: entry.count,
        runKey,
        recordedAt,
        runId: entry.runId,
        contractViolation: true,
      });
      return;
    }
    for (const rawProblem of entry.problems) {
      const msg = stripGraphqlNodeIds(rawProblem).slice(0, 120);
      if (!msg) continue;
      upsertHarnessCluster(clusters, {
        repo: entry.repository,
        message: msg,
        countDelta: 1,
        runKey,
        recordedAt,
        runId: entry.runId,
        contractViolation: false,
      });
    }
  });
  return [...clusters.entries()].map(([key, c]) => buildHarnessClusterIncident(vm, key, c));
}

function isUncheckedWorktree(entry: WorktreeAuditEntry): boolean {
  return typeof entry.statusChecked === "boolean" && !entry.statusChecked;
}

function resolveWorktreeLabel(entry: WorktreeAuditEntry): string | null {
  if (entry.dirty) return "Dirty worktree";
  if (isUncheckedWorktree(entry)) return "Unchecked worktree";
  if (entry.locked) return "Locked worktree";
  if (entry.stale) return "Stale worktree";
  return null;
}

function buildWorktreeIncident(
  vm: Model,
  entry: WorktreeAuditEntry,
  observedAt: string,
): IncidentItem | null {
  const label = resolveWorktreeLabel(entry);
  if (!label) return null;
  const repo = entry.repository ?? "";
  return {
    id: `worktree:${entry.path}`,
    kind: "worktree",
    severityRank: entry.dirty ? 2 : 3,
    repository: repo,
    shortRepo: repo ? shortName(vm, repo) : "local",
    title: entry.branch || entry.path.split("/").at(-1) || entry.path,
    badgeLabel: label,
    badgeTone: entry.dirty ? "danger" : "warn",
    summary: entry.reasons.join(" · ") || entry.path,
    reasons: entry.reasons.length > 0 ? entry.reasons : [entry.path],
    updatedAt: observedAt,
    url: repo ? repoGithubUrl(repo, "", vm.snapshot.collector?.webBaseUrl) : null,
    headSha: entry.headSha,
  };
}

export function collectWorktreeIncidents(vm: Model, q: Pick<Query, "repo">): IncidentItem[] {
  const wtReport = vm.snapshot.worktrees;
  if (!wtReport) return [];
  const observedAt = wtReport.observedAt || vm.observedAt;
  let listedUnchecked = 0;
  const out = wtReport.entries.flatMap((entry) => {
    if (q.repo && entry.repository && entry.repository !== q.repo) return [];
    const item = buildWorktreeIncident(vm, entry, observedAt);
    if (item && isUncheckedWorktree(entry)) listedUnchecked += 1;
    return item ? [item] : [];
  });
  const remainingUnchecked = Math.max(0, (wtReport.uncheckedCount ?? 0) - listedUnchecked);
  if (remainingUnchecked > 0 && !q.repo) {
    out.push({
      id: "worktree:unchecked-cap",
      kind: "worktree",
      severityRank: 3,
      repository: "",
      shortRepo: "local",
      title: pluralize(remainingUnchecked, "unchecked local worktree"),
      badgeLabel: "Unchecked worktrees",
      badgeTone: "warn",
      summary: `Status scan cap skipped ${pluralize(remainingUnchecked, "worktree")}`,
      reasons: ["Per-repository worktree audit cap reached"],
      updatedAt: observedAt,
      url: null,
    });
  }
  return out;
}
