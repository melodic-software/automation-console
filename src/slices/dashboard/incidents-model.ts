import { trimTrailingSlashes } from "../../shared/guards.ts";
import type { PrTimestampInput, RepoFleetStatus } from "../../shared/types.ts";
import { pluralize, stripGraphqlNodeIds } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { attributedRepository, inScope, shortName } from "./evidence.ts";
import { formatDurationMs } from "./formatters.ts";
import {
  collectDossierIncidents,
  collectHarnessClusters,
  collectWorktreeIncidents,
  type IncidentItem,
  type IncidentKind,
} from "./incidents-local.ts";
import type { Query } from "./query.ts";
import { sanitizeExternalHref } from "./section-renderers.ts";

export type { IncidentItem };

/** Aggregate projection backing the Incidents view and rail counter. */
export interface IncidentsProjectionView {
  readonly active: readonly IncidentItem[];
  readonly recovered: readonly IncidentItem[];
  readonly counts: Readonly<
    Record<"active" | "critical" | "pr-blockers" | "local-harness" | IncidentKind, number>
  >;
  readonly repoCount: number;
}

function repoGithubUrl(repo: string, suffix = "", webBaseUrl?: string): string | null {
  if (!/^[^/\s]+\/[^/\s]+$/u.test(repo)) return null;
  const base = trimTrailingSlashes(webBaseUrl?.trim() || "https://github.com");
  return sanitizeExternalHref(`${base}/${repo}${suffix}`);
}

function indexPrRunIds(vm: Model): ReadonlyMap<string, string> {
  const index = new Map<string, string>();
  for (const trace of vm.snapshot.traces.traces) {
    for (const span of trace.spans) {
      if (!span.runId || !span.entityId) continue;
      const repo = attributedRepository(vm, trace, span);
      if (!repo) continue;
      const key = `${repo}#${span.entityId}`;
      if (!index.has(key)) index.set(key, span.runId);
    }
  }
  return index;
}

function collectMainBranchIncidents(vm: Model, q: Pick<Query, "repo">): IncidentItem[] {
  const webBase = vm.snapshot.collector?.webBaseUrl;
  const out: IncidentItem[] = [];
  for (const item of vm.snapshot.mainRedByRepo) {
    if (!inScope(q, item.repository)) continue;
    const shortRepo = shortName(vm, item.repository);
    const updatedAt = item.intervals.at(-1)?.endAt ?? vm.observedAt;
    const url = repoGithubUrl(item.repository, "/actions", webBase);
    if (item.currentlyRed) {
      out.push({
        id: `main-red:${item.repository}`,
        kind: "main-broken",
        severityRank: 0,
        repository: item.repository,
        shortRepo,
        title: `${shortRepo} default branch failing`,
        badgeLabel: "Main broken",
        badgeTone: "danger",
        summary: `Failing for ${formatDurationMs(item.durationMs)} across ${pluralize(item.intervals.length, "interval")}`,
        reasons: [
          `Main branch currently failing (${formatDurationMs(item.durationMs)} in 7d window)`,
        ],
        updatedAt,
        url,
      });
    } else if (item.durationMs > 0) {
      out.push({
        id: `main-recovered:${item.repository}`,
        kind: "recovered",
        severityRank: 4,
        repository: item.repository,
        shortRepo,
        title: `${shortRepo} default branch recovered`,
        badgeLabel: "Recovered",
        badgeTone: "ok",
        summary: `Was failing ${formatDurationMs(item.durationMs)} in last 7d (${pluralize(item.intervals.length, "interval")})`,
        reasons: ["Default branch is currently passing"],
        updatedAt,
        url,
      });
    }
  }
  return out;
}

function collectDemotionAndWipIncidents(
  repo: RepoFleetStatus,
  shortRepo: string,
  webBase: string | undefined,
): IncidentItem[] {
  const out: IncidentItem[] = (repo.unattendedMergeDemotions ?? []).map((d) => ({
    id: `post-merge:${repo.repository}#${d.number}`,
    kind: "post-merge",
    severityRank: 0,
    repository: repo.repository,
    shortRepo,
    number: d.number,
    title: d.title || `Post-merge failure on #${d.number}`,
    badgeLabel: "Post-merge failure",
    badgeTone: "danger",
    summary: `Signal: ${d.signal}`,
    reasons: [`Post-merge demotion (${d.signal})`],
    updatedAt: d.createdAt ?? repo.observedAt,
    url:
      (d.url ? sanitizeExternalHref(d.url) : null) ??
      repoGithubUrl(repo.repository, `/pull/${d.number}`, webBase),
    headSha: d.sha,
  }));
  if (repo.activeWipSlots > repo.maxConcurrent) {
    out.push({
      id: `wip-cap:${repo.repository}`,
      kind: "wip-cap",
      severityRank: 1,
      repository: repo.repository,
      shortRepo,
      title: `${shortRepo} concurrency cap exceeded`,
      badgeLabel: "WIP saturated",
      badgeTone: "warn",
      summary: `${repo.activeWipSlots} active PRs exceed limit of ${repo.maxConcurrent}`,
      reasons: [`Active non-draft PR slots (${repo.activeWipSlots}) > cap (${repo.maxConcurrent})`],
      updatedAt: repo.observedAt,
      url: repoGithubUrl(repo.repository, "/pulls", webBase),
    });
  }
  return out;
}

function classifyPrIncidentKind(
  v: RepoFleetStatus["verdicts"][number],
  isRegressed: boolean,
): "conflicts" | "ci" | null {
  if (v.status === "BLOCKED") {
    if (v.tier === "conflicts") return "conflicts";
    if (v.tier !== "threads" && v.tier !== "merge-gate") return "ci";
  }
  return isRegressed ? "ci" : null;
}

function buildPrBlockerIncident(
  v: RepoFleetStatus["verdicts"][number],
  repo: RepoFleetStatus,
  ctx: {
    readonly shortRepo: string;
    readonly webBase: string | undefined;
    readonly tsByNum: ReadonlyMap<number, PrTimestampInput>;
    readonly runIds: ReadonlyMap<string, string>;
  },
): IncidentItem | null {
  if (!v || !Number.isInteger(v.number)) return null;
  const isRegressed = repo.ciRegressions.includes(v.number);
  const kind = classifyPrIncidentKind(v, isRegressed);
  if (!kind) return null;
  const ts = ctx.tsByNum.get(v.number);
  const rawReasons = v.status === "BLOCKED" ? v.reasons : [];
  const reasons = rawReasons.map(stripGraphqlNodeIds).filter(Boolean);
  const key = `${repo.repository}#${v.number}`;
  const isConflict = kind === "conflicts";
  return {
    id: key,
    kind,
    severityRank: isRegressed ? 1 : 2,
    repository: repo.repository,
    shortRepo: ctx.shortRepo,
    number: v.number,
    title: ts?.title?.trim() || `Pull request #${v.number}`,
    badgeLabel: isConflict ? "Merge conflict" : "CI failed",
    badgeTone: "danger",
    summary:
      reasons[0] ?? (isConflict ? "Needs rebase against base branch" : "Required check failed"),
    reasons: reasons.length > 0 ? reasons : ["Check failure reported"],
    updatedAt: ts?.updatedAt ?? ts?.createdAt ?? repo.observedAt,
    url:
      (ts?.url ? sanitizeExternalHref(ts.url) : null) ??
      repoGithubUrl(repo.repository, `/pull/${v.number}`, ctx.webBase),
    headSha: v.headSha,
    runId: ctx.runIds.get(key),
  };
}

function collectRepoPrAndWipIncidents(
  vm: Model,
  repo: RepoFleetStatus,
  runIds: ReadonlyMap<string, string>,
): IncidentItem[] {
  const shortRepo = shortName(vm, repo.repository);
  const webBase = vm.snapshot.collector?.webBaseUrl;
  const out = collectDemotionAndWipIncidents(repo, shortRepo, webBase);
  const ctx = {
    shortRepo,
    webBase,
    tsByNum: new Map((repo.prTimestamps ?? []).map((t) => [t.number, t])),
    runIds,
  };
  for (const v of repo.verdicts) {
    const item = buildPrBlockerIncident(v, repo, ctx);
    if (item) out.push(item);
  }
  return out;
}

/** Build the blast-radius ordered Incidents projection for the current scope. */
export function buildIncidentsProjection(
  vm: Model,
  q: Pick<Query, "repo">,
): IncidentsProjectionView {
  const scopedRepos = vm.snapshot.status.repositories.filter((r) => inScope(q, r.repository));
  const runIds = indexPrRunIds(vm);
  const items: IncidentItem[] = [
    ...collectMainBranchIncidents(vm, q),
    ...scopedRepos.flatMap((repo) => collectRepoPrAndWipIncidents(vm, repo, runIds)),
    ...collectHarnessClusters(vm, q),
    ...collectWorktreeIncidents(vm, q),
    ...collectDossierIncidents(vm, q),
  ];
  const active = items.filter((item) => item.kind !== "recovered");
  const recovered = items.filter((item) => item.kind === "recovered");
  const countKind = (kind: IncidentKind): number =>
    items.filter((item) => item.kind === kind).length;
  const mainBroken = countKind("main-broken");
  const postMerge = countKind("post-merge");
  const wipCap = countKind("wip-cap");
  const conflicts = countKind("conflicts");
  const ci = countKind("ci");
  const harness = countKind("harness");
  const worktree = countKind("worktree");
  const dossier = countKind("dossier");
  return {
    active,
    recovered,
    counts: {
      active: active.length,
      critical: mainBroken + postMerge,
      "pr-blockers": wipCap + conflicts + ci,
      "local-harness": harness + worktree + dossier,
      "main-broken": mainBroken,
      "post-merge": postMerge,
      "wip-cap": wipCap,
      conflicts,
      ci,
      harness,
      worktree,
      dossier,
      recovered: recovered.length,
    },
    repoCount: scopedRepos.length,
  };
}

/** Count active blast-radius incidents for the Left-Rail counter badge. */
export function countActiveIncidents(vm: Model, repoFilter = ""): number {
  return buildIncidentsProjection(vm, { repo: repoFilter }).counts.active;
}
