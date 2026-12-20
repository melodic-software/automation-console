/**
 * Hub 2 (PRs & Checks): Pull Requests and Alerts pure SSR renderers.
 */

import type { BottleneckFinding, PrTimestampInput, RepoFleetStatus } from "../../shared/types.ts";
import { mainBranch, slowChecks } from "./checks-view.ts";
import { categoryLabel } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { inScope, repositorySpans, shortName } from "./evidence.ts";
import { formatDurationMs as duration } from "./formatters.ts";
import { type Query, rawTarget, target } from "./query.ts";
import { badge, type Listing, type Row, rawCell, renderListing } from "./records.ts";
import { issueCount, renderReposHub, repositories } from "./repos-view.ts";
import { escapeHtml as esc, sanitizeExternalHref } from "./section-renderers.ts";

export { inScope, issueCount, renderReposHub, repositories, shortName };

function focusLink(q: Query, repo: string): string {
  return q.repo ? "" : `<a href="${target(q, "overview", { repo })}">Focus repository</a>`;
}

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
  return parts.join("");
}

function buildAlertRow(vm: Model, q: Query, a: BottleneckFinding): Row {
  const repo = a.repository && a.repository !== "fleet" ? a.repository : "";
  const sevTone = a.severity === "high" ? "danger" : a.severity === "medium" ? "warn" : "neutral";
  return {
    id: a.id,
    cells: [
      alertTitle(a),
      badge(a.severity, sevTone),
      repo ? shortName(vm, repo) : "Fleet",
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

function buildPrUrl(repo: string, prNumber: number): string | null {
  if (!/^[^/\s]+\/[^/\s]+$/u.test(repo)) return null;
  return sanitizeExternalHref(`https://github.com/${repo}/pull/${prNumber}`);
}

function findPrRunId(vm: Model, repo: string, prNumber: number): string | null {
  const idText = String(prNumber);
  for (const span of repositorySpans(vm, repo)) {
    if (span.runId && span.entityId === idText) return span.runId;
  }
  return null;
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
    return {
      status: "Blocked",
      tone: "danger",
      reason: (v.reasons ?? []).join(" · "),
      concise: v.reasons[0] ?? TIER_HUMAN_LABELS[v.tier] ?? v.tier,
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
  runId: string | null,
): string {
  const pr = `#${prNumber}`;
  const ghLink = ghUrl
    ? `<a class="action-link" href="${esc(ghUrl)}" target="_blank" rel="noopener noreferrer">Open <span aria-hidden="true">↗</span></a>`
    : "";
  const inspectBtn = runId
    ? `<button type="button" class="btn-secondary btn-sm" data-inspect-run="${esc(runId)}" data-inspect-mode="transcript" aria-label="Inspect run ${esc(runId)} for ${pr}">Inspect Run</button>`
    : "";
  const hilBtn = `<button type="button" class="btn-secondary btn-sm" data-hil-prefill data-hil-repo="${esc(repo)}" data-hil-kind="pull_request" data-hil-number="${prNumber}" aria-label="Open HIL controls for ${esc(repo)} ${pr}">HIL</button>`;
  return `<div class="pr-actions">${ghLink}${inspectBtn}${hilBtn}</div>`;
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
  readonly findings: readonly BottleneckFinding[];
  readonly showAgeColumn: boolean;
}

function buildPrLinks(
  q: Query,
  repo: string,
  ghUrl: string | null,
  primaryAlert: BottleneckFinding | undefined,
): string {
  const gh = ghUrl
    ? `<a href="${esc(ghUrl)}" target="_blank" rel="noopener noreferrer">Open on GitHub <span aria-hidden="true">↗</span></a>`
    : "";
  const alert = primaryAlert
    ? `<a href="${target(q, "pulls", { tab: "alerts", repo, open: primaryAlert.id })}">PR alert</a>`
    : "";
  return focusLink(q, repo) + gh + alert;
}

function readPrTimestamps(r: RepoFleetStatus): readonly PrTimestampInput[] {
  const candidate = (r as { readonly prTimestamps?: readonly PrTimestampInput[] }).prTimestamps;
  return Array.isArray(candidate) ? candidate : [];
}

function resolvePrAgeText(
  ts: PrTimestampInput | undefined,
  r: RepoFleetStatus,
  vm: Model,
  scopedRepo: boolean,
): string {
  const ageMs = computePrAgeMs(ts, r.observedAt || vm.observedAt);
  return duration(ageMs ?? (scopedRepo ? (r.oldestPrAgeMs ?? null) : null));
}

function buildPrMiddleCells(
  scopedRepo: boolean,
  showAgeColumn: boolean,
  repoShort: string,
  ageText: string,
): readonly string[] {
  if (scopedRepo) return [ageText];
  return showAgeColumn ? [repoShort, ageText] : [repoShort];
}

function buildPrRow(input: PrRowInput): { readonly rank: number; readonly row: Row } {
  const { vm, q, repoStatus: r, verdict: v, findings, showAgeColumn } = input;
  const repo = r.repository;
  const pr = `#${v.number}`;
  const ts = readPrTimestamps(r).find((item) => item.number === v.number);
  const prAlerts = findings.filter(
    (x) => x.repository === repo && numberOf(x) === String(v.number),
  );
  const primaryAlert = prAlerts[0];
  const info = prReasonDetails(v);
  const ghUrl = (ts?.url ? sanitizeExternalHref(ts.url) : null) ?? buildPrUrl(repo, v.number);
  const hasRegression = r.ciRegressions.includes(v.number);
  const prLabel = buildPrLabel(v.number, ts, primaryAlert);
  const ageText = resolvePrAgeText(ts, r, vm, Boolean(q.repo));
  const actions = rawCell(
    buildPrActionsHtml(repo, v.number, ghUrl, findPrRunId(vm, repo, v.number)),
    `${repo} ${pr}`,
  );
  const repoShort = shortName(vm, repo);
  const middle = buildPrMiddleCells(Boolean(q.repo), showAgeColumn, repoShort, ageText);

  return {
    rank: prPriorityRank(info.status, hasRegression, v.status === "WAITING" && v.ownerGatePending),
    row: {
      id: repo + pr,
      filter: info.status,
      group: q.repo ? (primaryAlert?.severity ?? "None") : repoShort,
      prCommandItem: {
        label: `${repoShort} ${prLabel}`,
        href: rawTarget(q, "pulls", { tab: "pulls", open: repo + pr }),
      },
      cells: [prLabel, badge(info.status, info.tone), ...middle, info.concise, actions],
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
        Observed: r.observedAt,
      },
      links: buildPrLinks(q, repo, ghUrl, primaryAlert),
    },
  };
}

export function pulls(vm: Model, q: Query): Listing {
  const findings = alertsFor(vm, q);
  const scopedRepos = vm.snapshot.status.repositories.filter((x) => inScope(q, x.repository));
  const showAgeColumn = scopedRepos.some((r) =>
    readPrTimestamps(r).some((ts) => Boolean(ts.createdAt)),
  );
  const scored: { readonly rank: number; readonly row: Row }[] = [];
  for (const r of scopedRepos) {
    for (const v of r.verdicts) {
      if (!v || !Number.isInteger(v.number)) continue;
      scored.push(buildPrRow({ vm, q, repoStatus: r, verdict: v, findings, showAgeColumn }));
    }
  }
  scored.sort((a, b) => a.rank - b.rank || a.row.id.localeCompare(b.row.id));
  const columns = q.repo
    ? [
        "Pull request",
        "Status",
        { label: "Age", align: "end" as const },
        "Reason",
        { label: "Actions", align: "end" as const },
      ]
    : showAgeColumn
      ? [
          "Pull request",
          "Status",
          "Repository",
          { label: "Age", align: "end" as const },
          "Reason",
          { label: "Actions", align: "end" as const },
        ]
      : [
          "Pull request",
          "Status",
          "Repository",
          "Reason",
          { label: "Actions", align: "end" as const },
        ];
  return {
    title: "Pull requests",
    columns,
    filter: "Status",
    group: q.repo ? "Alert" : "Repository",
    rows: scored.map((s) => s.row),
    empty: "No open pull requests reported.",
  };
}

export function renderPullsHub(vm: Model, q: Query): string {
  const tabs = [
    { id: "pulls", label: "Pull requests" },
    { id: "alerts", label: `Alerts (${alertsFor(vm, q).length})` },
    { id: "slow", label: "Slow checks" },
    { id: "main", label: "Main branch" },
  ];
  const tabBar = `<div class="tabs" role="tablist" aria-label="Section tabs">${tabs
    .map(
      (t) =>
        `<a class="tab-btn" role="tab" href="${target(q, "pulls", { tab: t.id })}" aria-selected="${q.tab === t.id}">${esc(t.label)}</a>`,
    )
    .join("")}</div>`;
  const listing =
    q.tab === "alerts"
      ? alerts(vm, q)
      : q.tab === "slow"
        ? slowChecks(vm, q)
        : q.tab === "main"
          ? mainBranch(vm, q)
          : pulls(vm, q);
  return `<div class="between"><div><h1>PRs &amp; Checks</h1><p class="muted">Pull request triage, active alerts, slow checks, and 7-day main branch stability</p></div>${tabBar}</div>${renderListing(q, listing)}`;
}
