import type { RepoFleetStatus } from "../../shared/types.ts";
import { renderCcarHealthCard } from "./ccar-health-card.ts";
import { formatGroupedInt, pluralize, renderTimeTag, statusBadgeLabel } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { renderOuterLoopDiagnosticsCard } from "./devex-renderer.ts";
import {
  buildHarnessProblemsCollectionRow,
  renderHarnessProblemsSection,
} from "./diagnostics-harness.ts";
import { tracesListing, worktreesListing } from "./diagnostics-listings.ts";
import { shortName } from "./evidence.ts";
import {
  apiHeadroomTone,
  formatDurationMs as duration,
  formatPercent,
  type MetricTone,
} from "./formatters.ts";
import { renderCapacityMeterSvg, renderProportionalBarSvg } from "./micro-viz.ts";
import type { Query } from "./query.ts";
import { badge, type Listing, type Row, rawCell, renderListing } from "./records.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderBadge } from "./ui-primitives.ts";

const DATA_SOURCE_ENDPOINTS: readonly [string, string][] = [
  ["/api/state", "All reports, scores, credential labels, trace IDs and local paths"],
  ["/api/status", "Repository and pull request status"],
  ["/api/bottlenecks", "Alerts and costs"],
  ["/api/traces", "Trace spans and outcomes"],
  ["/api/worktrees", "Local worktree paths, branches and commits"],
  ["/api/events", "Real-time SSE lifecycle stream with replay"],
  ["/api/runs", "Discovered run artifacts and transcripts"],
  ["/report", "Standalone self-contained HTML export"],
  ["/healthz", "Collector health, timings and budget"],
];

function summarizeCoverageGaps(
  gaps: ReadonlyArray<{ readonly source: string; readonly pr?: number; readonly reason: string }>,
): string {
  if (gaps.length <= 2) {
    return gaps.map((g) => `${g.source}${g.pr ? ` #${g.pr}` : ""} · ${g.reason}`).join(" · ");
  }
  const grouped = new Map<
    string,
    { source: string; reason: string; prCount: number; count: number }
  >();
  for (const g of gaps) {
    const key = `${g.source}\0${g.reason}`;
    const entry = grouped.get(key) ?? { source: g.source, reason: g.reason, prCount: 0, count: 0 };
    entry.count++;
    if (g.pr !== undefined) entry.prCount++;
    grouped.set(key, entry);
  }
  const summaries = [...grouped.values()].map((entry) => {
    const scope =
      entry.prCount > 0
        ? `${entry.prCount} PR${entry.prCount === 1 ? "" : "s"}`
        : `${entry.count}x`;
    return `${entry.source} (${scope}) · ${entry.reason}`;
  });
  return summaries.length <= 2
    ? summaries.join(" · ")
    : `${summaries.slice(0, 2).join(" · ")} · +${summaries.length - 2} more`;
}

function formatDurationFields(
  durationsMs: Readonly<Record<string, number>> | undefined,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(durationsMs ?? {}).map(([key, n]) => [key, duration(n)]),
  );
}

function buildCoverageRecord(r: RepoFleetStatus): Row {
  const cellEvidence = r.stale
    ? "Using saved data"
    : r.gaps?.length
      ? summarizeCoverageGaps(r.gaps)
      : "Incomplete";
  const statusLabel = r.stale ? "Stale" : "Partial";
  return {
    id: `coverage/${r.repository}`,
    filter: "Incomplete",
    cells: [r.repository, badge(statusLabel, "warn"), `${r.prCount} PRs`, cellEvidence],
    fields: {
      Repository: r.repository,
      Observed: r.observedAt,
      "Last complete read": r.lastSuccessAt ?? "Not recorded",
      Details:
        r.gaps
          ?.map((g) => `${g.source}${g.pr == null ? "" : ` #${g.pr}`} · ${g.reason}`)
          .join(" · ") || "Request failed",
    },
  };
}

function buildHistorySummaryRow(vm: Model, times: readonly string[], limitCount: number): Row {
  const c = vm.snapshot.collector;
  const label = limitCount > 0 ? "Limited" : "Local";
  const latest = times.at(-1);
  return {
    id: "history",
    filter: label,
    cells: [
      "Local history",
      badge(label, limitCount > 0 ? "warn" : "neutral"),
      `${c?.cacheEntries ?? "Not recorded"} cached artifacts`,
      rawCell(`Latest span · ${renderTimeTag(latest, "Not recorded")}`, latest ?? "Not recorded"),
    ],
    fields: {
      "Requested since": c?.since ?? "No cutoff supplied",
      "Latest event": c?.latestEventAt ?? "Not recorded",
      "First span": times[0] ?? "Not recorded",
      "Latest span": latest ?? "Not recorded",
      Coverage: limitCount > 0 ? `${limitCount} limits reached` : "No limits reported",
    },
  };
}

function errorGroupKey(message: string): string {
  return message.replace(
    /\b\d+\s+of\s+\d+\s+(rest|graphql)\s+requests\s+left\b/iu,
    "requests below reserve ($1)",
  );
}

function buildCollectorErrorRows(
  errors: readonly { readonly repository: string; readonly message: string }[],
): Row[] {
  const byKey = new Map<string, { message: string; repos: string[] }>();
  for (const e of errors) {
    const key = errorGroupKey(e.message);
    const entry = byKey.get(key) ?? { message: e.message, repos: [] };
    entry.repos.push(e.repository);
    byKey.set(key, entry);
  }
  const rows: Row[] = [];
  for (const { message, repos } of byKey.values()) {
    const uniqueRepos = [...new Set(repos)];
    if (uniqueRepos.length >= 3) {
      rows.push({
        id: `error/fleet/${rows.length}`,
        filter: "Incomplete",
        cells: [
          `Fleet (${uniqueRepos.length} repos)`,
          rawCell(renderBadge("Error", "danger"), "Error"),
          `${repos.length} failed fetches`,
          message,
        ],
        fields: {
          Repositories: uniqueRepos.join(", "),
          Occurrences: String(repos.length),
          Details: message,
        },
      });
      continue;
    }
    for (const repo of uniqueRepos) {
      rows.push({
        id: `error/${repo}/${rows.length}`,
        filter: "Incomplete",
        cells: [repo, rawCell(renderBadge("Error", "danger"), "Error"), "Collection", message],
        fields: { Repository: repo, Details: message },
      });
    }
  }
  return rows;
}

function buildHistoryRecords(vm: Model): Row[] {
  const c = vm.snapshot.collector;
  const times = vm.snapshot.traces.traces
    .flatMap((t) => t.spans.map((s) => s.recordedAt))
    .filter((t) => Number.isFinite(Date.parse(t)))
    .sort((a, b) => a.localeCompare(b));
  const limits = c?.historyLimits ?? [];
  const rows: Row[] =
    c?.completedAt || times.length > 0 || limits.length > 0
      ? [buildHistorySummaryRow(vm, times, limits.length)]
      : [];
  const byRepo = new Map<string, string[]>();
  for (const item of limits) {
    const list = byRepo.get(item.repository) ?? [];
    list.push(item.message);
    byRepo.set(item.repository, list);
  }
  for (const [repo, messages] of byRepo) {
    const joined = messages.join(" · ");
    rows.push({
      id: `history/${repo}`,
      filter: "Limited",
      cells: [repo, badge("Limited", "warn"), "History", joined],
      fields: { Repository: repo, Limits: joined },
    });
  }
  return rows;
}

function reviewCheckRows(repos: readonly RepoFleetStatus[]): Row[] {
  const totals = new Map<string, number>();
  for (const repo of repos) {
    if (repo.stale) continue;
    for (const [name, count] of Object.entries(repo.reviewCheckCounts ?? {})) {
      if (count > 0) totals.set(name, (totals.get(name) ?? 0) + count);
    }
  }
  return Array.from(totals, ([name, count]) => ({
    id: `review-checks/${name}`,
    filter: "Observed",
    cells: [
      name,
      badge("Observed", "info"),
      pluralize(count, "check"),
      "Current PR checks across the fleet",
    ],
    fields: {
      Check: name,
      Count: count,
      Scope: "Collected PR checks, excluding stale repositories",
    },
  }));
}

function collection(vm: Model): Listing {
  const c = vm.snapshot.collector;
  const records = reviewCheckRows(vm.snapshot.status.repositories);
  if (c?.completedAt) {
    records.push({
      id: "collection-time",
      filter: "Timing",
      cells: [
        "Last collection",
        badge("Timing", "info"),
        duration(c.durationsMs?.Total ?? null),
        rawCell(renderTimeTag(c.completedAt, "Not recorded"), c.completedAt),
      ],
      fields: {
        Started: c.startedAt ?? vm.observedAt,
        Completed: c.completedAt,
        "Last successful collection": c.lastSuccessAt ?? "Not recorded",
        ...formatDurationFields(c.durationsMs),
      },
    });
  }
  for (const r of vm.snapshot.status.repositories) {
    if (r.stale || r.gaps?.length) records.push(buildCoverageRecord(r));
  }
  records.push(...buildCollectorErrorRows(c?.errors ?? []));
  records.push(...buildHistoryRecords(vm));
  const harnessRow = buildHarnessProblemsCollectionRow(vm);
  if (harnessRow) records.push(harnessRow);
  return {
    title: "Collection health",
    columns: ["Check", "Result", "Value", "Evidence"],
    filter: "Result",
    note: "Collection checks describe data availability. Delivery targets are measured separately.",
    rows: [
      ...records,
      ...vm.validationChecks.map((check) => {
        const tone: MetricTone = check.status === "info" ? "info" : check.tone;
        const label = statusBadgeLabel(check.status);
        return {
          id: check.id,
          cells: [
            check.label,
            badge(label, tone),
            check.value,
            check.detailHtml ? rawCell(check.detailHtml, check.detail) : check.detail,
          ],
          filter: label,
          fields: {
            Check: check.id,
            Value: check.value,
            Details: check.detail,
            Observed: vm.observedAt,
          },
        };
      }),
    ],
  };
}

function sources(): Listing {
  return {
    title: "Data sources",
    columns: ["Endpoint", "Format", "Contents"],
    note: "Opening a JSON endpoint displays its unfiltered payload.",
    rows: DATA_SOURCE_ENDPOINTS.map(([route, label]) => ({
      id: route,
      cells: [
        route,
        route === "/report" ? "HTML" : route === "/api/events" ? "SSE" : "JSON",
        label,
      ],
      fields: { Endpoint: route, Methods: "GET, HEAD", Contents: label },
      links: `<a class="action-link" href="${route}" data-no-spa>Open ${route}</a>`,
    })),
  };
}

function renderTimingWaterfallCard(vm: Model): string {
  const c = vm.snapshot.collector;
  const rawEntries = Object.entries(c?.durationsMs ?? {}).filter(
    ([, ms]) => typeof ms === "number" && Number.isFinite(ms) && ms >= 0,
  );
  const phases =
    rawEntries.length > 1
      ? rawEntries.filter(([name]) => name.toLowerCase() !== "total")
      : rawEntries;
  const maxMs = Math.max(1, ...phases.map(([, ms]) => ms));
  const totalMs = c?.durationsMs?.Total ?? null;
  const rowsHtml =
    phases.length > 0
      ? phases
          .map(
            ([name, ms]) =>
              `<div class="between"><span class="muted">${esc(name)}</span>${renderProportionalBarSvg({ value: ms, max: maxMs, tone: "info", ariaLabel: `${name} collection duration`, width: 120, height: 8, label: duration(ms) })}</div>`,
          )
          .join("")
      : '<p class="muted">No collector timing breakdown recorded yet.</p>';
  const completed = renderTimeTag(c?.completedAt, "Not recorded");
  return `<section class="card stack-sm" aria-labelledby="diag-timing-heading">
    <div class="card-head">
      <h2 id="diag-timing-heading">Collection timing</h2>
      ${renderBadge(totalMs === null ? "Not recorded" : `Total ${duration(totalMs)}`, totalMs === null ? "neutral" : "info")}
    </div>
    <div class="stack-sm">${rowsHtml}</div>
    <div class="muted">Completed ${completed}</div>
  </section>`;
}

function renderApiHeadroomCard(vm: Model): string {
  const budget = vm.snapshot.budget;
  if (!budget || budget.limit === null || budget.remaining === null || budget.limit <= 0) {
    return `<section class="card stack-sm" aria-labelledby="diag-headroom-heading">
      <div class="card-head"><h2 id="diag-headroom-heading">GitHub API headroom</h2>${renderBadge("Not recorded", "neutral")}</div>
      <p class="muted">Rate-limit telemetry is recorded during live GitHub polling cycles.</p>
    </section>`;
  }
  const used = Math.max(0, budget.limit - budget.remaining);
  const headroomRatio = budget.remaining / budget.limit;
  const tone: MetricTone =
    vm.collection?.state === "budget-reserve" ? "danger" : apiHeadroomTone(headroomRatio);
  const meter = renderCapacityMeterSvg({
    used,
    limit: budget.limit,
    warnRatio: 0.75,
    tone,
    ariaLabel: "GitHub API rate-limit usage",
    width: 200,
    height: 12,
  });
  const reset = renderTimeTag(budget.resetAtIso, "Not recorded");
  const usedRatio = used / budget.limit;
  return `<section class="card stack-sm" aria-labelledby="diag-headroom-heading">
    <div class="card-head">
      <h2 id="diag-headroom-heading">GitHub API headroom</h2>
      ${renderBadge(`${formatPercent(headroomRatio)} remaining`, tone)}
    </div>
    <div class="check-value">${formatGroupedInt(budget.remaining)} / ${formatGroupedInt(budget.limit)} <span class="muted">(${formatPercent(usedRatio)} used)</span></div>
    ${meter}
    <div class="muted">${formatGroupedInt(used)} used · ${formatGroupedInt(budget.notModifiedHits)} ETag 304 cache hits · Resets ${reset}</div>
  </section>`;
}

/** Render diagnostics content (collection health, traces, worktrees, data sources) inside Health & Waste. */
export function renderDiagnosticsContent(vm: Model, q: Query): string {
  const activeTab =
    q.tab === "traces" || q.tab === "worktrees" || q.tab === "sources" ? q.tab : "collection";
  const scopeBadge =
    q.repo && (activeTab === "collection" || activeTab === "sources")
      ? `<div class="badge-strip"><span class="badge badge-neutral">Fleet-wide view · scope preserved (${esc(shortName(vm, q.repo))})</span></div>`
      : "";
  const listing =
    activeTab === "traces"
      ? tracesListing(vm, q)
      : activeTab === "worktrees"
        ? worktreesListing(vm, q)
        : activeTab === "sources"
          ? sources()
          : collection(vm);
  const ccarCard = renderCcarHealthCard(vm.snapshot.ccarHealth);
  const harnessCard = renderHarnessProblemsSection(vm, q);
  const topVisuals =
    activeTab === "collection"
      ? ccarCard
        ? `<div class="spend-split-grid">${renderTimingWaterfallCard(vm)}${renderApiHeadroomCard(vm)}${renderOuterLoopDiagnosticsCard(vm)}${ccarCard}</div>${harnessCard}`
        : `<div class="spend-split-grid">${renderTimingWaterfallCard(vm)}${renderApiHeadroomCard(vm)}${renderOuterLoopDiagnosticsCard(vm)}${harnessCard}</div>`
      : "";
  return `${scopeBadge}${topVisuals}${renderListing(q, listing)}`;
}
