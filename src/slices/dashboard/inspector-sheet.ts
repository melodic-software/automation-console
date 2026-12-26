import { pluralize } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { repoGithubUrl, shortName } from "./evidence.ts";
import { formatDurationMs } from "./formatters.ts";
import { renderIcon } from "./icons.ts";
import { buildIncidentsProjection } from "./incidents-model.ts";
import { buildNeedsYouProjection } from "./needs-you-model.ts";
import { type Query, target, url } from "./query.ts";
import { escapeHtml as esc, sanitizeExternalHref } from "./section-renderers.ts";
import { renderBadge } from "./ui-primitives.ts";

interface InspectorTarget {
  readonly id: string;
  readonly kind: "pr" | "issue" | "incident" | "repo";
  readonly entityKind?: "issue" | "pr" | undefined;
  readonly eyebrow: string;
  readonly title: string;
  readonly repository: string;
  readonly number?: number | undefined;
  readonly bullets: readonly string[];
  readonly labels: readonly string[];
  readonly externalUrl: string | null;
  readonly headSha?: string | undefined;
  readonly pendingChecks: readonly string[];
  readonly checkpointSummary?: string | undefined;
  readonly runId?: string | undefined;
}

function supportsInspectorSheet(q: Query): boolean {
  if (q.hub === "needs-you") return true;
  if (q.hub === "system") {
    return !q.tab || q.tab === "incidents" || q.tab === "active" || q.tab === "matrix";
  }
  return false;
}

function resolveIssueTarget(vm: Model, open: string): InspectorTarget | null {
  const m = /^([^/\s]+\/[^/\s]+)#issue-(\d+)$/u.exec(open);
  if (!m?.[1] || !m[2]) return null;
  const repository = m[1];
  const number = Number.parseInt(m[2], 10);
  return {
    id: open,
    kind: "issue",
    entityKind: "issue",
    eyebrow: `${repository} · Issue #${number}`,
    title: `Issue #${number}`,
    repository,
    number,
    bullets: ["Not in the current snapshot; live details appear below."],
    labels: [],
    externalUrl: repoGithubUrl(repository, `/issues/${number}`, vm.snapshot.collector?.webBaseUrl),
    pendingChecks: [],
  };
}

function resolvePrTarget(vm: Model, open: string): InspectorTarget | null {
  const m = /^([^/\s]+\/[^/\s]+)#(\d+)$/u.exec(open);
  if (!m?.[1] || !m[2]) return null;
  const repository = m[1];
  const number = Number.parseInt(m[2], 10);
  const repoRow = vm.snapshot.status.repositories.find((r) => r.repository === repository);
  const verdict = repoRow?.verdicts.find((v) => v.number === number);
  if (!verdict) return null;
  const ts = repoRow?.prTimestamps?.find((t) => t.number === number);
  const bullets =
    verdict.status === "BLOCKED"
      ? verdict.reasons
      : verdict.status === "READY"
        ? ["All required checks passing"]
        : verdict.pendingChecks.length > 0
          ? verdict.pendingChecks.map((c) => `Waiting on ${c}`)
          : ["Waiting on checks"];
  return {
    id: open,
    kind: "pr",
    entityKind: "pr",
    eyebrow: `${repository} · #${number}`,
    title: ts?.title?.trim() || `Pull request #${number}`,
    repository,
    number,
    bullets,
    labels: [],
    externalUrl: ts?.url
      ? sanitizeExternalHref(ts.url)
      : repoGithubUrl(repository, `/pull/${number}`, vm.snapshot.collector?.webBaseUrl),
    headSha: verdict.headSha,
    pendingChecks: verdict.status === "WAITING" ? verdict.pendingChecks : [],
  };
}

function resolveRepoTarget(vm: Model, open: string): InspectorTarget | null {
  const repoMatch = vm.snapshot.status.repositories.find((r) => r.repository === open);
  if (!repoMatch) return null;
  const webBase = (vm.snapshot.collector?.webBaseUrl || "https://github.com").replace(/\/+$/u, "");
  const bullets = [
    `${pluralize(repoMatch.prCount, "open pull request")} (${repoMatch.readyCount} ready, ${repoMatch.waitingCount} waiting, ${repoMatch.blockedCount} blocked).`,
    `Active concurrency: ${repoMatch.activeWipSlots} of ${repoMatch.maxConcurrent} slots used.`,
    ...(repoMatch.oldestPrAgeMs
      ? [`Oldest open PR age: ${formatDurationMs(repoMatch.oldestPrAgeMs)}.`]
      : []),
    ...(repoMatch.openReadyIssues > 0
      ? [`${pluralize(repoMatch.openReadyIssues, "open ready issue")}.`]
      : []),
  ];
  return {
    id: repoMatch.repository,
    kind: "repo",
    eyebrow: repoMatch.repository,
    title: shortName(vm, repoMatch.repository),
    repository: repoMatch.repository,
    bullets,
    labels: [],
    externalUrl: sanitizeExternalHref(`${webBase}/${repoMatch.repository}`),
    pendingChecks: [],
  };
}

function resolveNeedsYouTarget(vm: Model, open: string): InspectorTarget | null {
  const ny = buildNeedsYouProjection(vm, { repo: "" });
  const nyMatch = [...ny.actionable, ...ny.drafts].find((item) => item.id === open);
  if (!nyMatch) return null;
  return {
    id: nyMatch.id,
    kind: nyMatch.entityKind,
    entityKind: nyMatch.entityKind,
    eyebrow: `${nyMatch.repository} · #${nyMatch.number}`,
    title: nyMatch.title,
    repository: nyMatch.repository,
    number: nyMatch.number,
    bullets: nyMatch.reasons,
    labels: nyMatch.labels,
    externalUrl: nyMatch.url,
    headSha: nyMatch.headSha,
    pendingChecks: nyMatch.pendingChecks,
    checkpointSummary: nyMatch.checkpointSummary,
    runId: nyMatch.runId,
  };
}

function resolveIncidentTarget(vm: Model, open: string): InspectorTarget | null {
  const inc = buildIncidentsProjection(vm, { repo: "" });
  const incMatch = [...inc.active, ...inc.recovered].find((item) => item.id === open);
  if (!incMatch) return null;
  const isIssueIncident =
    incMatch.kind === "post-merge" || (incMatch.url ?? "").includes("/issues/");
  const entityKind = incMatch.number ? (isIssueIncident ? "issue" : "pr") : undefined;
  return {
    id: incMatch.id,
    kind: "incident",
    entityKind,
    eyebrow: incMatch.number
      ? `${incMatch.repository || incMatch.shortRepo} · #${incMatch.number}`
      : incMatch.repository || incMatch.shortRepo,
    title: incMatch.title,
    repository: incMatch.repository,
    number: incMatch.number,
    bullets: incMatch.reasons,
    labels: [],
    externalUrl: incMatch.url,
    headSha: incMatch.headSha,
    pendingChecks: [],
    runId: incMatch.runId,
  };
}

function resolveInspectorTarget(vm: Model, q: Query): InspectorTarget | null {
  if (!q.open || !supportsInspectorSheet(q)) return null;
  return (
    resolveNeedsYouTarget(vm, q.open) ??
    resolveIncidentTarget(vm, q.open) ??
    resolveIssueTarget(vm, q.open) ??
    resolvePrTarget(vm, q.open) ??
    resolveRepoTarget(vm, q.open)
  );
}

function renderRepoActionCards(item: InspectorTarget, q: Query, runInspectBtn: string): string {
  if (!item.repository) {
    return `<section class="insp-card">
      <span class="insp-label">Repository actions</span>
      <p class="insp-explain">This item is scoped to the local host or fleet rather than a single GitHub repository, so workflow dispatch and label actions are unavailable.</p>
      ${runInspectBtn ? `<div class="flex-row">${runInspectBtn}</div>` : ""}
    </section>`;
  }
  const liveControlsHref = target(q, "runs", { repo: item.repository });
  const labelChipsHtml =
    item.labels.length > 0
      ? item.labels.map((l) => renderBadge(l, "neutral")).join(" ")
      : '<span class="muted">No labels projected in snapshot.</span>';
  const numAttr = item.number ? ` data-item-number="${item.number}"` : "";
  const dataKind = item.entityKind ?? item.kind;
  const createIssueBtn =
    item.kind === "repo"
      ? `<button type="button" class="btn btn-secondary btn-sm" data-new-issue-trigger data-issue-repo="${esc(item.repository)}">+ New issue</button>
        <button type="button" class="btn btn-secondary btn-sm" data-browse-issues-trigger data-issue-repo="${esc(item.repository)}">Browse issues</button>`
      : "";
  return `<section id="workflow-dispatch-root" class="insp-card" data-item-repo="${esc(item.repository)}"${numAttr} data-item-kind="${dataKind}">
      <span class="insp-label">GitHub Actions workflow</span>
      <p class="insp-explain">Directly triggers a repository workflow run via GitHub Actions workflow dispatch. Distinct from applying GitHub labels.</p>
      <div class="flex-row">
        <button type="button" id="workflow-picker-trigger" class="btn btn-secondary btn-sm" data-item-repo="${esc(item.repository)}"${numAttr} data-item-kind="${dataKind}" aria-expanded="false" aria-controls="workflow-picker-panel">${renderIcon("play", { size: 14 })} Trigger workflow…</button>
        <a class="btn btn-ghost btn-sm" href="${liveControlsHref}">Live controls</a>
        ${runInspectBtn}
      </div>
      <div id="workflow-picker-panel" class="ac-wf-panel" hidden></div>
    </section>

    <section class="insp-card">
      <span class="insp-label">GitHub labels</span>
      <p class="insp-explain">Command labels trigger event-driven automation when applied; human-gate labels pause autonomous merges until you approve.</p>
      <div id="inspector-label-strip" class="badge-strip">${labelChipsHtml}</div>
      <div class="flex-row">
        <button type="button" id="label-picker-trigger" class="btn btn-secondary btn-sm" data-item-id="${esc(item.id)}" data-item-repo="${esc(item.repository)}"${numAttr} data-item-kind="${dataKind}" aria-expanded="false" aria-controls="label-picker-panel">${renderIcon("tag", { size: 14 })} Manage labels…</button>
        ${createIssueBtn}
      </div>
      <div id="label-picker-panel" class="ac-label-picker" hidden></div>
    </section>`;
}

export function renderInspectorSheet(vm: Model, q: Query): string {
  const item = resolveInspectorTarget(vm, q);
  if (!item) {
    return `<aside id="item-inspector-sheet" class="inspector-sheet" aria-label="Item details" tabindex="-1" hidden></aside>`;
  }

  const closeHref = url(q, { open: "" });
  const sessionsHref = target(q, "sessions", { repo: item.repository });
  const bulletsHtml = item.bullets.map((b) => `<li>${esc(b)}</li>`).join("");
  const numAttr = item.number ? ` data-item-number="${item.number}"` : "";
  const ghLink = item.externalUrl
    ? `<a class="btn btn-ghost btn-sm" href="${esc(item.externalUrl)}" target="_blank" rel="noopener noreferrer">Open on GitHub ${renderIcon("arrow-up-right", { size: 14 })}</a>`
    : "";
  const runInspectBtn = item.runId
    ? `<button type="button" class="btn btn-secondary btn-sm" data-inspect-run="${esc(item.runId)}" data-inspect-repo="${esc(item.repository)}" data-inspect-mode="transcript">Inspect run transcript</button>`
    : "";
  const repoActionsHtml = renderRepoActionCards(item, q, runInspectBtn);

  const runIdAttr = item.runId ? ` data-run-id="${esc(item.runId)}"` : "";

  return `<aside id="item-inspector-sheet" class="inspector-sheet" aria-label="Item details" tabindex="-1" data-item-id="${esc(item.id)}" data-item-repo="${esc(item.repository)}"${numAttr} data-item-kind="${item.kind}"${runIdAttr}>
    <div class="inspector-sheet-head">
      <div class="stack-sm">
        <span class="mono muted">${esc(item.eyebrow)}</span>
        <h2 class="inspector-sheet-title">${esc(item.title)}</h2>
      </div>
      <div class="inspector-head-actions">
        <button type="button" id="item-inspector-expand" class="btn btn-ghost btn-sm" data-toggle-focus-expand aria-pressed="false" aria-label="Toggle full-canvas focus review">${renderIcon("expand", { size: 15 })} Focus</button>
        <a id="item-inspector-close" class="btn btn-ghost btn-sm" href="${closeHref}" aria-label="Close item details">${renderIcon("close", { size: 16 })}</a>
      </div>
    </div>
    <div class="inspector-sheet-body">
      <section class="insp-section">
        <span class="insp-label">Summary</span>
        <ul class="bullet-list">${bulletsHtml}</ul>
      </section>

      <div id="entity-live-root" class="stack-sm" data-item-repo="${esc(item.repository)}"${numAttr} data-item-kind="${item.entityKind ?? item.kind}"${runIdAttr}></div>

      <section id="inspector-actions-root" class="insp-card" data-item-id="${esc(item.id)}" data-item-repo="${esc(item.repository)}"${numAttr} data-item-title="${esc(item.title)}" data-item-url="${esc(item.externalUrl ?? "")}">
        <span class="insp-label">Local terminal</span>
        <p class="insp-explain">Starts an interactive local CLI terminal inside the Sessions workspace for this item.</p>
        <div class="flex-row">
          <a class="btn btn-primary btn-sm" href="${sessionsHref}" data-launch-terminal data-item-id="${esc(item.id)}" data-item-repo="${esc(item.repository)}">${renderIcon("sessions", { size: 14 })} Launch Terminal Session</a>
          ${ghLink}
        </div>
      </section>

      ${repoActionsHtml}

      <details class="calm-details">
        <summary><span>Technical details</span><span class="muted">Commit, checks &amp; checkpoint metadata</span></summary>
        <div class="details-body stack-sm muted">
          ${item.headSha ? `<div>Head commit: <code>${esc(item.headSha.slice(0, 12))}</code></div>` : ""}
          ${item.pendingChecks.length > 0 ? `<div>Pending checks: ${esc(item.pendingChecks.join(", "))}</div>` : ""}
          ${item.checkpointSummary ? `<div>Checkpoint: ${esc(item.checkpointSummary)}</div>` : ""}
        </div>
      </details>
    </div>
    <div id="entity-decision-dock" class="decision-dock" hidden></div>
  </aside>`;
}
