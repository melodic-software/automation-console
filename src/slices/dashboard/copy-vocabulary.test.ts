import assert from "node:assert/strict";
import test from "node:test";

import {
  categoryLabel,
  configStatusLabel,
  eventTypeLabel,
  formatCompactUsd,
  formatGroupedInt,
  formatPaginationRange,
  formatUsd,
  pluralize,
  renderTimeTag,
  signalLabelDescription,
  spendCategoryTone,
  statusBadgeLabel,
  toneLabel,
  workflowDescription,
} from "./copy-vocabulary.ts";
import { formatCompactCount, formatDurationMs } from "./formatters.ts";

test("renderTimeTag formats ISO timestamps, handles empty/whitespace fallbacks, and escapes HTML", () => {
  assert.equal(renderTimeTag(null), "Not reported");
  assert.equal(renderTimeTag(undefined), "Not reported");
  assert.equal(renderTimeTag("   ", "Unavailable"), "Unavailable");
  assert.equal(renderTimeTag("", "<script>x</script>"), "&lt;script&gt;x&lt;/script&gt;");
  assert.equal(
    renderTimeTag("2026-12-20T12:34:56.789Z"),
    '<time datetime="2026-12-20T12:34:56.789Z" title="2026-12-20T12:34:56.789Z">2026-12-20 12:34:56 UTC</time>',
  );
  const escaped = renderTimeTag('2026-12-20T00:00:00Z" onclick="alert(1)');
  assert.ok(escaped.includes("&quot;"));
  assert.ok(!escaped.includes('" onclick="'));
});

test("pluralize, pagination range, spendCategoryTone, and vocabulary labels map cleanly", () => {
  assert.equal(pluralize(1, "repository", "repositories"), "1 repository");
  assert.equal(pluralize(0, "repository", "repositories"), "0 repositories");
  assert.equal(pluralize(4, "run"), "4 runs");
  assert.equal(pluralize(-1, "item"), "-1 item");
  assert.equal(pluralize(Number.NaN, "check"), "0 checks");
  assert.equal(pluralize(Number.POSITIVE_INFINITY, "span"), "0 spans");
  assert.equal(formatGroupedInt(12_345), "12,345");
  assert.equal(formatPaginationRange(1, 24, 48), "1\u201324 of 48");
  assert.equal(formatPaginationRange(0, 0, 0), "0 of 0");
  assert.doesNotMatch(formatPaginationRange(1, 24, 48), /\u2014/u);

  assert.equal(categoryLabel("pr-blocker"), "Blocked PR");
  assert.equal(categoryLabel("ci-hold-churn"), "Repeated CI holds");
  assert.equal(categoryLabel("custom_new-metric"), "Custom new metric");
  assert.equal(categoryLabel("   "), "");

  assert.equal(spendCategoryTone("automation"), "ok");
  assert.equal(spendCategoryTone("evals"), "info");
  assert.equal(spendCategoryTone("maintenance"), "neutral");
  assert.equal(spendCategoryTone("OTHER"), "neutral");

  assert.equal(eventTypeLabel("stage.completed"), "Stage completed");
  assert.equal(eventTypeLabel("custom.event_name"), "Custom event name");

  assert.equal(
    workflowDescription(".github/workflows/on-pull-request-review.yml"),
    "Run pull request checks, review gates, and verdict synthesis.",
  );
  assert.equal(
    workflowDescription("custom-job.yml"),
    "Dispatch custom-job.yml via GitHub Actions.",
  );
  assert.equal(workflowDescription("  "), "Dispatch workflow via GitHub Actions.");

  assert.match(signalLabelDescription("owner-approved"), /owner approval/iu);
  assert.equal(signalLabelDescription("custom-label"), "Apply or remove label custom-label.");
  assert.equal(toneLabel("danger"), "Action needed");
  assert.equal(toneLabel("info"), "Info");
  assert.equal(statusBadgeLabel("pass"), "Pass");
  assert.equal(statusBadgeLabel("pending"), "Pending");
  assert.equal(statusBadgeLabel("info"), "Info");
  assert.deepEqual(configStatusLabel(false, false), { label: "Missing", tone: "neutral" });
  assert.deepEqual(configStatusLabel(true, true), { label: "Valid", tone: "ok" });
  assert.deepEqual(configStatusLabel(true, false), { label: "Invalid", tone: "warn" });
});

test("formatCompactCount, formatDurationMs, formatUsd, and formatCompactUsd handle extreme magnitudes", () => {
  assert.equal(formatCompactCount(0), "0");
  assert.equal(formatCompactCount(-0), "0");
  assert.equal(formatCompactCount(999), "999");
  assert.equal(formatCompactCount(1_000), "1.0k");
  assert.equal(formatCompactCount(999_999), "1.00M");
  assert.equal(formatCompactCount(999_950), "1.00M");
  assert.equal(formatCompactCount(1_500_000_000), "1.50B");
  assert.equal(formatCompactCount(999_995_000), "1.00B");
  assert.equal(formatCompactCount(2_500_000_000_000), "2.50T");
  assert.equal(formatCompactCount(999_995_000_000), "1.00T");
  assert.equal(formatCompactCount(-1_500), "-1.5k");
  assert.equal(formatCompactCount(-999_999), "-1.00M");
  assert.equal(formatCompactCount(Number.NaN), "0");

  assert.equal(formatDurationMs(-500), "0ms");
  assert.equal(formatDurationMs(0), "0ms");
  assert.equal(formatDurationMs(450), "450ms");
  assert.equal(formatDurationMs(1_500), "1.5s");
  assert.equal(formatDurationMs(90_000), "1.5m");
  assert.equal(formatDurationMs(7_200_000), "2.0h");
  assert.equal(formatDurationMs(3 * 86_400_000), "3.0d");
  assert.equal(formatDurationMs(365 * 86_400_000), "1.0y");
  assert.equal(formatDurationMs(730 * 86_400_000), "2.0y");
  assert.equal(formatDurationMs(null), "n/a");

  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(-5), "$0.00");
  assert.equal(formatUsd(Number.NaN), "$0.00");
  assert.equal(formatUsd(0.004), "<$0.01");
  assert.equal(formatUsd(0.01), "$0.01");
  assert.equal(formatUsd(12.345), "$12.35");

  assert.equal(formatCompactUsd(0), "$0.00");
  assert.equal(formatCompactUsd(9_999.99), "$9,999.99");
  assert.equal(formatCompactUsd(10_000), "$10.0k");
  assert.equal(formatCompactUsd(12_345_678.9), "$12.3M");
  assert.equal(formatCompactUsd(1_500_000_000), "$1.5B");
  assert.equal(formatCompactUsd(2_500_000_000_000), "$2.5T");
  assert.equal(formatCompactUsd(-42), "$0.00");
});
