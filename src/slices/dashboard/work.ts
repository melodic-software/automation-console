/**
 * Hub 2 (PRs & Checks): Pull Requests, Alerts, Slow checks, and Main branch pure SSR renderers.
 */

import type { BottleneckFinding, PrTimestampInput, RepoFleetStatus } from "../../shared/types.ts";
import {
  mainBranch,
  renderPullsQuickFilters,
  renderPullsTabViz,
  slowChecks,
} from "./checks-view.ts";
import { categoryLabel, renderTimeTag, statusBadgeLabel } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { attributedRepository, inScope, shortName } from "./evidence.ts";
import { formatDurationMs as duration } from "./formatters.ts";
import { type Query, rawTarget, target } from "./query.ts";
import { badge, type Listing, type Row, rawCell, renderListing } from "./records.ts";
import type { RenderExtras } from "./registry-types.ts";
import { focusLink, issueCount, renderReposHub, repositories } from "./repos-view.ts";
import { escapeHtml as esc, sanitizeExternalHref } from "./section-renderers.ts";
import { renderSubTabs } from "./ui-primitives.ts";

export { inScope, issueCount, renderReposHub, repositories, shortName };

function numberOf(a: BottleneckFinding): string | undefined {
  return /\bPR\s+#(\d+)\b/iu.exec(a.summary)?.[1];
}

export function alertsFor(vm: Model, q: Query): BottleneckFinding[] {
  const rank = { high: 0, medium: 1, low: 2 };
  return vm.snapshot.bottlenecks.bottlenecks
    .filter((a) => inScope(q, a.repository))
    .sort((a, b) => rank[a.severity] - rank[b.severity]);
}

export function alertTitle(a: BottleneckFinding): string {
  const pr = numberOf(a);
  if (a.category === "draft-pr" && pr) return `Draft PR #${pr}`;
  if (
    a.category === "pr-blocker" &&
    pr &&
    a.summary.includes("blocked on ci:") &&
    /failed/iu.test(a.summary)
  ) {
    return `PR #${pr} failed CI`;
  }
  if (a.category === "tokens" && a.id === "kpi-max-turns") {
    return `${a.metricValue} runs reached the turn limit`;
  }
  return a.summary.length > 90 ? `${a.summary.slice(0, 87)}…` : a.summary;
}

function buildAlertLinks(q: Query, a: BottleneckFinding, repo: string): string {
  const pr = numberOf(a);
  const parts: string[] = [];
  if (repo) parts.push(focusLink(q, repo));
  if (pr && repo) {
    parts.push(`<a href="${target(q, "pulls", { repo, open: `${repo}#${pr}` })}">Inspect PR</a>`);
  }
  if (a.id === "kpi-max-turns") {
    parts.push(`<a href="${target(q, "spend", { tab: "limits" })}">Turn limit costs</a>`);
  }
  if (a.category === "perf-budget") {
    parts.push(`<a href="${target(q, "pulls", { tab: "slow" })}">Slow checks</a>`);
  }
  if (a.category === "harness-problems") {
    parts.push(`<a href="${target(q, "diagnostics", { tab: "collection" })}">Diagnostics</a>`);
  }
  return parts.join("");
}

function buildAlertRow(vm: Model, q: Query, a: BottleneckFinding): Row {
  const repo = a.repository && a.repository !== "fleet" ? a.repository : "";
  const sevTone = a.severity === "high" ? "danger" : a.severity === "medium" ? "warn" : "info";
  return {
    id: a.id,
    cells: [
      alertTitle(a),
      badge(statusBadgeLabel(a.severity), sevTone),
      repo ? rawCell(`<span class="repo-cell">${esc(shortName(vm, repo))}</span>`, repo) : "Fleet",
      categoryLabel(a.category),
    ],
    filter: a.severity,
    group: categoryLabel(a.category),
    fields: {
      Finding: a.summary,
      Scope: repo || "Fleet",
      "Category ID": a.category,
      ID: a.id,
    },
    links: buildAlertLinks(q, a, repo),
  };
}

function alerts(vm: Model, q: Query): Listing {
  const rows = alertsFor(vm, q);
  return {
    title: "Alerts",
    columns: ["Finding", "Severity", "Scope", "Category"],
    filter: "Severity",
    group: "Category",
    note:
      ["high", "medium", "low"]
        .map((level) => `${rows.filter((a) => a.severity === level).length} ${level}`)
        .join(" · ") + (q.repo ? " · Directly attributed alerts only" : ""),
    empty: "No alerts assigned to this scope.",
    rows: rows.map((a) => buildAlertRow(vm, q, a)),
  };
}

const TIER_HUMAN_LABELS: Readonly<Record<string, string>> = Object.freeze({
  conflicts: "Merge conflicts",
  threads: "Unresolved review threads",
  ci: "CI check failure",
  "merge-gate": "Merge gate policy",
});

function buildPrUrl(repo: string, prNumber: number, webBaseUrl?: string): string | null {
  if (!/^[^/\s]+\/[^/\s]+$/u.test(repo)) return null;
  const base = (webBaseUrl?.trim() || "https://github.com").replace(/\/+$/u, "");
  return sanitizeExternalHref(`${base}/${repo}/pull/${prNumber}`);
}

const prKey = (repo: string, prNumber: string | number): string => `${repo}#${prNumber}`;

/** First recorded run per `repo#entityId`, in trace then span order. */
function indexPrRunIds(vm: Model): ReadonlyMap<string, string> {
  const index = new Map<string, string>();
  for (const trace of vm.snapshot.traces.traces) {
    for (const span of trace.spans) {
      if (!span.runId || !span.entityId) continue;
      const repo = attributedRepository(vm, trace, span);
      if (repo === undefined) continue;
      const key = prKey(repo, span.entityId);
      if (!index.has(key)) index.set(key, span.runId);
    }
  }
  return index;
}

function indexPrAlerts(
  findings: readonly BottleneckFinding[],
): ReadonlyMap<string, readonly BottleneckFinding[]> {
  const index = new Map<string, BottleneckFinding[]>();
  for (const finding of findings) {
    const pr = numberOf(finding);
    if (!finding.repository || !pr) continue;
    const key = prKey(finding.repository, pr);
    const alerts = index.get(key);
    if (alerts) alerts.push(finding);
    else index.set(key, [finding]);
  }
  return index;
}

function prPriorityRank(status: string, hasRegression: boolean, ownerGate: boolean): number {
  if (status === "Blocked" && hasRegression) return 0;
  if (status === "Blocked") return 1;
  if (status === "Waiting" && ownerGate) return 2;
  if (status === "Waiting") return 3;
  return 4;
}

function prReasonDetails(v: RepoFleetStatus["verdicts"][number]): {
  readonly status: "Blocked" | "Ready" | "Waiting";
  readonly tone: "ok" | "warn" | "danger";
  readonly reason: string;
  readonly concise: string;
} {
  if (v.status === "BLOCKED") {
    const reasons = v.reasons ?? [];
    return {
      status: "Blocked",
      tone: "danger",
      reason: reasons.join(" · "),
      concise: reasons[0] ?? TIER_HUMAN_LABELS[v.tier] ?? v.tier,
    };
  }
  if (v.status === "READY") {
    return { status: "Ready", tone: "ok", reason: "Ready", concise: "All checks passing" };
  }
  const concise = v.ownerGatePending
    ? "Owner approval pending"
    : v.pendingChecks.length > 0
      ? `${v.pendingChecks.length} pending checks`
      : "Waiting on checks";
  return {
    status: "Waiting",
    tone: "warn",
    reason: (v.pendingChecks ?? []).join(" · "),
    concise,
  };
}

function buildPrActionsHtml(
  repo: string,
  prNumber: number,
  ghUrl: string | null,
  runId: string | undefined,
  hilEnabled: boolean,
): string {
  const pr = `#${prNumber}`;
  const ghLink = ghUrl
    ? `<a class="action-link action-slot-item" href="${esc(ghUrl)}" target="_blank" rel="noopener noreferrer">Open <span class="glyph-arrow" aria-hidden="true">↗</span></a>`
    : '<span class="action-slot-item" aria-hidden="true"></span>';
  const inspectBtn = runId
    ? `<button type="button" class="btn btn-ghost btn-sm action-slot-item" data-inspect-run="${esc(runId)}" data-inspect-repo="${esc(repo)}" data-inspect-mode="transcript" aria-label="Inspect run ${esc(runId)} for ${pr}">Inspect</button>`
    : '<span class="action-slot-item" aria-hidden="true"></span>';
  const hilBtn = hilEnabled
    ? `<button type="button" class="btn btn-secondary btn-sm action-slot-item" data-hil-prefill data-hil-repo="${esc(repo)}" data-hil-kind="pull_request" data-hil-number="${prNumber}" aria-label="Open HIL controls for ${esc(repo)} ${pr}">HIL</button>`
    : "";
  return `<div class="action-slot pr-actions">${ghLink}${inspectBtn}${hilBtn}</div>`;
}

function buildPrLabel(
  prNumber: number,
  ts: PrTimestampInput | undefined,
  primaryAlert: BottleneckFinding | undefined,
): string {
  const pr = `#${prNumber}`;
  const rawTitle = ts?.title?.trim();
  if (rawTitle) {
    const cleaned = rawTitle
      .replace(new RegExp(`^(?:PR\\s*)?#${prNumber}\\b[:\\s-]*`, "iu"), "")
      .trim();
    return cleaned ? `${pr} ${cleaned}` : pr;
  }
  if (!primaryAlert) return pr;
  const title = alertTitle(primaryAlert);
  if (new RegExp(`\\bPR\\s+#${prNumber}\\b`, "iu").test(title)) return title;
  return `${pr} ${title}`;
}

function computePrAgeMs(ts: PrTimestampInput | undefined, observedAtIso: string): number | null {
  if (!ts?.createdAt) return null;
  const created = Date.parse(ts.createdAt);
  const observed = Date.parse(observedAtIso);
  if (!Number.isFinite(created) || !Number.isFinite(observed)) return null;
  return Math.max(0, observed - created);
}

interface PrRowInput {
  readonly vm: Model;
  readonly q: Query;
  readonly repoStatus: RepoFleetStatus;
  readonly verdict: RepoFleetStatus["verdicts"][number];
  readonly alertsByPr: ReadonlyMap<string, readonly BottleneckFinding[]>;
  readonly runIdByPr: ReadonlyMap<string, string>;
  readonly showAgeColumn: boolean;
  readonly hilEnabled: boolean;
}

function buildPrLinks(
  q: Query,
  repo: string,
  ghUrl: string | null,
  primaryAlert: BottleneckFinding | undefined,
): string {
  const gh = ghUrl
    ? `<a href="${esc(ghUrl)}" target="_blank" rel="noopener noreferrer">Open on GitHub <span class="glyph-arrow" aria-hidden="true">↗</span></a>`
    : "";
  const alert = primaryAlert
    ? `<a href="${target(q, "pulls", { tab: "alerts", repo, open: primaryAlert.id })}">PR alert</a>`
    : "";
  return focusLink(q, repo) + gh + alert;
}

function buildPrRow(input: PrRowInput): { readonly rank: number; readonly row: Row } {
  const { vm, q, repoStatus: r, verdict: v, showAgeColumn, hilEnabled } = input;
  const repo = r.repository;
  const pr = `#${v.number}`;
  const ts = (r.prTimestamps ?? []).find((item) => item.number === v.number);
  const key = prKey(repo, v.number);
  const prAlerts = input.alertsByPr.get(key) ?? [];
  const primaryAlert = prAlerts[0];
  const info = prReasonDetails(v);
  const ghUrl =
    (ts?.url ? sanitizeExternalHref(ts.url) : null) ??
    buildPrUrl(repo, v.number, vm.snapshot.collector?.webBaseUrl);
  const hasRegression = r.ciRegressions.includes(v.number);
  const prLabel = buildPrLabel(v.number, ts, primaryAlert);
  const ageText = duration(computePrAgeMs(ts, r.observedAt || vm.observedAt));
  const actions = rawCell(
    buildPrActionsHtml(repo, v.number, ghUrl, input.runIdByPr.get(key), hilEnabled),
    `${repo} ${pr}`,
  );
  const repoShort = shortName(vm, repo);
  const repoCell = rawCell(`<span class="repo-cell">${esc(repoShort)}</span>`, repo);

  return {
    rank: prPriorityRank(info.status, hasRegression, v.status === "WAITING" && v.ownerGatePending),
    row: {
      id: key,
      filter: info.status,
      group: q.repo ? (primaryAlert?.severity ?? "None") : repoShort,
      prCommandItem: {
        label: `${repoShort} ${prLabel}`,
        href: rawTarget(q, "pulls", { tab: "pulls", open: key }),
      },
      cells: [
        prLabel,
        badge(info.status, info.tone),
        ...(q.repo ? [] : [repoCell]),
        ...(showAgeColumn ? [ageText] : []),
        info.concise,
        actions,
      ],
      fields: {
        Repository: repo,
        Status: info.status,
        Age: ageText,
        "GitHub PR": ghUrl ?? pr,
        "Reported details": info.reason || "None reported",
        Alerts: prAlerts.map((a) => a.summary).join(" · ") || "None",
        "Head commit": v.headSha,
        "Next PR": v.number === r.frontierPr ? "Yes" : "No",
        "CI regression": hasRegression ? "Yes" : "No",
        Observed: rawCell(renderTimeTag(r.observedAt), r.observedAt),
      },
      links: buildPrLinks(q, repo, ghUrl, primaryAlert),
    },
  };
}

export function pulls(vm: Model, q: Query, hilEnabled = false): Listing {
  const alertsByPr = indexPrAlerts(alertsFor(vm, q));
  const runIdByPr = indexPrRunIds(vm);
  const scopedRepos = vm.snapshot.status.repositories.filter((x) => inScope(q, x.repository));
  const showAgeColumn =
    Boolean(q.repo) ||
    scopedRepos.some((r) => (r.prTimestamps ?? []).some((ts) => Boolean(ts.createdAt)));
  const scored: { readonly rank: number; readonly row: Row }[] = [];
  for (const r of scopedRepos) {
    for (const v of r.verdicts) {
      if (!v || !Number.isInteger(v.number)) continue;
      scored.push(
        buildPrRow({
          vm,
          q,
          repoStatus: r,
          verdict: v,
          alertsByPr,
          runIdByPr,
          showAgeColumn,
          hilEnabled,
        }),
      );
    }
  }
  scored.sort((a, b) => a.rank - b.rank || a.row.id.localeCompare(b.row.id));
  return {
    title: "Pull requests",
    columns: [
      "Pull request",
      "Status",
      ...(q.repo ? [] : ["Repository"]),
      ...(showAgeColumn ? [{ label: "Age", align: "end" as const }] : []),
      "Reason",
      { label: "Actions", align: "end" as const },
    ],
    filter: "Status",
    group: q.repo ? "Alert" : "Repository",
    rows: scored.map((s) => s.row),
    empty: "No open pull requests reported.",
  };
}

export function renderPullsHub(vm: Model, q: Query, extras: RenderExtras = {}): string {
  const activeTab = q.tab || "pulls";
  const scopedPrs = vm.snapshot.status.repositories
    .filter((r) => inScope(q, r.repository))
    .reduce((sum, r) => sum + r.prCount, 0);
  const scopedAlerts = alertsFor(vm, q);
  const tabBar = renderSubTabs("pulls", activeTab, q, {
    pulls: scopedPrs,
    alerts: scopedAlerts.length,
  });
  const listing =
    activeTab === "alerts"
      ? alerts(vm, q)
      : activeTab === "slow"
        ? slowChecks(vm, q)
        : activeTab === "main"
          ? mainBranch(vm, q)
          : pulls(vm, q, Boolean(extras.hilEnabled));
  const quickFilters = renderPullsQuickFilters(q, activeTab);
  const viz = renderPullsTabViz(
    vm,
    q,
    activeTab,
    scopedAlerts.map((a) => a.severity),
  );
  return `<div class="between section-head"><div><h1>PRs &amp; Checks</h1><p class="muted">Pull request triage, active alerts, slow checks, and 7-day main branch stability</p></div>${tabBar}</div>${quickFilters}${viz}${renderListing(q, listing)}`;
}
