import { trimTrailingSlashes } from "../../shared/guards.ts";
import { scopeHarnessProblemsReport } from "../../shared/harness-problems.ts";
import type { WorktreeAuditEntry } from "../../shared/types.ts";
import { pluralize, stripGraphqlNodeIds } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { inScope, shortName } from "./evidence.ts";
import type { Query } from "./query.ts";
import { sanitizeExternalHref } from "./section-renderers.ts";

/** Blast-radius category for an active or recovered incident. */
export type IncidentKind =
  | "main-broken"
  | "post-merge"
  | "wip-cap"
  | "conflicts"
  | "ci"
  | "harness"
  | "worktree"
  | "dossier"
  | "recovered";

/** Projected incident item ordered by operational blast radius. */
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

function repoGithubUrl(repo: string, suffix = "", webBaseUrl?: string): string | null {
  if (!/^[^/\s]+\/[^/\s]+$/u.test(repo)) return null;
  const base = trimTrailingSlashes(webBaseUrl?.trim() || "https://github.com");
  return sanitizeExternalHref(`${base}/${repo}${suffix}`);
}

interface HarnessCluster {
  readonly repo: string;
  readonly message: string;
  count: number;
  runs: number;
  latestAt: string;
  runId: string | undefined;
}

/** Group repeated harness-problem telemetry entries into deduplicated incident clusters. */
export function collectHarnessClusters(vm: Model, q: Pick<Query, "repo">): IncidentItem[] {
  const scoped = scopeHarnessProblemsReport(vm.snapshot.bottlenecks.harnessProblems, q.repo);
  if (scoped.entries.length === 0) return [];
  const clusters = new Map<string, HarnessCluster>();
  for (const entry of scoped.entries) {
    const msg = stripGraphqlNodeIds(entry.problems[0] ?? `${entry.stage} harness issue`).slice(
      0,
      120,
    );
    const key = `${entry.repository}\0${msg.toLowerCase()}`;
    const existing = clusters.get(key);
    if (existing) {
      existing.count += entry.count;
      existing.runs += 1;
      if (entry.recordedAt && entry.recordedAt > existing.latestAt) {
        existing.latestAt = entry.recordedAt;
        if (entry.runId) existing.runId = entry.runId;
      }
    } else {
      clusters.set(key, {
        repo: entry.repository,
        message: msg,
        count: entry.count,
        runs: 1,
        latestAt: entry.recordedAt || vm.observedAt,
        runId: entry.runId,
      });
    }
  }
  return [...clusters.values()].map((c) => {
    const isUnknown = c.repo === "unknown";
    const shortRepo = isUnknown ? "Fleet" : shortName(vm, c.repo);
    return {
      // Built from the cluster key so the ID is the same under every repository scope.
      id: `harness:${c.repo}:${c.message.toLowerCase()}`,
      kind: "harness",
      severityRank: 2,
      repository: isUnknown ? "" : c.repo,
      shortRepo,
      title: c.message,
      badgeLabel: "Harness cluster",
      badgeTone: c.runs >= 3 ? "danger" : "warn",
      summary: `${pluralize(c.count, "problem")} across ${pluralize(c.runs, "run")}`,
      reasons: [c.message],
      updatedAt: c.latestAt,
      url: isUnknown ? null : repoGithubUrl(c.repo, "/actions", vm.snapshot.collector?.webBaseUrl),
      runId: c.runId,
    };
  });
}

function resolveWorktreeLabel(entry: WorktreeAuditEntry, unchecked: boolean): string | null {
  if (entry.dirty) return "Dirty worktree";
  if (unchecked) return "Unchecked worktree";
  if (entry.locked) return "Locked worktree";
  if (entry.stale) return "Stale worktree";
  return null;
}

function buildWorktreeIncident(
  vm: Model,
  entry: WorktreeAuditEntry,
  observedAt: string,
): IncidentItem | null {
  const unchecked = typeof entry.statusChecked === "boolean" && !entry.statusChecked;
  const label = resolveWorktreeLabel(entry, unchecked);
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

/** Collect dirty, stale, locked, and unchecked local worktree incidents. */
export function collectWorktreeIncidents(vm: Model, q: Pick<Query, "repo">): IncidentItem[] {
  const wtReport = vm.snapshot.worktrees;
  if (!wtReport) return [];
  const observedAt = wtReport.observedAt || vm.observedAt;
  const out = wtReport.entries.flatMap((entry) => {
    if (q.repo && entry.repository && entry.repository !== q.repo) return [];
    const item = buildWorktreeIncident(vm, entry, observedAt);
    return item ? [item] : [];
  });
  const uncheckedCount = wtReport.uncheckedCount ?? 0;
  if (uncheckedCount > 0 && !q.repo) {
    out.push({
      id: "worktree:unchecked-cap",
      kind: "worktree",
      severityRank: 3,
      repository: "",
      shortRepo: "local",
      title: pluralize(uncheckedCount, "unchecked local worktree"),
      badgeLabel: "Unchecked worktrees",
      badgeTone: "warn",
      summary: `Git status scan cap skipped ${pluralize(uncheckedCount, "worktree")}`,
      reasons: ["Per-repository worktree audit cap reached"],
      updatedAt: observedAt,
      url: null,
    });
  }
  return out;
}

/** Collect orphaned dossier branch incidents with no linked pull request. */
export function collectDossierIncidents(vm: Model, q: Pick<Query, "repo">): IncidentItem[] {
  const webBase = vm.snapshot.collector?.webBaseUrl;
  return vm.snapshot.status.repositories
    .filter((repo) => inScope(q, repo.repository))
    .flatMap((repo) => {
      const shortRepo = shortName(vm, repo.repository);
      return (repo.workStatusIssues ?? [])
        .filter((issue) => Boolean(issue.dossierBranch) && issue.linkedPrNumber === undefined)
        .map((issue) => ({
          id: `dossier:${repo.repository}#${issue.number}`,
          kind: "dossier" as const,
          severityRank: 3,
          repository: repo.repository,
          shortRepo,
          number: issue.number,
          title: `Orphaned dossier branch: ${issue.dossierBranch}`,
          badgeLabel: "Orphaned dossier",
          badgeTone: "warn" as const,
          summary: `Issue #${issue.number} has no linked pull request`,
          reasons: [`Dossier branch ${issue.dossierBranch} has no active pull request`],
          updatedAt: issue.updatedAt ?? repo.observedAt,
          url:
            (issue.url ? sanitizeExternalHref(issue.url) : null) ??
            repoGithubUrl(repo.repository, `/issues/${issue.number}`, webBase),
        }));
    });
}
