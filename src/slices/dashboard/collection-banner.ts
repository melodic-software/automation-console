import { renderTimeTag } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import type { MetricTone } from "./formatters.ts";
import { type Query, url } from "./query.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderMeterBarSvg } from "./svg-charts.ts";
import { renderBadge } from "./ui-primitives.ts";

const INTERVAL_CHOICES_SEC = [30, 60, 120, 300, 600, 900, 1800, 3600];

const PAUSE_BUTTON =
  '<button class="btn btn-danger btn-sm" name="enabled" value="off">Pause collection</button>';
const RESUME_BUTTON =
  '<button class="btn btn-primary btn-sm" name="enabled" value="on">Resume collection</button>';

function intervalLabel(sec: number): string {
  if (sec % 3600 === 0) return `${sec / 3600} h`;
  if (sec % 60 === 0) return `${sec / 60} min`;
  return `${sec} s`;
}

function settingsForm(q: Query, body: string, csrfToken?: string): string {
  const csrfField = csrfToken ? `<input type="hidden" name="_csrf" value="${esc(csrfToken)}">` : "";
  return `<form method="post" action="/settings" class="stack-sm"><input type="hidden" name="return" value="${url(q)}">${csrfField}${body}</form>`;
}

const ISO_TIMESTAMP_RE =
  /(resumes\s+)after\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)|(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/gu;

function formatBannerMessage(message: string): string {
  let result = "";
  let lastIdx = 0;
  for (const match of message.matchAll(ISO_TIMESTAMP_RE)) {
    const start = match.index ?? 0;
    result += esc(message.slice(lastIdx, start));
    const prefix = match[1] ?? "";
    const iso = match[2] ?? match[3] ?? match[0];
    result += `${esc(prefix)}${renderTimeTag(iso)}`;
    lastIdx = start + match[0].length;
  }
  result += esc(message.slice(lastIdx));
  return result;
}

export function collectionBanner(vm: Model, q: Query, csrfToken?: string): string {
  const c = vm.collection;
  if (!c || c.state === "active") return "";
  const collected = vm.snapshot.collector?.completedAt;
  const age = collected
    ? ` Last synced ${renderTimeTag(collected)}.`
    : " No data has been collected yet.";
  const isBudget = c.state === "budget-reserve";
  const title = isBudget ? "Paused: GitHub API budget reserve" : "Collection paused";
  const tone: MetricTone = isBudget ? "danger" : "warn";
  const action = isBudget ? "" : settingsForm(q, RESUME_BUTTON, csrfToken);
  return `<section class="collection-banner" role="status" aria-label="${esc(title)}" data-collection="${c.state}">${renderBadge(title, tone)}<p class="prose">${formatBannerMessage(c.message)}${age}</p>${action}</section>`;
}

function renderBudgetSummary(vm: Model): string {
  const b = vm.snapshot.budget;
  if (!b || b.limit === null || b.limit <= 0 || b.remaining === null) return "";
  const ratio = Math.max(0, Math.min(1, b.remaining / b.limit));
  const pct = Math.round(ratio * 100);
  const inReserve = vm.collection?.state === "budget-reserve";
  const tone: MetricTone = inReserve || pct < 15 ? "danger" : pct < 35 ? "warn" : "ok";
  const meter = renderMeterBarSvg(ratio, {
    tone,
    width: 240,
    height: 10,
    ariaLabel: "GitHub API remaining",
  });
  return `<div class="pop-section"><span class="pop-label">GitHub API Budget</span><div class="between"><small>${b.remaining} / ${b.limit} remaining</small><small class="${tone}">${pct}%</small></div>${meter}</div>`;
}

function collectionStateMeta(c: Model["collection"]): {
  readonly label: string;
  readonly tone: MetricTone;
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

export function renderCollectionPopover(vm: Model, q: Query, csrfToken?: string): string {
  const c = vm.collection;
  const synced = vm.snapshot.collector?.completedAt ?? vm.observedAt;
  const cycle = vm.snapshot.collector?.cycleCount ?? 0;
  const meta = collectionStateMeta(c);
  const refreshAction = c
    ? settingsForm(
        q,
        '<button class="btn btn-secondary btn-sm" name="action" value="refresh">Refresh now</button>',
        csrfToken,
      )
    : `<a class="btn btn-secondary btn-sm" href="${url(q)}" data-no-spa>Refresh now</a>`;
  const refreshRow = `<div class="pop-action-row">${refreshAction}<span id="snapshot-stale-pill" class="badge badge-warn" hidden>New data available</span></div>`;

  if (!c) {
    return `<div class="between"><div><p class="pop-title" id="live-popover-title">Snapshot status</p><small>Observed ${renderTimeTag(synced)}</small></div>${renderBadge(meta.label, meta.tone)}</div>${renderBudgetSummary(vm)}${refreshRow}`;
  }

  const options = renderIntervalOptions(Math.round(c.pollIntervalMs / 1_000));
  const toggleBtn = settingsForm(q, c.enabled ? PAUSE_BUTTON : RESUME_BUTTON, csrfToken);
  const intervalForm = settingsForm(
    q,
    `<label>Poll interval<select class="field-select" name="interval">${options}</select></label><button class="btn btn-secondary btn-sm">Save interval</button>`,
    csrfToken,
  );
  const resetForm =
    c.source === "app"
      ? settingsForm(
          q,
          '<button class="btn btn-ghost btn-sm" name="reset" value="1">Reset to configured defaults</button>',
          csrfToken,
        )
      : "";

  return `<div class="between"><div><p class="pop-title" id="live-popover-title">Collection status</p><small>Cycle #${cycle} · ${renderTimeTag(synced)}</small></div>${renderBadge(meta.label, meta.tone)}</div>${renderBudgetSummary(vm)}${refreshRow}${intervalForm}${toggleBtn}${resetForm}`;
}
