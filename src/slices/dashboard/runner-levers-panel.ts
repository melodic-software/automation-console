import { HIL_CONFIG_FLAGS } from "../../shared/hil-hints.ts";
import {
  type OrgVariablesSummary,
  type RunnerFailoverTier,
  type RunnerRoleEntry,
  resolveFailoverRollbackTier,
  type SafetyBrakeEntry,
} from "../../shared/org-variables.ts";
import type { MetricTone } from "./formatters.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderBadge } from "./ui-primitives.ts";

const DEFAULT_FAILOVER_TARGET_TIERS: readonly string[] = Object.freeze([
  "tier-1",
  "tier-2",
  "tier-3",
]);

function tierTone(tier: RunnerFailoverTier): MetricTone {
  if (tier === "slim" || tier === "arm" || tier === "self-hosted") return "ok";
  if (tier === "mixed") return "warn";
  if (tier === "hosted-x64") return "info";
  return "neutral";
}

function tierLabel(tier: RunnerFailoverTier): string {
  if (tier === "hosted-x64") return "Hosted x64";
  if (tier === "self-hosted") return "Self-hosted";
  if (tier === "slim") return "Slim";
  if (tier === "arm") return "ARM";
  if (tier === "mixed") return "Mixed";
  return "Unknown";
}

function renderRunnerRoleRow(role: RunnerRoleEntry): string {
  return `<tr><th scope="row"><code>${esc(role.roleKey)}</code></th><td data-label="Variable"><code>${esc(role.name)}</code></td><td data-label="Value"><code>${esc(role.value)}</code></td><td data-label="Profile">${renderBadge(tierLabel(role.tier), tierTone(role.tier))}</td></tr>`;
}

function renderSafetyBrakeChip(brake: SafetyBrakeEntry): string {
  const tone: MetricTone = brake.active ? "warn" : "neutral";
  return `<span class="badge badge-${esc(tone)}" data-safety-brake="${esc(brake.name)}">${esc(brake.name)}=${esc(brake.value)}</span>`;
}

function renderFailoverQuickActions(orgVars: OrgVariablesSummary, hilEnabled: boolean): string {
  const workflow = orgVars.failoverWorkflow?.trim() ?? "";
  if (workflow === "") return "";
  if (!hilEnabled) {
    return `<p class="muted">Failover workflow <code>${esc(workflow)}</code> configured (read-only: start with <code>${esc(HIL_CONFIG_FLAGS)}</code> to enable 1-click failover/rollback).</p>`;
  }
  const repoAttr = orgVars.failoverRepository
    ? ` data-hil-failover-repo="${esc(orgVars.failoverRepository)}"`
    : "";
  const tiers = orgVars.failoverTargetTiers?.length
    ? orgVars.failoverTargetTiers
    : DEFAULT_FAILOVER_TARGET_TIERS;
  const rollbackTier = resolveFailoverRollbackTier(orgVars.failoverRollbackTier);
  const defaultTarget = tiers[0] ?? "tier-1";
  const tierOpts = tiers.map((tierId) => `<option value="${esc(tierId)}"></option>`).join("");
  return `<div class="hil-row" data-hil-failover-controls>
    <label>Target profile<input id="hil-failover-tier" class="field-input" type="text" list="hil-failover-tier-list" value="${esc(defaultTarget)}" maxlength="64"></label>
    <datalist id="hil-failover-tier-list">${tierOpts}</datalist>
    <label>Override reason<input id="hil-failover-reason" class="field-input" type="text" placeholder="e.g. budget-threshold" maxlength="200"></label>
    <label class="switch-row"><input id="hil-failover-dry-run" type="checkbox"><span>Dry run</span></label>
    <button type="button" id="hil-failover-btn" class="btn btn-primary btn-sm" data-hil-failover-action="failover" data-hil-failover-workflow="${esc(workflow)}"${repoAttr}>Switch runner profile</button>
    <button type="button" id="hil-rollback-btn" class="btn btn-secondary btn-sm" data-hil-failover-action="rollback" data-hil-failover-workflow="${esc(workflow)}" data-hil-rollback-tier="${esc(rollbackTier)}"${repoAttr}>Restore default profile</button>
    <span class="field-hint">Triggers <code>${esc(workflow)}</code> via GitHub Actions workflow dispatch.</span>
  </div>`;
}

export function renderRunnerLeversCard(
  orgVars: OrgVariablesSummary | null | undefined,
  hilEnabled: boolean,
): string {
  if (!orgVars) return "";
  const roleRows = orgVars.runnerRoles.map(renderRunnerRoleRow).join("");
  const brakesHtml =
    orgVars.safetyBrakes.length > 0
      ? orgVars.safetyBrakes.map(renderSafetyBrakeChip).join(" ")
      : '<span class="muted">No safety-brake variables matched configured prefixes.</span>';

  return `<section id="runner-levers-panel" class="card stack-sm" data-section="runner-levers" aria-labelledby="runner-levers-heading">
    <div class="card-head">
      <div>
        <h2 id="runner-levers-heading">Runner Profile &amp; Org-Var Levers</h2>
        <p class="muted">Org <code>${esc(orgVars.org)}</code> · prefixes: ${orgVars.prefixes.map((p) => `<code>${esc(p)}</code>`).join(", ")}</p>
      </div>
      ${renderBadge(`Active profile: ${tierLabel(orgVars.activeTier)}`, tierTone(orgVars.activeTier))}
    </div>
    ${orgVars.incomplete ? '<p class="muted" role="status">Incomplete: page limit reached, so some roles or safety brakes may be missing.</p>' : ""}
    <div class="table-wrap table-shell" tabindex="0">
      <table class="matrix">
        <caption class="sr-only">Runner Role Org Variables</caption>
        <thead><tr><th scope="col">Role</th><th scope="col">Variable</th><th scope="col">Value</th><th scope="col">Derived profile</th></tr></thead>
        <tbody>${roleRows || '<tr><td colspan="4" class="muted">No runner role variables matched.</td></tr>'}</tbody>
      </table>
    </div>
    <div class="stack-sm">
      <span class="muted">Safety-brake switches</span>
      <div class="badge-strip">${brakesHtml}</div>
    </div>
    ${renderFailoverQuickActions(orgVars, hilEnabled)}
  </section>`;
}
