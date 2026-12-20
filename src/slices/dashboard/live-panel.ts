/**
 * Hub 6 (Live & HIL): pure zero-I/O SSR containers for the SSE lifecycle stream,
 * searchable runs list, and semantic `<form><fieldset>` HIL controls wired by `client/*.js`.
 */

import { escapeHtml as esc } from "./section-renderers.ts";

export function renderLiveConsoleSection(
  repos: readonly string[],
  liveConsoleEnabled = true,
): string {
  const repoOptions = repos
    .map((repo) => `<option value="${esc(repo)}">${esc(repo)}</option>`)
    .join("");

  const hilBlock = liveConsoleEnabled
    ? `<div id="hil-controls" class="card stack-md hil-panel" data-hil-panel>
    <div class="between">
      <div>
        <h2>Human-in-the-Loop Controls</h2>
        <p id="hil-session-status" class="muted">Checking local session capabilities...</p>
      </div>
    </div>
    <div id="hil-forms-body" class="hil-grid">
      <form id="hil-dispatch-form" class="hil-form">
        <fieldset class="hil-fieldset">
          <legend>Dispatch workflow</legend>
          <div class="hil-row">
            <label>Repository<select id="hil-dispatch-repo">${repoOptions}</select></label>
            <label>Workflow<select id="hil-dispatch-workflow"></select></label>
            <label>Git ref<input id="hil-dispatch-ref" type="text" value="main" maxlength="128"></label>
            <label>Issue #<input id="hil-dispatch-issue" type="text" inputmode="numeric" placeholder="e.g. #42"></label>
            <label>PR #<input id="hil-dispatch-pr" type="text" inputmode="numeric" placeholder="e.g. #184"></label>
          </div>
          <div class="hil-actions">
            <button type="submit" id="hil-dispatch-btn" class="btn-primary" disabled>Dispatch workflow</button>
          </div>
        </fieldset>
      </form>
      <form id="hil-signal-form" class="hil-form">
        <fieldset class="hil-fieldset">
          <legend>Apply or remove signal</legend>
          <div class="hil-row">
            <label>Repository<select id="hil-signal-repo">${repoOptions}</select></label>
            <label>Target<select id="hil-signal-kind"><option value="issue">Issue</option><option value="pull_request">Pull request</option></select></label>
            <label>Number<input id="hil-signal-number" type="text" inputmode="numeric" placeholder="e.g. #42"></label>
            <label>Action<select id="hil-signal-action"><option value="add-label">Add label</option><option value="remove-label">Remove label</option><option value="set-field">Set issue field</option></select></label>
            <label id="hil-signal-label-wrap">Label<select id="hil-signal-label"></select></label>
            <div id="hil-signal-field-wrap" class="hil-row" hidden>
              <label>Field<select id="hil-signal-field"></select></label>
              <label>Value<select id="hil-signal-value"></select></label>
            </div>
          </div>
          <div class="hil-actions">
            <button type="submit" id="hil-signal-btn" class="btn-primary" disabled>Send signal</button>
          </div>
        </fieldset>
      </form>
    </div>
    <div id="hil-feedback" class="hil-feedback" role="status" aria-live="polite"></div>
  </div>`
    : `<div class="card between"><p class="muted">Read-only mode: start the server with <code>--hil-repo</code> to enable workflow dispatch and signal controls.</p></div>`;

  return `<section id="live-console" class="stack-md live-console" data-section="live-console" aria-labelledby="live-console-heading">
  <div class="between">
    <div>
      <h1 id="live-console-heading">Live &amp; HIL</h1>
      <p class="muted">Real-time stage transitions, local run artifacts, and guarded Human-in-the-Loop controls</p>
    </div>
    <div class="flex-row">
      <label class="flex-row muted"><input type="checkbox" data-live-all-repos> Show all repositories</label>
      <span id="sse-status" data-sse-status class="badge badge-neutral" role="status">Connecting...</span>
    </div>
  </div>
  <div class="live-grid">
    <div class="card stack-sm">
      <div class="between">
        <h2>Stage transitions</h2>
        <button type="button" id="events-jump-pill" class="btn-primary btn-sm" hidden>New events</button>
      </div>
      <div id="live-events-list" class="live-events" tabindex="0" role="region" aria-label="Stage transitions" aria-live="polite">
        <p class="note">Waiting for live lifecycle events...</p>
      </div>
    </div>
    <div class="card stack-sm">
      <div class="between">
        <h2>Discovered runs</h2>
        <button type="button" id="refresh-runs-btn" class="btn-secondary btn-sm">Refresh runs</button>
      </div>
      <div class="flex-row">
        <label class="sr-only" for="runs-search">Filter runs</label>
        <input id="runs-search" type="search" placeholder="Filter runs by ID, repo, or model" style="flex:1">
        <label class="sr-only" for="runs-status-filter">Status</label>
        <select id="runs-status-filter">
          <option value="">All statuses</option>
          <option value="failed">Failed</option>
          <option value="waiting-human">Waiting human</option>
          <option value="running">Running</option>
          <option value="completed">Completed</option>
        </select>
      </div>
      <div id="runs-list" class="live-events" tabindex="0" role="region" aria-label="Discovered runs">
        <p class="note">Loading recent runs...</p>
      </div>
    </div>
  </div>
  ${hilBlock}
</section>`;
}
