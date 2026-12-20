import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { categoryName } from "./evidence.ts";
import { type Query, type Topic, target } from "./query.ts";
import { badge, show, table } from "./records.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { alertsFor, alertTitle, inScope, pulls, repositories, shortName } from "./work.ts";

function section(title: string, link: string, label: string, body: string) {
  return `<section class="block"><div class="between"><h2>${esc(title)}</h2><a href="${link}">${esc(label)} →</a></div>${body}</section>`;
}
interface MetricCard {
  readonly label: string;
  readonly value: number | string;
  readonly detail: string;
  readonly view: Topic;
  readonly filter?: string;
  readonly tone?: string;
}

function renderMetric(q: Query, card: MetricCard) {
  return `<a href="${target(q, card.view, { filter: card.filter ?? "" })}"><span>${card.label}</span><strong class="${card.tone ?? ""}">${card.value}</strong><small>${card.detail}</small></a>`;
}

function repoCount(value: number) {
  return `${value} ${value === 1 ? "repository" : "repositories"}`;
}

type RepoMetricKey =
  | "prCount"
  | "readyCount"
  | "waitingCount"
  | "blockedCount"
  | "openReadyIssues"
  | "activeWipSlots"
  | "maxConcurrent";

function sumRepoMetric(
  rows: readonly Model["snapshot"]["status"]["repositories"][number][],
  key: RepoMetricKey,
) {
  return rows.reduce((n, r) => n + r[key], 0);
}

function hasIncompleteCoverage(
  vm: Model,
  q: Query,
  rows: readonly Model["snapshot"]["status"]["repositories"][number][],
): boolean {
  const rowGap = rows.some((r) => r.stale || r.gaps?.some((g) => g.source === "Issues"));
  if (rowGap) return true;
  return Boolean(
    vm.snapshot.collector?.errors.some(
      (e) => !q.repo || e.repository === q.repo || e.repository === "*",
    ),
  );
}

function blockedCardDetail(
  q: Query,
  rows: readonly Model["snapshot"]["status"]["repositories"][number][],
  blocked: number,
): string {
  if (!q.repo) return `Across ${repoCount(rows.filter((r) => r.blockedCount).length)}`;
  return blocked ? "Requires action" : "None blocked";
}

function readyCardDetail(
  q: Query,
  rows: readonly Model["snapshot"]["status"]["repositories"][number][],
  incomplete: boolean,
): string {
  if (incomplete) return "Incomplete coverage";
  if (q.repo) return "Open and ready";
  return repoCount(rows.filter((r) => r.openReadyIssues).length);
}

function limitCardDetail(
  rows: readonly Model["snapshot"]["status"]["repositories"][number][],
): string {
  const defaults = rows.filter((r) => r.defaultLimit).length;
  if (!defaults) return "Open PRs include drafts";
  return `Includes drafts · ${defaults} default ${defaults === 1 ? "limit" : "limits"}`;
}

function buildMetricCards(
  vm: Model,
  q: Query,
  rows: readonly Model["snapshot"]["status"]["repositories"][number][],
): MetricCard[] {
  const over = rows.filter((r) => r.activeWipSlots > r.maxConcurrent).length;
  const blocked = sumRepoMetric(rows, "blockedCount");
  const incomplete = hasIncompleteCoverage(vm, q, rows);
  const ready = sumRepoMetric(rows, "openReadyIssues");
  return [
    {
      label: "Open PRs",
      value: sumRepoMetric(rows, "prCount"),
      detail: `${sumRepoMetric(rows, "readyCount")} ready · ${sumRepoMetric(rows, "waitingCount")} waiting`,
      view: "pulls",
    },
    {
      label: "Blocked PRs",
      value: blocked,
      detail: blockedCardDetail(q, rows, blocked),
      view: "pulls",
      filter: blocked ? "Blocked" : "",
      tone: blocked ? "danger" : "",
    },
    {
      label: "Ready issues",
      value: incomplete ? ready || "Unknown" : ready,
      detail: readyCardDetail(q, rows, incomplete),
      view: "repositories",
      filter: !q.repo && ready ? "Ready issues" : "",
    },
    {
      label: "PRs / limit",
      value: `${sumRepoMetric(rows, "activeWipSlots")} / ${sumRepoMetric(rows, "maxConcurrent")}`,
      detail: limitCardDetail(rows),
      view: "repositories",
      filter: over && !q.repo ? "Over limit" : "",
      tone: over ? "warn" : "",
    },
  ];
}

function summary(vm: Model, q: Query) {
  const rows = vm.snapshot.status.repositories.filter((r) => inScope(q, r.repository));
  const title = q.repo ? shortName(vm, q.repo) : "Repository health";
  const subtitle =
    q.repo ||
    `${rows.filter((r) => r.prCount).length} of ${rows.length} repositories have open pull requests`;
  const cards = buildMetricCards(vm, q, rows);
  return `<div class="between intro"><div><h1>${esc(title)}</h1><p>${esc(subtitle)}</p></div><a href="${target(q, "configuration")}">Configuration →</a></div>
 <div class="totals">
 ${cards.map((card) => renderMetric(q, card)).join("\n ")}
 </div>`;
}
function priorities(vm: Model, q: Query) {
  const all = alertsFor(vm, q);
  const list = all.filter((a) => q.repo || a.severity === "high").slice(0, 3);
  const body = list
    .map((a) => {
      const tone = a.severity === "high" ? "danger" : a.severity === "medium" ? "warn" : "neutral";
      const scope =
        a.repository && a.repository !== "fleet" ? shortName(vm, a.repository) : "Combined";
      return `<a class="finding" href="${target(q, "alerts", { open: a.id, q: a.id })}#results">${show(badge(a.severity, tone))}
 <span><b>${esc(alertTitle(a))}</b><small>${esc(scope)} · ${esc(categoryName(a.category))}</small></span><span aria-hidden="true">›</span></a>`;
    })
    .join("");
  return section(
    q.repo ? "Repository alerts" : "High priority alerts",
    target(q, "alerts"),
    `All alerts (${all.length})`,
    body ||
      `<p class="note">${q.repo ? "No directly attributed alerts." : "No high priority alerts reported."}</p>`,
  );
}
function delivery(vm: Model, q: Query) {
  const score = vm.dodScorecard;
  const rows = score.items.filter((t) => t.status === "fail");
  if (!rows.length) return "";
  const body = rows
    .slice(0, 3)
    .map(
      (t) =>
        `<a href="${target(q, "targets", { open: t.id })}#results"><span>${esc(t.label)}</span><b class="danger">${esc(t.currentValue)}</b></a>`,
    )
    .join("");
  return section(
    "Delivery targets",
    target(q, "targets", { filter: "fail" }),
    `${score.failedCount} of ${score.totalCount} failed`,
    `<div class="facts">${body}</div>`,
  );
}
export function overview(vm: Model, q: Query) {
  if (!vm.snapshot.status.repositories.length)
    return `<h1>Repository health</h1><p class="empty-state">${vm.snapshot.collector?.cycleCount === 0 ? "Initializing. Refresh after the first collection." : "No repository data yet."} <a href="${target(q, "collection")}">Check data collection</a></p>`;
  const listing = q.repo ? pulls(vm, q) : repositories(vm, q);
  const active = listing.rows.filter(
    (r) =>
      q.repo ||
      r.filter?.includes("Open PRs") ||
      r.filter?.includes("Ready issues") ||
      r.filter?.includes("Blocked"),
  );
  const emptyText = q.repo
    ? "No open pull requests."
    : "No open pull requests, ready issues, or blocked items.";
  const body = active.length ? table(q, listing, active) : `<p class="note">${emptyText}</p>`;
  return (
    summary(vm, q) +
    priorities(vm, q) +
    section(
      q.repo ? "Pull requests" : "Active repositories",
      target(q, q.repo ? "pulls" : "repositories"),
      `${q.repo ? "All pull requests" : "All repositories"} (${listing.rows.length})`,
      body,
    ) +
    (q.repo ? "" : delivery(vm, q))
  );
}
