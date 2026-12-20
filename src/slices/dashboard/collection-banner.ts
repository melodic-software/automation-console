/**
 * Live collection banner and top-bar popover controls for the monitor shell.
 * Zero I/O: forms POST to `/settings`, which validates and persists preferences.
 */

import { renderTimeTag } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { type Query, url } from "./query.ts";
import { escapeHtml as esc } from "./section-renderers.ts";

const INTERVAL_CHOICES_SEC = [30, 60, 120, 300, 600, 900, 1800, 3600];

function intervalLabel(sec: number): string {
  if (sec % 3600 === 0) return `${sec / 3600} h`;
  if (sec % 60 === 0) return `${sec / 60} min`;
  return `${sec} s`;
}

function settingsForm(q: Query, body: string, csrfToken?: string): string {
  const csrfField = csrfToken ? `<input type="hidden" name="_csrf" value="${esc(csrfToken)}">` : "";
  return `<form method="post" action="/settings" class="stack-sm"><input type="hidden" name="return" value="${url(q)}">${csrfField}${body}</form>`;
}

/**
 * Render the calm warning banner while collection is paused or waiting for the
 * GitHub API rate-limit reserve; returns empty string while collection is active.
 */
export function collectionBanner(vm: Model, q: Query, csrfToken?: string): string {
  const c = vm.collection;
  if (!c || c.state === "active") return "";
  const collected = vm.snapshot.collector?.completedAt;
  const age = collected
    ? ` Last synced ${renderTimeTag(collected)}.`
    : " No data has been collected yet.";
  const isBudget = c.state === "budget-reserve";
  const title = isBudget ? "Paused: GitHub API budget reserve" : "Collection paused";
  const tone = isBudget ? "danger" : "warn";
  const action = isBudget
    ? ""
    : settingsForm(
        q,
        `<button class="btn-primary btn-sm" name="enabled" value="on">Resume collection</button>`,
        csrfToken,
      );
  return `<section class="collection-banner" role="status" aria-label="${esc(title)}" data-collection="${c.state}"><span class="badge badge-${tone}">${esc(title)}</span><p class="prose">${esc(c.message)}${age}</p>${action}</section>`;
}

function renderBudgetSummary(vm: Model): string {
  const b = vm.snapshot.budget;
  if (!b || b.limit === null || b.limit <= 0 || b.remaining === null) return "";
  const pct = Math.max(0, Math.min(100, Math.round((b.remaining / b.limit) * 100)));
  const tone = pct < 15 ? "danger" : pct < 35 ? "warn" : "ok";
  return `<div class="pop-section"><span class="pop-label">GitHub API Budget</span><div class="between"><small>${b.remaining} / ${b.limit} remaining</small><small class="${tone}">${pct}%</small></div><div class="meter-track" role="meter" aria-label="GitHub API remaining" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><div class="meter-fill ${tone}" style="width:${pct}%"></div></div></div>`;
}

function collectionStateMeta(c: Model["collection"]): {
  readonly label: string;
  readonly tone: "ok" | "warn" | "danger" | "neutral";
} {
  if (!c) return { label: "Snapshot", tone: "neutral" };
  if (c.state === "active") return { label: "Active", tone: "ok" };
  if (c.state === "paused") return { label: "Paused", tone: "warn" };
  return { label: "Budget reserve", tone: "danger" };
}

function renderIntervalOptions(currentSec: number): string {
  const choices = INTERVAL_CHOICES_SEC.includes(currentSec)
    ? INTERVAL_CHOICES_SEC
    : [...INTERVAL_CHOICES_SEC, currentSec].sort((a, b) => a - b);
  return choices
    .map(
      (sec) =>
        `<option value="${sec}"${sec === currentSec ? " selected" : ""}>${intervalLabel(sec)}</option>`,
    )
    .join("");
}

/**
 * Render the compact top-bar Live & Collection popover body.
 */
export function renderCollectionPopover(vm: Model, q: Query, csrfToken?: string): string {
  const c = vm.collection;
  const synced = vm.snapshot.collector?.completedAt ?? vm.observedAt;
  const cycle = vm.snapshot.collector?.cycleCount ?? 0;
  const meta = collectionStateMeta(c);
  const refreshRow = `<div class="flex-row"><a class="btn btn-secondary btn-sm" href="${url(q)}">Refresh now</a><span id="snapshot-stale-pill" class="badge badge-warn" hidden>New data available</span></div>`;

  if (!c) {
    return `<div class="between"><div><h3>Snapshot status</h3><small>Observed ${renderTimeTag(synced)}</small></div><span class="badge badge-${meta.tone}">${meta.label}</span></div>${renderBudgetSummary(vm)}${refreshRow}`;
  }

  const options = renderIntervalOptions(Math.round(c.pollIntervalMs / 1000));
  const toggleBtn = c.enabled
    ? settingsForm(
        q,
        `<button class="btn-danger btn-sm" name="enabled" value="off">Pause collection</button>`,
        csrfToken,
      )
    : "";
  const intervalForm = settingsForm(
    q,
    `<label>Poll interval<select name="interval">${options}</select></label><button class="btn-secondary btn-sm">Save interval</button>`,
    csrfToken,
  );
  const resetForm =
    c.source === "app"
      ? settingsForm(
          q,
          `<button class="btn-ghost btn-sm" name="reset" value="1">Reset to configured defaults</button>`,
          csrfToken,
        )
      : "";

  return `<div class="between"><div><h3>Collection status</h3><small>Cycle #${cycle} · ${renderTimeTag(synced)}</small></div><span class="badge badge-${meta.tone}">${meta.label}</span></div>${renderBudgetSummary(vm)}${refreshRow}${intervalForm}${toggleBtn}${resetForm}`;
}
