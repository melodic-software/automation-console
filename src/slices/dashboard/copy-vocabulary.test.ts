import assert from "node:assert/strict";
import test from "node:test";

import {
  categoryLabel,
  configStatusLabel,
  eventTypeLabel,
  formatGroupedInt,
  formatUsd,
  pluralize,
  renderTimeTag,
  signalLabelDescription,
  toneLabel,
  workflowDescription,
} from "./copy-vocabulary.ts";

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

test("pluralize handles singular, plural, custom plurals, negative, and non-finite counts", () => {
  assert.equal(pluralize(1, "repository", "repositories"), "1 repository");
  assert.equal(pluralize(0, "repository", "repositories"), "0 repositories");
  assert.equal(pluralize(4, "run"), "4 runs");
  assert.equal(pluralize(-1, "item"), "-1 item");
  assert.equal(pluralize(Number.NaN, "check"), "0 checks");
  assert.equal(pluralize(Number.POSITIVE_INFINITY, "span"), "0 spans");
  assert.equal(formatGroupedInt(12345), "12,345");
});

test("categoryLabel, eventTypeLabel, workflowDescription, signalLabelDescription, and tone/config labels map cleanly", () => {
  assert.equal(categoryLabel("pr-blocker"), "Blocked PR");
  assert.equal(categoryLabel("ci-hold-churn"), "Repeated CI holds");
  assert.equal(categoryLabel("custom_new-metric"), "Custom new metric");
  assert.equal(categoryLabel("   "), "");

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
  assert.deepEqual(configStatusLabel(false, false), { label: "Missing", tone: "neutral" });
  assert.deepEqual(configStatusLabel(true, true), { label: "Valid", tone: "ok" });
  assert.deepEqual(configStatusLabel(true, false), { label: "Invalid", tone: "warn" });
});

test("formatUsd formats zero, sub-cent (<$0.01), normal, and non-finite USD amounts", () => {
  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(-5), "$0.00");
  assert.equal(formatUsd(Number.NaN), "$0.00");
  assert.equal(formatUsd(0.004), "<$0.01");
  assert.equal(formatUsd(0.0099), "<$0.01");
  assert.equal(formatUsd(0.01), "$0.01");
  assert.equal(formatUsd(12.345), "$12.35");
});
