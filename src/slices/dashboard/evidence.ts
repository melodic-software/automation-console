import { trimTrailingSlashes } from "../../shared/guards.ts";
import type {
  CorrelatedTraceTimeline,
  LocalCapacitySnapshot,
  RepoFleetStatus,
  TraceSpanNode,
} from "../../shared/types.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import type { Query } from "./query.ts";
import { sanitizeExternalHref } from "./section-renderers.ts";

export function attributedRepository(
  vm: Model,
  t: CorrelatedTraceTimeline,
  s: TraceSpanNode,
): string | undefined {
  if (typeof s.repository === "string" && s.repository.trim() !== "") {
    return s.repository.trim();
  }
  if (s.entityKind === "repo" && s.entityId) return s.entityId;
  if (t.entityKind === "repo" && t.entityId) return t.entityId;
  return vm.snapshot.status.repositories.find((r) => s.name.endsWith(`(${r.repository})`))
    ?.repository;
}

const spansByRepository = new WeakMap<
  Model["snapshot"],
  ReadonlyMap<string, readonly TraceSpanNode[]>
>();

function indexSpansByRepository(vm: Model): ReadonlyMap<string, readonly TraceSpanNode[]> {
  const index = new Map<string, TraceSpanNode[]>();
  for (const trace of vm.snapshot.traces.traces) {
    for (const span of trace.spans) {
      const repo = attributedRepository(vm, trace, span);
      if (repo === undefined) continue;
      const spans = index.get(repo);
      if (spans) spans.push(span);
      else index.set(repo, [span]);
    }
  }
  return index;
}

export function repositorySpans(vm: Model, repo: string): readonly TraceSpanNode[] {
  let index = spansByRepository.get(vm.snapshot);
  if (!index) {
    index = indexSpansByRepository(vm);
    spansByRepository.set(vm.snapshot, index);
  }
  return index.get(repo) ?? [];
}

export function sortedRepositoryNames(vm: Model): string[] {
  return vm.snapshot.status.repositories
    .map((r) => r.repository)
    .sort((a, b) => a.localeCompare(b));
}

export function inScope(q: Pick<Query, "repo">, repo?: string): boolean {
  return !q.repo || repo === q.repo;
}

export function hasRedMain(vm: Model, q: Pick<Query, "repo">): boolean {
  return vm.snapshot.mainRedByRepo.some((r) => r.currentlyRed && inScope(q, r.repository));
}

export function shortName(vm: Model, repo: string): string {
  const leaf = repo.split("/").at(-1) ?? repo;
  return vm.snapshot.status.repositories.some(
    (r) => r.repository !== repo && r.repository.endsWith(`/${leaf}`),
  )
    ? repo
    : leaf;
}

export function repoGithubUrl(repo: string, suffix = "", webBaseUrl?: string): string | null {
  if (!/^[^/\s]+\/[^/\s]+$/u.test(repo)) return null;
  const base = trimTrailingSlashes(webBaseUrl?.trim() || "https://github.com");
  return sanitizeExternalHref(`${base}/${repo}${suffix}`);
}

function recordNewestRunId(
  best: Map<string, { readonly runId: string; readonly recordedAt: string }>,
  key: string,
  runId: string,
  recordedAt: string,
): void {
  const prev = best.get(key);
  if (!prev || recordedAt > prev.recordedAt) best.set(key, { runId, recordedAt });
}

const prRunIdsBySnapshot = new WeakMap<Model["snapshot"], ReadonlyMap<string, string>>();

export function indexPrRunIds(vm: Model): ReadonlyMap<string, string> {
  const cached = prRunIdsBySnapshot.get(vm.snapshot);
  if (cached) return cached;
  const best = new Map<string, { readonly runId: string; readonly recordedAt: string }>();
  for (const trace of vm.snapshot.traces.traces) {
    for (const span of trace.spans) {
      if (!span.runId || !span.entityId) continue;
      const repo = attributedRepository(vm, trace, span);
      if (!repo) continue;
      recordNewestRunId(best, `${repo}#${span.entityId}`, span.runId, span.recordedAt ?? "");
    }
  }
  const index = new Map<string, string>();
  for (const [k, v] of best) index.set(k, v.runId);
  prRunIdsBySnapshot.set(vm.snapshot, index);
  return index;
}

export function isDraftPr(
  v: RepoFleetStatus["verdicts"][number],
  draftNumbers?: ReadonlySet<number>,
): boolean {
  if (draftNumbers) return draftNumbers.has(v.number);
  if (v.status === "READY") return false;
  if (typeof v.isDraft === "boolean") return v.isDraft;
  if (v.status !== "BLOCKED") return false;
  return v.tier.toLowerCase().includes("draft") || v.reasons.some((r) => /\bdraft\b/iu.test(r));
}

const LOW_TMP_BYTES = 4 * 1024 ** 3;

export function formatGiB(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "n/a";
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}

export function evaluateCapacityTone(cap: LocalCapacitySnapshot | null | undefined): {
  readonly tone: "ok" | "warn" | "danger";
  readonly isLowTmp: boolean;
} {
  if (!cap) return { tone: "ok", isLowTmp: false };
  const isLowTmp = typeof cap.tmpFreeBytes === "number" && cap.tmpFreeBytes < LOW_TMP_BYTES;
  if (cap.cpuUtilizationRatio >= 0.9 || cap.memAvailableRatio < 0.1) {
    return { tone: "danger", isLowTmp };
  }
  if (cap.cpuUtilizationRatio >= 0.75 || cap.memAvailableRatio < 0.2 || isLowTmp) {
    return { tone: "warn", isLowTmp };
  }
  return { tone: "ok", isLowTmp };
}
