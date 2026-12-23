import type { CorrelatedTraceTimeline, TraceSpanNode } from "../../shared/types.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import type { Query } from "./query.ts";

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

/** Spans attributed to `repo`, indexed once per immutable snapshot. */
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

export function inScope(q: Query, repo?: string): boolean {
  return !q.repo || repo === q.repo;
}

export function shortName(vm: Model, repo: string): string {
  const leaf = repo.split("/").at(-1) ?? repo;
  return vm.snapshot.status.repositories.some(
    (r) => r.repository !== repo && r.repository.endsWith(`/${leaf}`),
  )
    ? repo
    : leaf;
}
