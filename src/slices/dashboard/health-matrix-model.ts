import { ownValue } from "../../shared/guards.ts";
import type { RepoFleetStatus } from "../../shared/types.ts";
import { pluralize } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { shortName } from "./evidence.ts";

export interface HealthMatrixRow {
  readonly repo: RepoFleetStatus;
  readonly shortRepo: string;
  readonly mainRed: boolean;
  readonly mainBlindSpot: boolean;
  readonly issuesBlindSpot: boolean;
  readonly overCap: boolean;
  readonly healthBucket: "attention" | "degraded" | "healthy";
  readonly healthRank: number;
  readonly note: string;
}

function buildHealthNote(flags: {
  readonly mainRed: boolean;
  readonly demotions: number;
  readonly blockedPrs: number;
  readonly overCap: boolean;
  readonly blindSpot: boolean;
  readonly stalePrs: number;
}): string {
  if (flags.mainRed) return "Main branch failing";
  if (flags.demotions > 0) return pluralize(flags.demotions, "post-merge failure");
  if (flags.blockedPrs > 0) return pluralize(flags.blockedPrs, "blocked PR");
  if (flags.overCap) return "Over concurrency cap";
  if (flags.blindSpot) return "Partial coverage";
  if (flags.stalePrs > 0) return pluralize(flags.stalePrs, "aging PR");
  return "Normal";
}

function countNonDraftBlockedPrs(r: RepoFleetStatus): number {
  const draftNums = r.draftPrNumbers ? new Set(r.draftPrNumbers) : null;
  let draftBlocked = 0;
  for (const v of r.verdicts) {
    if (v.status !== "BLOCKED") continue;
    const isDraft =
      draftNums?.has(v.number) ??
      (typeof v.isDraft === "boolean"
        ? v.isDraft
        : v.tier.toLowerCase().includes("draft") ||
          v.reasons.some((msg) => /\bdraft\b/iu.test(msg)));
    if (isDraft) draftBlocked += 1;
  }
  return Math.max(0, r.blockedCount - draftBlocked);
}

function resolveHealthState(
  mainRed: boolean,
  isAttention: boolean,
  isDegraded: boolean,
): { readonly bucket: HealthMatrixRow["healthBucket"]; readonly rank: number } {
  if (mainRed) return { bucket: "attention", rank: 0 };
  if (isAttention) return { bucket: "attention", rank: 1 };
  if (isDegraded) return { bucket: "degraded", rank: 2 };
  return { bucket: "healthy", rank: 3 };
}

export function classifyHealthMatrixRow(
  vm: Model,
  r: RepoFleetStatus,
  redRepos: ReadonlySet<string>,
  incompleteMain: ReadonlySet<string>,
): HealthMatrixRow {
  const mainRed = redRepos.has(r.repository);
  const mainBlindSpot = r.stale || incompleteMain.has(r.repository);
  const issuesBlindSpot = r.stale || Boolean(r.gaps?.some((g) => g.source === "Issues"));
  const overCap = r.activeWipSlots > r.maxConcurrent;
  const demotions = r.unattendedMergeDemotions?.length ?? 0;
  const stalePrs = r.stalePrCount ?? 0;
  const blockedPrs = countNonDraftBlockedPrs(r);
  const isAttention = mainRed || demotions > 0 || blockedPrs > 0;
  const isDegraded = overCap || mainBlindSpot || issuesBlindSpot || stalePrs > 0;
  const state = resolveHealthState(mainRed, isAttention, isDegraded);
  return {
    repo: r,
    shortRepo: shortName(vm, r.repository),
    mainRed,
    mainBlindSpot,
    issuesBlindSpot,
    overCap,
    healthBucket: state.bucket,
    healthRank: state.rank,
    note: buildHealthNote({
      mainRed,
      demotions,
      blockedPrs,
      overCap,
      blindSpot: mainBlindSpot || issuesBlindSpot,
      stalePrs,
    }),
  };
}

function wipRatio(row: HealthMatrixRow): number {
  return row.repo.activeWipSlots / Math.max(1, row.repo.maxConcurrent);
}

const MATRIX_COMPARATORS: Readonly<
  Record<string, (a: HealthMatrixRow, b: HealthMatrixRow) => number>
> = Object.freeze({
  "repo-asc": (a, b) => a.shortRepo.localeCompare(b.shortRepo),
  "repo-desc": (a, b) => b.shortRepo.localeCompare(a.shortRepo),
  "prs-desc": (a, b) => b.repo.prCount - a.repo.prCount || a.shortRepo.localeCompare(b.shortRepo),
  "prs-asc": (a, b) => a.repo.prCount - b.repo.prCount || a.shortRepo.localeCompare(b.shortRepo),
  "blocked-desc": (a, b) =>
    b.repo.blockedCount - a.repo.blockedCount || a.shortRepo.localeCompare(b.shortRepo),
  "blocked-asc": (a, b) =>
    a.repo.blockedCount - b.repo.blockedCount || a.shortRepo.localeCompare(b.shortRepo),
  "wip-desc": (a, b) => wipRatio(b) - wipRatio(a) || a.shortRepo.localeCompare(b.shortRepo),
  "wip-asc": (a, b) => wipRatio(a) - wipRatio(b) || a.shortRepo.localeCompare(b.shortRepo),
  "oldest-desc": (a, b) => (b.repo.oldestPrAgeMs ?? 0) - (a.repo.oldestPrAgeMs ?? 0),
  "oldest-asc": (a, b) => (a.repo.oldestPrAgeMs ?? 0) - (b.repo.oldestPrAgeMs ?? 0),
  "health-asc": (a, b) => b.healthRank - a.healthRank || a.shortRepo.localeCompare(b.shortRepo),
});

export function compareHealthMatrixRows(
  a: HealthMatrixRow,
  b: HealthMatrixRow,
  sort: string,
): number {
  const cmp = ownValue(MATRIX_COMPARATORS, sort);
  if (cmp) return cmp(a, b);
  return (
    a.healthRank - b.healthRank ||
    b.repo.prCount - a.repo.prCount ||
    a.shortRepo.localeCompare(b.shortRepo)
  );
}

export function matchesHealthMatrixFilter(
  row: HealthMatrixRow,
  facet: string,
  search: string,
): boolean {
  if (facet === "attention" && row.healthBucket !== "attention") return false;
  if (facet === "degraded" && row.healthBucket !== "degraded") return false;
  if (facet === "healthy" && row.healthBucket !== "healthy") return false;
  if ((facet === "has-prs" || facet === "Open PRs") && row.repo.prCount <= 0) return false;
  if (!search) return true;
  const hay = `${row.repo.repository} ${row.shortRepo} ${row.note}`.toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/u)
    .filter(Boolean)
    .every((tok) => hay.includes(tok));
}
