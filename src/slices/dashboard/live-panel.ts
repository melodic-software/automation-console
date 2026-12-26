import type { OrgVariablesSummary } from "../../shared/org-variables.ts";
import { pluralize } from "./copy-vocabulary.ts";
import type { MetricTone } from "./formatters.ts";
import { renderDistributionBarSvg } from "./micro-viz.ts";
import { renderRunnerLeversCard } from "./runner-levers-panel.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderSwitch } from "./ui-primitives.ts";

export interface LiveOutcomeSegment {
  readonly label: string;
  readonly value: number;
  readonly tone: MetricTone;
}

export interface LiveOutcomeSummary {
  readonly scopeLabel?: string | undefined;
  readonly ariaLabel: string;
  readonly segments: readonly LiveOutcomeSegment[];
}

const DEFAULT_OUTCOMES: LiveOutcomeSummary = Object.freeze({
  ariaLabel: "Stage span outcome distribution",
  segments: Object.freeze([
    Object.freeze({ label: "Passed", value: 0, tone: "ok" as const }),
    Object.freeze({ label: "Failed", value: 0, tone: "danger" as const }),
  ]),
});

function renderOutcomeSummaryStrip(repoCount: number, outcomes?: LiveOutcomeSummary): string {
  const summary = outcomes && outcomes.segments.length > 0 ? outcomes : DEFAULT_OUTCOMES;
  const bar = renderDistributionBarSvg({
    ariaLabel: summary.ariaLabel,
    width: 240,
    height: 10,
    segments: summary.segments,
  });
  const legendItems = summary.segments
    .map(
      (seg) =>
        `<span class="viz-legend-item"><span class="viz-swatch ${esc(seg.tone)}" aria-hidden="true"></span>${esc(seg.label)} ${seg.value}</span>`,
    )
    .join("");
  const repoLabel = pluralize(repoCount, "monitored repository", "monitored repositories");
  const leftLabel = summary.scopeLabel ? `${summary.scopeLabel} · ${repoLabel}` : repoLabel;
  return `<div id="live-outcome-strip" class="viz-strip" aria-label="Live stream summary">
    <div class="between">
      <span class="muted">${esc(leftLabel)}</span>
      <div class="viz-legend">${legendItems}</div>
    </div>
    ${bar}
  </div>`;
}

function renderHilControls(repoOptions: string): string {
  return `<div id="hil-controls" class="card stack-md hil-panel" data-hil-panel>
    <div class="between">
      <div>
        <h2>Operator actions</h2>
        <p id="hil-session-status" class="muted">Checking local session capabilities…</p>
      </div>
    </div>
    <div id="hil-forms-body" class="hil-grid">
      <form id="hil-dispatch-form" class="hil-form">
        <fieldset class="hil-fieldset">
          <legend>Trigger GitHub Actions workflow</legend>
          <div class="hil-row">
            <label>Repository<select id="hil-dispatch-repo" class="field-select">${repoOptions}</select></label>
            <label>Workflow<select id="hil-dispatch-workflow" class="field-select"></select></label>
            <label>Git ref<input id="hil-dispatch-ref" class="field-input" type="text" value="main" maxlength="128"></label>
            <label>Issue #<input id="hil-dispatch-issue" class="field-input" type="text" inputmode="numeric" placeholder="e.g. #42"></label>
            <label>PR #<input id="hil-dispatch-pr" class="field-input" type="text" inputmode="numeric" placeholder="e.g. #184"></label>
          </div>
          <div class="hil-actions">
            <button type="submit" id="hil-dispatch-btn" class="btn btn-primary" aria-describedby="hil-dispatch-hint" disabled>Dispatch workflow</button>
            <span id="hil-dispatch-hint" class="field-hint">Requires an allowed repository (start with --hil-repo) and a selected workflow.</span>
          </div>
        </fieldset>
      </form>
      <form id="hil-signal-form" class="hil-form">
        <fieldset class="hil-fieldset">
          <legend>Apply or remove GitHub label</legend>
          <div class="hil-row">
            <label>Repository<select id="hil-signal-repo" class="field-select">${repoOptions}</select></label>
            <label>Target<select id="hil-signal-kind" class="field-select"><option value="issue">Issue</option><option value="pull_request">Pull request</option></select></label>
            <label>Number<input id="hil-signal-number" class="field-input" type="text" inputmode="numeric" placeholder="e.g. #42"></label>
            <label>Action<select id="hil-signal-action" class="field-select"><option value="add-label">Add label</option><option value="remove-label">Remove label</option><option value="set-field">Set issue field</option></select></label>
            <label id="hil-signal-label-wrap">Label<select id="hil-signal-label" class="field-select"></select></label>
            <div id="hil-signal-field-wrap" class="hil-row" hidden>
              <label>Field<select id="hil-signal-field" class="field-select"></select></label>
              <label>Value<select id="hil-signal-value" class="field-select"></select></label>
            </div>
          </div>
          <div class="hil-actions">
            <button type="submit" id="hil-signal-btn" class="btn btn-primary" aria-describedby="hil-signal-hint" disabled>Send signal</button>
            <span id="hil-signal-hint" class="field-hint">Requires an allowed repository (start with --hil-repo) and a numeric issue or PR target.</span>
          </div>
        </fieldset>
      </form>
    </div>
    <div id="hil-feedback" class="hil-feedback" role="status" aria-live="polite"></div>
  </div>`;
}

export function renderLiveConsoleSection(
  repos: readonly string[],
  hilEnabled = false,
  outcomes?: LiveOutcomeSummary,
  orgVariables?: OrgVariablesSummary | null,
): string {
  const repoOptions = repos
    .map((repo) => `<option value="${esc(repo)}">${esc(repo)}</option>`)
    .join("");
  const allReposSwitch = renderSwitch({
    label: "Show all repositories",
    checked: false,
    dataAttrs: { "live-all-repos": "" },
    className: "switch-row",
  });
  const leversBlock = renderRunnerLeversCard(orgVariables, hilEnabled);
  const hilBlock = hilEnabled
    ? renderHilControls(repoOptions)
    : `<div id="hil-controls" class="card between hil-panel" data-hil-panel data-hil-readonly="true"><p class="muted">Read-only mode: start the server with <code>--hil-repo</code> to enable workflow dispatch and signal controls.</p></div>`;

  return `<section id="live-console" class="stack-md live-console" data-section="live-console" aria-labelledby="live-console-heading">
  <div class="between">
    <div>
      <h2 id="live-console-heading">Live activity &amp; operator controls</h2>
      <p class="muted">Real-time stage transitions, local run artifacts, and guarded GitHub Actions and label controls</p>
    </div>
    <div class="flex-row">
      ${allReposSwitch}
      <span id="sse-status" data-sse-status class="badge badge-neutral" role="status">Connecting…</span>
    </div>
  </div>
  ${renderOutcomeSummaryStrip(repos.length, outcomes)}
  <div class="live-grid">
    <div class="card stack-sm">
      <div class="between">
        <h2>Stage transitions</h2>
        <div class="flex-row">
          <button type="button" id="events-jump-pill" class="btn btn-primary btn-sm" hidden>New events</button>
          <button type="button" id="pause-events-btn" class="btn btn-secondary btn-sm" aria-pressed="false">Pause live stream</button>
          <button type="button" id="clear-events-btn" class="btn btn-ghost btn-sm">Clear</button>
        </div>
      </div>
      <div id="live-events-list" class="live-events" tabindex="0" role="region" aria-label="Stage transitions" aria-live="polite" aria-busy="false">
        <p class="note">Waiting for live lifecycle events…</p>
      </div>
    </div>
    <div class="card stack-sm">
      <div class="between">
        <h2>Discovered runs</h2>
        <button type="button" id="refresh-runs-btn" class="btn btn-secondary btn-sm">Refresh runs</button>
      </div>
      <div class="flex-row live-controls-row">
        <label class="sr-only" for="runs-search">Filter runs</label>
        <input id="runs-search" class="field-input flex-grow" type="search" placeholder="Filter runs by ID, repo, or model…">
        <label class="sr-only" for="runs-status-filter">Status</label>
        <select id="runs-status-filter" class="field-select">
          <option value="">All statuses</option>
          <option value="failed">Failed</option>
          <option value="waiting-human">Waiting human</option>
          <option value="running">Running</option>
          <option value="completed">Completed</option>
          <option value="skipped">Skipped</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>
      <div id="runs-list" class="live-events" tabindex="0" role="region" aria-label="Discovered runs">
        <p class="note">Loading recent runs…</p>
      </div>
    </div>
  </div>
  ${leversBlock}
  ${hilBlock}
</section>`;
}
