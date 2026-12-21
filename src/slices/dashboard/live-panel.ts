/**
 * Hub 6 (Live & HIL): pure zero-I/O SSR containers for the SSE lifecycle stream,
 * searchable runs list, outcome distribution strip, and semantic `<form><fieldset>` HIL controls.
 */

import { pluralize } from "./copy-vocabulary.ts";
import { renderDistributionBarSvg } from "./micro-viz.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderSwitch } from "./ui-primitives.ts";

export interface LiveOutcomeCounts {
  readonly completed: number;
  readonly running: number;
  readonly waiting: number;
  readonly failed: number;
}

function renderOutcomeSummaryStrip(repoCount: number, outcomes?: LiveOutcomeCounts): string {
  const completed = outcomes?.completed ?? 0;
  const running = outcomes?.running ?? 0;
  const waiting = outcomes?.waiting ?? 0;
  const failed = outcomes?.failed ?? 0;
  const bar = renderDistributionBarSvg({
    ariaLabel: "Live run outcome distribution",
    width: 240,
    height: 10,
    segments: [
      { label: "Completed", value: completed, tone: "ok" },
      { label: "Running", value: running, tone: "info" },
      { label: "Waiting human", value: waiting, tone: "warn" },
      { label: "Failed", value: failed, tone: "danger" },
    ],
  });
  return `<div id="live-outcome-strip" class="viz-strip" aria-label="Live stream summary">
    <div class="between">
      <span class="muted">${esc(pluralize(repoCount, "monitored repository", "monitored repositories"))}</span>
      <div class="viz-legend">
        <span class="viz-legend-item"><span class="viz-swatch ok" aria-hidden="true"></span>Completed ${completed}</span>
        <span class="viz-legend-item"><span class="viz-swatch info" aria-hidden="true"></span>Running ${running}</span>
        <span class="viz-legend-item"><span class="viz-swatch warn" aria-hidden="true"></span>Waiting ${waiting}</span>
        <span class="viz-legend-item"><span class="viz-swatch danger" aria-hidden="true"></span>Failed ${failed}</span>
      </div>
    </div>
    ${bar}
  </div>`;
}

function renderHilControls(repoOptions: string): string {
  return `<div id="hil-controls" class="card stack-md hil-panel" data-hil-panel>
    <div class="between">
      <div>
        <h2>Human-in-the-Loop Controls</h2>
        <p id="hil-session-status" class="muted">Checking local session capabilities…</p>
      </div>
    </div>
    <div id="hil-forms-body" class="hil-grid">
      <form id="hil-dispatch-form" class="hil-form">
        <fieldset class="hil-fieldset">
          <legend>Dispatch workflow</legend>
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
          <legend>Apply or remove signal</legend>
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
  liveConsoleEnabled = true,
  outcomes?: LiveOutcomeCounts,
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
  const hilBlock = liveConsoleEnabled
    ? renderHilControls(repoOptions)
    : `<div class="card between"><p class="muted">Read-only mode: start the server with <code>--hil-repo</code> to enable workflow dispatch and signal controls.</p></div>`;

  return `<section id="live-console" class="stack-md live-console" data-section="live-console" aria-labelledby="live-console-heading">
  <div class="section-head">
    <div>
      <h1 id="live-console-heading">Live &amp; HIL</h1>
      <p class="muted">Real-time stage transitions, local run artifacts, and guarded Human-in-the-Loop controls</p>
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
        <button type="button" id="events-jump-pill" class="btn btn-primary btn-sm" hidden>New events</button>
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
        </select>
      </div>
      <div id="runs-list" class="live-events" tabindex="0" role="region" aria-label="Discovered runs">
        <p class="note">Loading recent runs…</p>
      </div>
    </div>
  </div>
  ${hilBlock}
</section>`;
}
