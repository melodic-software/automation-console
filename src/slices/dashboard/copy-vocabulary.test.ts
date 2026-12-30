import assert from "node:assert/strict";
import test from "node:test";

import {
  categoryLabel,
  eventTypeLabel,
  formatCompactUsd,
  formatPaginationRange,
  formatUsd,
  pluralize,
  renderTimeTag,
  signalLabelDescription,
  spendCategoryTone,
  statusBadgeLabel,
  stripGraphqlNodeIds,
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

test("stripGraphqlNodeIds drops review thread ids with the space before them, in linear time", () => {
  assert.equal(
    stripGraphqlNodeIds("Open threads:  PRRT_a-1 \n PRRT_b2,  then  merge "),
    "Open threads:, then merge",
  );
  const spaced = `a${" ".repeat(65_536)}b`;
  const started = performance.now();
  assert.equal(stripGraphqlNodeIds(spaced), "a b");
  assert.ok(performance.now() - started < 250, "a long run of spaces must be read in linear time");
});

test("counts, page ranges, and labels without a vocabulary entry fall back to readable text", () => {
  assert.equal(pluralize(0, "repository", "repositories"), "0 repositories");
  assert.equal(pluralize(4, "run"), "4 runs");
  assert.equal(pluralize(-1, "item"), "-1 item");
  assert.equal(pluralize(Number.NaN, "check"), "0 checks");
  assert.equal(pluralize(Number.POSITIVE_INFINITY, "span"), "0 spans");
  assert.equal(formatPaginationRange(1, 24, 48), "1\u201324 of 48");
  assert.equal(formatPaginationRange(0, 0, 0), "0 of 0");

  assert.equal(categoryLabel("custom_new-metric"), "Custom new metric");
  assert.equal(categoryLabel("   "), "");
  assert.equal(eventTypeLabel("custom.event_name"), "Custom event name");
  assert.equal(
    workflowDescription("custom-job.yml"),
    "Dispatch custom-job.yml via GitHub Actions.",
  );
  assert.equal(workflowDescription("  "), "Dispatch workflow via GitHub Actions.");
  assert.equal(
    workflowDescription(".github/workflows/on-pull-request-review.yml"),
    workflowDescription("on-pull-request-review.yml"),
  );
  assert.equal(signalLabelDescription("custom-label"), "Apply or remove label custom-label.");

  assert.equal(spendCategoryTone("automation"), "ok");
  assert.equal(spendCategoryTone("evals"), "info");
  assert.equal(spendCategoryTone("OTHER"), "neutral");
  assert.equal(statusBadgeLabel("pending"), "Pending");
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
