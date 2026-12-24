import { pluralize } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { shortName } from "./evidence.ts";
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
  readonly eyebrow: string;
  readonly title: string;
  readonly repository: string;
  readonly number?: number | undefined;
  readonly bullets: readonly string[];
  readonly labels: readonly string[];
  readonly externalUrl: string | null;
  readonly headSha?: string | undefined;
  readonly pendingChecks: readonly string[];
  readonly dossierBranch?: string | undefined;
  readonly checkpointSummary?: string | undefined;
  readonly runId?: string | undefined;
}

function supportsInspectorSheet(q: Query): boolean {
  if (q.hub === "needs-you") return true;
  if (q.hub === "incidents") return !q.tab || q.tab === "active";
  if (q.hub === "health-waste") return !q.tab || q.tab === "matrix";
  return false;
}

function resolveInspectorTarget(vm: Model, q: Query): InspectorTarget | null {
  if (!q.open || !supportsInspectorSheet(q)) return null;

  const ny = buildNeedsYouProjection(vm, { repo: "" });
  const nyMatch = [...ny.actionable, ...ny.drafts].find((item) => item.id === q.open);
  if (nyMatch) {
    return {
      id: nyMatch.id,
      kind: nyMatch.entityKind,
      eyebrow: `${nyMatch.repository} · #${nyMatch.number}`,
      title: nyMatch.title,
      repository: nyMatch.repository,
      number: nyMatch.number,
      bullets: nyMatch.reasons,
      labels: nyMatch.labels,
      externalUrl: nyMatch.url,
      headSha: nyMatch.headSha,
      pendingChecks: nyMatch.pendingChecks,
      dossierBranch: nyMatch.dossierBranch,
      checkpointSummary: nyMatch.checkpointSummary,
      runId: nyMatch.runId,
    };
  }

  const inc = buildIncidentsProjection(vm, { repo: "" });
  const incMatch = [...inc.active, ...inc.recovered].find((item) => item.id === q.open);
  if (incMatch) {
    return {
      id: incMatch.id,
      kind: "incident",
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

  const repoMatch = vm.snapshot.status.repositories.find((r) => r.repository === q.open);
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

function renderRepoActionCards(item: InspectorTarget, q: Query, runInspectBtn: string): string {
  if (!item.repository) {
    return `<section class="insp-card">
      <span class="insp-label">Repository actions</span>
      <p class="insp-explain">This item is scoped to the local host or fleet rather than a single GitHub repository, so workflow dispatch and label actions are unavailable.</p>
      ${runInspectBtn ? `<div class="flex-row">${runInspectBtn}</div>` : ""}
    </section>`;
  }
  const liveControlsHref = target(q, "sessions", { tab: "live", repo: item.repository });
  const labelChipsHtml =
    item.labels.length > 0
      ? item.labels.map((l) => renderBadge(l, "neutral")).join(" ")
      : '<span class="muted">No labels projected in snapshot.</span>';
  const numAttr = item.number ? ` data-item-number="${item.number}"` : "";
  return `<section id="workflow-dispatch-root" class="insp-card" data-item-repo="${esc(item.repository)}"${numAttr}>
      <span class="insp-label">GitHub Actions workflow</span>
      <p class="insp-explain">Directly triggers a repository workflow run via GitHub Actions workflow dispatch. Distinct from applying GitHub labels.</p>
      <div class="flex-row">
        <a class="btn btn-secondary btn-sm" href="${liveControlsHref}">${renderIcon("play", { size: 14 })} Trigger workflow…</a>
        ${runInspectBtn}
      </div>
    </section>

    <section class="insp-card">
      <span class="insp-label">GitHub labels</span>
      <p class="insp-explain">Command labels trigger event-driven automation when applied; human-gate labels pause autonomous merges until you approve.</p>
      <div class="badge-strip">${labelChipsHtml}</div>
      <div class="flex-row">
        <button type="button" id="label-picker-trigger" class="btn btn-secondary btn-sm" data-item-id="${esc(item.id)}" data-item-repo="${esc(item.repository)}"${numAttr}>${renderIcon("tag", { size: 14 })} Manage labels…</button>
      </div>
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

  return `<aside id="item-inspector-sheet" class="inspector-sheet" aria-label="Item details" tabindex="-1" data-item-id="${esc(item.id)}" data-item-repo="${esc(item.repository)}"${numAttr} data-item-kind="${item.kind}">
    <div class="inspector-sheet-head">
      <div class="stack-sm">
        <span class="mono muted">${esc(item.eyebrow)}</span>
        <h2 class="inspector-sheet-title">${esc(item.title)}</h2>
      </div>
      <a id="item-inspector-close" class="btn btn-ghost btn-sm" href="${closeHref}" aria-label="Close item details">${renderIcon("close", { size: 16 })}</a>
    </div>
    <div class="inspector-sheet-body">
      <section class="insp-section">
        <span class="insp-label">Summary</span>
        <ul class="bullet-list">${bulletsHtml}</ul>
      </section>

      <section id="inspector-actions-root" class="insp-card" data-item-id="${esc(item.id)}" data-item-repo="${esc(item.repository)}"${numAttr}>
        <span class="insp-label">Local terminal</span>
        <p class="insp-explain">Starts an interactive local CLI terminal inside the Sessions workspace for this item.</p>
        <div class="flex-row">
          <a class="btn btn-primary btn-sm" href="${sessionsHref}" data-launch-terminal data-item-id="${esc(item.id)}" data-item-repo="${esc(item.repository)}">${renderIcon("sessions", { size: 14 })} Launch Terminal Session</a>
          ${ghLink}
        </div>
      </section>

      ${repoActionsHtml}

      <details class="calm-details">
        <summary><span>Technical details</span><span class="muted">Commit, checks &amp; dossier metadata</span></summary>
        <div class="details-body stack-sm muted">
          ${item.headSha ? `<div>Head commit: <code>${esc(item.headSha.slice(0, 12))}</code></div>` : ""}
          ${item.pendingChecks.length > 0 ? `<div>Pending checks: ${esc(item.pendingChecks.join(", "))}</div>` : ""}
          ${item.dossierBranch ? `<div>Dossier branch: <code>${esc(item.dossierBranch)}</code></div>` : ""}
          ${item.checkpointSummary ? `<div>Checkpoint: ${esc(item.checkpointSummary)}</div>` : ""}
        </div>
      </details>
    </div>
  </aside>`;
}
