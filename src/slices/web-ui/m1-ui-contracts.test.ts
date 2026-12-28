import assert from "node:assert/strict";
import test from "node:test";

import { buildDashboardViewModel, renderMonitor } from "../dashboard/index.ts";
import { createClientAssetRouter } from "./client-assets.ts";

function buildCalmSnapshot() {
  return {
    status: {
      schemaVersion: 1,
      observedAt: "2026-12-24T18:00:00Z",
      repositories: [
        {
          repository: "acme/web",
          observedAt: "2026-12-24T18:00:00Z",
          prCount: 1,
          readyCount: 1,
          waitingCount: 0,
          blockedCount: 0,
          frontierPr: 42,
          ciRegressions: [],
          ownerGatePendingPrs: [],
          openReadyIssues: 0,
          activeWipSlots: 1,
          maxConcurrent: 3,
          verdicts: [
            {
              number: 42,
              headSha: "abcdef0123456789abcdef0123456789abcdef01",
              status: "READY",
              tier: "ready",
              reasons: [],
              pendingChecks: [],
              ownerGatePending: false,
            },
          ],
          prTimestamps: [
            { number: 42, createdAt: "2026-12-24T17:00:00Z", title: "feat: calm review" },
          ],
        },
      ],
      summary: {
        repoCount: 1,
        totalPrs: 1,
        readyPrs: 1,
        waitingPrs: 0,
        blockedPrs: 0,
        ciRegressions: 0,
        ownerGatePendingPrs: 0,
      },
    },
  };
}

test("M1 calm 3+1 rail, slim topbar, SVG sprite, Runs hub, System 5-tab hub, and focus inspector render with zero inline styles", () => {
  const vm = buildDashboardViewModel(buildCalmSnapshot() as never, {
    generatedAt: "2026-12-24T18:00:00Z",
  });
  const inboxHtml = renderMonitor(vm, new URLSearchParams("view=needs-you&open=acme/web%2342"), {
    liveConsole: true,
    hilEnabled: true,
    nowMs: Date.parse("2026-12-24T18:01:00Z"),
  });

  assert.match(inboxHtml, /<svg class="icon-sprite" aria-hidden="true"><defs>/u);
  assert.match(inboxHtml, /id="ic-runs"/u);
  assert.match(inboxHtml, /id="running-runs-pill"/u);
  assert.match(inboxHtml, /id="topbar-run-task-btn"[^>]*data-open-ad-hoc-modal/u);
  assert.match(
    inboxHtml,
    /class="rail-list"[\s\S]*data-hub="needs-you"[\s\S]*data-hub="sessions"[\s\S]*data-hub="runs"/u,
  );
  assert.match(
    inboxHtml,
    /class="rail-system"[\s\S]*data-hub="system"[^>]*data-system-alert="false"/u,
  );
  assert.match(inboxHtml, /id="item-inspector-expand"[^>]*data-toggle-focus-expand/u);
  assert.match(inboxHtml, /id="entity-decision-dock" class="decision-dock" hidden/u);
  assert.doesNotMatch(inboxHtml, /\bstyle=/iu);

  const runsHtml = renderMonitor(vm, new URLSearchParams("view=runs"), {
    liveConsole: true,
    hilEnabled: true,
  });
  assert.match(runsHtml, /<h1>Runs<\/h1>/u);
  assert.match(runsHtml, /id="runs-new-task-btn"[^>]*data-open-ad-hoc-modal/u);
  assert.match(runsHtml, /id="tracked-runs-section"/u);
  assert.doesNotMatch(runsHtml, /\bstyle=/iu);

  const sysHtml = renderMonitor(vm, new URLSearchParams("view=system"), {
    liveConsole: true,
    hilEnabled: true,
  });
  assert.match(sysHtml, /<h1>System<\/h1>/u);
  assert.match(sysHtml, /Incidents/u);
  assert.match(sysHtml, /Fleet &amp; Levers/u);
  assert.match(sysHtml, /Spend &amp; Waste/u);
  assert.match(sysHtml, /Delivery &amp; Traces/u);
  assert.match(sysHtml, /Worktrees &amp; Diagnostics/u);
  assert.doesNotMatch(sysHtml, /\bstyle=/iu);

  const tracesHtml = renderMonitor(vm, new URLSearchParams("view=system&tab=traces"), {
    liveConsole: true,
    hilEnabled: true,
  });
  assert.match(
    tracesHtml,
    /id="topbar-hub-label"[^>]*>System \/ Delivery &amp; Traces \/ Correlated traces<\/span>/u,
  );
  assert.match(tracesHtml, /aria-label="Delivery views"[\s\S]*Correlated traces/u);
  assert.match(inboxHtml, /id="fleet-overview-strip"/u);
  assert.match(inboxHtml, /rel="modulepreload" href="\/app\/main\.js"/u);
  assert.match(inboxHtml, /Collector: OK/u);
  assert.match(inboxHtml, /shortcuts-disable-single-key/u);
  assert.match(runsHtml, /id="pause-events-btn"/u);
});

test("M1 client modules are served with an ETag and within the strict CSP", () => {
  const router = createClientAssetRouter();
  for (const mod of [
    "entity-evidence.js",
    "entity-decision-dock.js",
    "entity-sections.js",
    "entity-inspector.js",
    "ad-hoc-modal.js",
    "ad-hoc-modal-sections.js",
    "run-tracker.js",
    "delegation-tree.js",
    "prototype-preview.js",
    "prototype-preview-live.js",
  ]) {
    const asset = router.resolveAsset(`/app/${mod}`);
    assert.ok(asset && asset.status === 200, `expected 200 for /app/${mod}`);
    assert.ok(asset.etag?.startsWith('"sha256-'), `expected ETag for /app/${mod}`);
    assert.doesNotMatch(
      asset.body,
      /\.style\./u,
      `${mod} must not mutate .style.* under strict CSP`,
    );
    assert.doesNotMatch(asset.body, /innerHTML/u, `${mod} must not use innerHTML`);
  }

  const sections = router.resolveAsset("/app/entity-sections.js");
  assert.match(sections?.body ?? "", /Locked: protected deploy\/release check/u);
  const preview = router.resolveAsset("/app/prototype-preview.js");
  assert.doesNotMatch(preview?.body ?? "", /<iframe/u, "a preview must not embed a frame");
});
