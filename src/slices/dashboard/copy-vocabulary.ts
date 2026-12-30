import { escapeHtml } from "./escape.ts";
import { formatCompactUsd, formatInteger, formatUsd, type MetricTone } from "./formatters.ts";
import type { ToneKind } from "./registry-types.ts";

export { formatCompactUsd, formatUsd };

const TONE_LABELS: Readonly<Record<MetricTone, string>> = Object.freeze({
  ok: "Healthy",
  warn: "Watch",
  danger: "Action needed",
  info: "Info",
  neutral: "No data",
});

const STATUS_BADGE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  pass: "Pass",
  fail: "Fail",
  warn: "Warn",
  info: "Info",
  pending: "Pending",
  ok: "Ok",
  high: "High",
  medium: "Medium",
  low: "Low",
  error: "Error",
  skipped: "Skipped",
  cancelled: "Cancelled",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
});

const CATEGORY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "pr-age": "PR age",
  "pr-blocker": "Blocked PR",
  "draft-pr": "Draft PR",
  "ci-hold-churn": "Repeated CI holds",
  "lead-time": "Lead time",
  "perf-budget": "Slow checks",
  "runner-waste": "Runner waste",
  "harness-problems": "Harness problems",
  "merge-queue": "Merge queue",
  "revert-rate": "Revert & rework",
  "review-rounds": "Review rounds",
  "eval-baseline": "Eval baseline",
  tokens: "Token usage",
  automation: "Automation",
  evals: "Evals",
  maintenance: "Maintenance",
});

const SPEND_CATEGORY_TONES: Readonly<Record<string, MetricTone>> = Object.freeze({
  automation: "ok",
  evals: "info",
  maintenance: "neutral",
});

const EVENT_TYPE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "stage.queued": "Stage queued",
  "stage.started": "Stage started",
  "stage.progressed": "Stage progress",
  "stage.completed": "Stage completed",
  "stage.failed": "Stage failed",
  "human.action_required": "Human action required",
  "signal.applied": "Signal applied",
  "signal.removed": "Signal removed",
  "snapshot.updated": "Snapshot updated",
});

const WORKFLOW_DESCRIPTIONS: Readonly<Record<string, string>> = Object.freeze({
  "on-automation-event.yml": "Run one automation, chosen by the automation input.",
  "on-issue-triage.yml": "Classify an issue and evaluate work readiness.",
  "on-triage-explore.yml": "Gather repository context and produce an issue brief.",
  "on-work-implement.yml": "Run an implementation agent for an admitted work item.",
  "on-pull-request-review.yml": "Run pull request checks, review gates, and verdict synthesis.",
  "on-pull-request-unblock.yml": "Attempt automated remediation for CI or review blockers.",
  "on-pull-request-merge.yml": "Verify merge readiness and enqueue an approved pull request.",
  "on-scheduled-sweep.yml": "Run scheduled admission and repository hygiene checks.",
  "triage-work-item.yml": "Classify an issue and evaluate work readiness.",
  "explore.yml": "Gather repository context and produce an issue brief.",
  "implement-work-item.yml": "Run an implementation agent for an admitted work item.",
  "review-pull-request.yml": "Run pull request checks, review gates, and verdict synthesis.",
  "unblock-pull-request.yml": "Attempt automated remediation for CI or review blockers.",
  "merge-pull-request.yml": "Verify merge readiness and enqueue an approved pull request.",
  "admit-work-items.yml": "Admit ready issues into active work slots.",
});

const SIGNAL_LABEL_DESCRIPTIONS: Readonly<Record<string, string>> = Object.freeze({
  "owner-approved": "Record owner approval for a gated pull request or issue.",
  "automerge-ready": "Mark a pull request eligible for autonomous merge.",
  "needs-human-review": "Pause autonomous handling until a human reviews.",
  "ci-hold": "Hold merge progression while investigating CI stability.",
  "priority:high": "Elevate work item priority in the admission queue.",
  "work:paused": "Pause automated execution on this work item.",
  "blocked:upstream": "Mark blocked on an external or upstream dependency.",
});

export function sentenceCase(raw: string): string {
  const cleaned = raw.trim().replaceAll(/[-_.]+/gu, " ");
  if (!cleaned) return "";
  return `${cleaned.charAt(0).toUpperCase()}${cleaned.slice(1)}`;
}

export function toneLabel(tone: MetricTone): string {
  return TONE_LABELS[tone];
}

export function statusBadgeLabel(raw: string): string {
  const key = raw.trim().toLowerCase();
  return STATUS_BADGE_LABELS[key] ?? sentenceCase(raw);
}

export function categoryLabel(category: string): string {
  const key = category.trim().toLowerCase();
  return CATEGORY_LABELS[key] ?? sentenceCase(category);
}

export function spendCategoryTone(category: string): MetricTone {
  const key = category.trim().toLowerCase();
  return SPEND_CATEGORY_TONES[key] ?? "neutral";
}

export function configStatusLabel(
  hasConfig: boolean,
  valid: boolean,
): { readonly label: string; readonly tone: ToneKind } {
  if (!hasConfig) return Object.freeze({ label: "Missing", tone: "neutral" });
  return valid
    ? Object.freeze({ label: "Valid", tone: "ok" })
    : Object.freeze({ label: "Invalid", tone: "warn" });
}

export function eventTypeLabel(eventType: string): string {
  const key = eventType.trim().toLowerCase();
  return EVENT_TYPE_LABELS[key] ?? sentenceCase(eventType);
}

export function workflowDescription(workflowId: string): string {
  const trimmed = workflowId.trim();
  const base = trimmed.split("/").at(-1) ?? trimmed;
  return WORKFLOW_DESCRIPTIONS[base] ?? `Dispatch ${base || "workflow"} via GitHub Actions.`;
}

export function signalLabelDescription(label: string): string {
  const trimmed = label.trim();
  return SIGNAL_LABEL_DESCRIPTIONS[trimmed] ?? `Apply or remove label ${trimmed || "signal"}.`;
}

export function pluralize(count: number, singular: string, plural?: string): string {
  const safe = Number.isFinite(count) ? Math.trunc(count) : 0;
  const word = Math.abs(safe) === 1 ? singular : (plural ?? `${singular}s`);
  return `${formatInteger(safe)} ${word}`;
}

export function formatGroupedInt(value: number): string {
  return formatInteger(value);
}

export function formatPaginationRange(start: number, end: number, total: number): string {
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.trunc(total) : 0;
  if (safeTotal === 0) return "0 of 0";
  const safeStart = Math.max(1, Math.min(safeTotal, Math.trunc(start)));
  const safeEnd = Math.max(safeStart, Math.min(safeTotal, Math.trunc(end)));
  return `${formatInteger(safeStart)}\u2013${formatInteger(safeEnd)} of ${formatInteger(safeTotal)}`;
}

export function formatUtcDisplay(iso: string): string {
  return iso.replace("T", " ").replace(/(?:\.\d+)?Z$/u, " UTC");
}

export function renderTimeTag(iso: string | null | undefined, fallback = "Not reported"): string {
  const trimmed = typeof iso === "string" ? iso.trim() : "";
  if (!trimmed) return escapeHtml(fallback);
  const display = formatUtcDisplay(trimmed);
  return `<time datetime="${escapeHtml(trimmed)}" title="${escapeHtml(trimmed)}">${escapeHtml(display)}</time>`;
}

export function stripGraphqlNodeIds(text: string): string {
  return text
    .replace(/\s{2,}/gu, " ")
    .replace(/\s?\bPRRT_[A-Za-z0-9_-]+\b/gu, "")
    .trim();
}

export function truncateOnBoundary(text: string, maxLen = 90): string {
  if (text.length <= maxLen) return text;
  const slice = text.slice(0, maxLen - 1);
  const lastBreak = Math.max(slice.lastIndexOf(" "), slice.lastIndexOf(","));
  const cut = lastBreak >= Math.floor(maxLen * 0.6) ? slice.slice(0, lastBreak) : slice;
  return `${cut.replace(/[,;:\s-]+$/u, "")}…`;
}
