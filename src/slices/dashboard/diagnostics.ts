/**
 * Hub 7 (Diagnostics): collection health, history limits, correlated traces,
 * local worktrees, and data sources.
 */

import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { tracesListing, worktreesListing } from "./diagnostics-listings.ts";
import { shortName } from "./evidence.ts";
import { formatDurationMs as duration } from "./formatters.ts";
import { type Query, target } from "./query.ts";
import { badge, type Listing, type Row, renderListing } from "./records.ts";
import { escapeHtml as esc, tonePillClass } from "./section-renderers.ts";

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

function buildCoverageRecord(r: Model["snapshot"]["status"]["repositories"][number]): Row {
  const cellEvidence = r.stale
    ? "Using saved data"
    : r.gaps?.length
      ? summarizeCoverageGaps(r.gaps)
      : "Incomplete";
  return {
    id: `coverage/${r.repository}`,
    filter: "Incomplete",
    cells: [
      r.repository,
      badge(r.stale ? "Stale" : "Partial", "warn"),
      `${r.prCount} PRs`,
      cellEvidence,
    ],
    fields: {
      Repository: r.repository,
      Observed: r.observedAt,
      "Last complete read": r.lastSuccessAt ?? "Unknown",
      Details:
        r.gaps
          ?.map((g) => `${g.source}${g.pr == null ? "" : ` #${g.pr}`} · ${g.reason}`)
          .join(" · ") || "Request failed",
    },
  };
}

function buildHistorySummaryRow(vm: Model, times: readonly string[], limitCount: number): Row {
  const c = vm.snapshot.collector;
  return {
    id: "history",
    filter: "History",
    cells: [
      "Local history",
      badge(limitCount > 0 ? "Limited" : "Local", limitCount > 0 ? "warn" : "neutral"),
      `${c?.cacheEntries ?? "Unknown"} cached artifacts`,
      `Latest span · ${times.at(-1) ?? "Unknown"}`,
    ],
    fields: {
      "Requested since": c?.since ?? "No cutoff supplied",
      "Latest event": c?.latestEventAt ?? "Unknown",
      "First span": times[0] ?? "Unknown",
      "Latest span": times.at(-1) ?? "Unknown",
      Coverage: limitCount > 0 ? `${limitCount} limits reached` : "No limits reported",
    },
  };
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
      filter: "History",
      cells: [repo, badge("Limited", "warn"), "History", joined],
      fields: { Repository: repo, Limits: joined },
    });
  }
  return rows;
}

function collection(vm: Model): Listing {
  const c = vm.snapshot.collector;
  const records: Row[] = [];
  if (c?.completedAt) {
    records.push({
      id: "collection-time",
      filter: "Timing",
      cells: [
        "Last collection",
        badge("Timing"),
        duration(c.durationsMs?.Total ?? null),
        c.completedAt,
      ],
      fields: {
        Started: c.startedAt ?? vm.observedAt,
        Completed: c.completedAt,
        "Last successful collection": c.lastSuccessAt ?? "Unknown",
        ...formatDurationFields(c.durationsMs),
      },
    });
  }
  for (const r of vm.snapshot.status.repositories) {
    if (r.stale || r.gaps?.length) records.push(buildCoverageRecord(r));
  }
  for (const e of c?.errors ?? []) {
    records.push({
      id: `error/${e.repository}/${records.length}`,
      filter: "Incomplete",
      cells: [e.repository, badge("Error", "danger"), "Collection", e.message],
      fields: { Repository: e.repository, Details: e.message },
    });
  }
  records.push(...buildHistoryRecords(vm));
  return {
    title: "Collection health",
    columns: ["Check", "Result", "Value", "Evidence"],
    filter: "Result",
    note: "Collection checks describe data availability. Delivery targets are measured separately.",
    rows: [
      ...records,
      ...vm.validationChecks.map((check) => ({
        id: check.id,
        cells: [check.label, badge(check.status, check.tone), check.value, check.detail],
        filter: check.status,
        fields: {
          Check: check.id,
          Value: check.value,
          Details: check.detail,
          Observed: vm.observedAt,
        },
      })),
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
      links: `<a href="${route}" data-no-spa>Open ${route}</a>`,
    })),
  };
}

function renderHealthSummaryGrid(vm: Model): string {
  const cards = vm.validationChecks
    .slice(0, 6)
    .map(
      (check) =>
        `<article class="card stack-sm"><div class="between"><h3>${esc(check.label)}</h3><span class="${tonePillClass(check.tone)}">${esc(check.status)}</span></div><strong>${esc(check.value)}</strong><p class="muted">${esc(check.detail)}</p></article>`,
    )
    .join("");
  return `<div class="cards-grid-6">${cards}</div>`;
}

export function renderDiagnosticsHub(vm: Model, q: Query): string {
  const tabs = [
    { id: "collection", label: "Collection health" },
    { id: "traces", label: "Correlated traces" },
    { id: "worktrees", label: "Local worktrees" },
    { id: "sources", label: "Data sources" },
  ];
  const tabBar = `<div class="tabs" role="tablist" aria-label="Diagnostics tabs">${tabs
    .map(
      (t) =>
        `<a class="tab-btn" role="tab" href="${target(q, "diagnostics", { tab: t.id })}" aria-selected="${q.tab === t.id}">${esc(t.label)}</a>`,
    )
    .join("")}</div>`;
  const scopeBadge =
    q.repo && (q.tab === "collection" || q.tab === "sources")
      ? `<span class="badge badge-neutral">Fleet-wide view · scope preserved (${esc(shortName(vm, q.repo))})</span>`
      : "";
  const listing =
    q.tab === "traces"
      ? tracesListing(vm, q)
      : q.tab === "worktrees"
        ? worktreesListing(vm, q)
        : q.tab === "sources"
          ? sources()
          : collection(vm);
  const topGrid = q.tab === "collection" ? renderHealthSummaryGrid(vm) : "";
  return `<div class="between"><div><h1>Diagnostics</h1><div class="badge-strip"><span class="muted">Collector health, traces, local worktrees, and data endpoints</span> ${scopeBadge}</div></div>${tabBar}</div>${topGrid}${renderListing(q, listing)}`;
}
