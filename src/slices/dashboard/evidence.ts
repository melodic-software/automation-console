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

export function repositorySpans(vm: Model, repo: string): TraceSpanNode[] {
  return vm.snapshot.traces.traces.flatMap((t) =>
    t.spans.filter((s) => attributedRepository(vm, t, s) === repo),
  );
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
