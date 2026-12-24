import { ownValue } from "../../shared/guards.ts";
import type { PrTimestampInput, RepoFleetStatus } from "../../shared/types.ts";
import { pluralize, stripGraphqlNodeIds } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { indexPrRunIds, inScope, isDraftPr, repoGithubUrl, shortName } from "./evidence.ts";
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

const INCIDENT_FACET_GROUPS = {
  critical: ["main-broken", "post-merge"],
  "pr-blockers": ["wip-cap", "conflicts", "ci"],
  "local-harness": ["harness", "worktree", "dossier"],
} as const satisfies Readonly<Record<string, readonly IncidentKind[]>>;

export interface IncidentsProjectionView {
  readonly active: readonly IncidentItem[];
  readonly recovered: readonly IncidentItem[];
  readonly counts: Readonly<
    Record<"active" | keyof typeof INCIDENT_FACET_GROUPS | IncidentKind, number>
  >;
  readonly repoCount: number;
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
      sanitizeExternalHref(d.url) ?? repoGithubUrl(repo.repository, `/issues/${d.number}`, webBase),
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
    readonly draftNumbers: ReadonlySet<number> | undefined;
  },
): IncidentItem | null {
  if (!v || !Number.isInteger(v.number) || isDraftPr(v, ctx.draftNumbers)) return null;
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
      sanitizeExternalHref(ts?.url) ??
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
    draftNumbers: repo.draftPrNumbers ? new Set(repo.draftPrNumbers) : undefined,
  };
  for (const v of repo.verdicts) {
    const item = buildPrBlockerIncident(v, repo, ctx);
    if (item) out.push(item);
  }
  return out;
}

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
  const countKinds = (...kinds: readonly IncidentKind[]): number =>
    items.filter((item) => kinds.includes(item.kind)).length;
  return {
    active,
    recovered,
    counts: {
      active: active.length,
      critical: countKinds(...INCIDENT_FACET_GROUPS.critical),
      "pr-blockers": countKinds(...INCIDENT_FACET_GROUPS["pr-blockers"]),
      "local-harness": countKinds(...INCIDENT_FACET_GROUPS["local-harness"]),
      "main-broken": countKinds("main-broken"),
      "post-merge": countKinds("post-merge"),
      "wip-cap": countKinds("wip-cap"),
      conflicts: countKinds("conflicts"),
      ci: countKinds("ci"),
      harness: countKinds("harness"),
      worktree: countKinds("worktree"),
      dossier: countKinds("dossier"),
      recovered: recovered.length,
    },
    repoCount: scopedRepos.length,
  };
}

export function selectIncidentPool(
  proj: IncidentsProjectionView,
  facet: string,
): readonly IncidentItem[] {
  if (facet === "active") return proj.active;
  if (facet === "recovered") return proj.recovered;
  const kinds: readonly string[] = ownValue<readonly string[]>(INCIDENT_FACET_GROUPS, facet) ?? [
    facet,
  ];
  return proj.active.filter((item) => kinds.includes(item.kind));
}

export function countActiveIncidents(vm: Model, repoFilter = ""): number {
  return buildIncidentsProjection(vm, { repo: repoFilter }).counts.active;
}
