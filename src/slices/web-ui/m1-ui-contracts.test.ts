import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  buildDashboardViewModel,
  buildMonitorStylesheet,
  renderMonitor,
} from "../dashboard/index.ts";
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
  assert.doesNotMatch(inboxHtml, /Dossier branch:/u);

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

test("M1 client asset router serves entity-evidence, ad-hoc-modal, and run-tracker modules with zero inline style mutations", () => {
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

  const previewMod = router.resolveAsset("/app/prototype-preview.js");
  assert.ok(previewMod);
  assert.match(previewMod.body, /renderPreviewCard/u);
  assert.match(previewMod.body, /renderOwnerActionsCard/u);
  assert.doesNotMatch(previewMod.body, /<iframe|createPrototypeStage/u);
  const removedStageMod = router.resolveAsset("/app/prototype-stage-overlay.js");
  assert.equal(removedStageMod?.status, 404);
  const livePreviewMod = router.resolveAsset("/app/prototype-preview-live.js");
  assert.ok(livePreviewMod);
  assert.match(livePreviewMod.body, /export function resolvePreviewArtifacts/u);
  assert.match(livePreviewMod.body, /export function detectPreviewState/u);
  assert.doesNotMatch(livePreviewMod.body, /automation-preview:v1/u);

  const allPaths = router.listClientModulePaths();
  assert.ok(allPaths.some((p) => p.endsWith("delegation-tree.js")));
  assert.ok(allPaths.some((p) => p.endsWith("prototype-preview.js")));
  assert.ok(allPaths.some((p) => p.endsWith("prototype-preview-live.js")));
  assert.ok(!allPaths.some((p) => p.endsWith("prototype-stage-overlay.js")));
  assert.ok(allPaths.some((p) => p.endsWith("entity-evidence.js")));

  const evidence = router.resolveAsset("/app/entity-evidence.js");
  const decisionDock = router.resolveAsset("/app/entity-decision-dock.js");
  assert.ok(evidence && decisionDock);
  assert.match(evidence.body, /preload = "none"/u);
  assert.match(decisionDock.body, /\/api\/hil\/async-resume/u);
  assert.match(decisionDock.body, /Undo/u);
  assert.match(decisionDock.body, /Rejecting/u);

  const sections = router.resolveAsset("/app/entity-sections.js");
  assert.ok(sections);
  assert.match(sections.body, /\/api\/hil\/rerun-job/u);
  assert.match(sections.body, /role", "tablist"/u);
  assert.match(sections.body, /Locked: protected deploy\/release check/u);

  const modal = router.resolveAsset("/app/ad-hoc-modal.js");
  assert.ok(modal);
  assert.match(modal.body, /session\.repos/u);
  assert.doesNotMatch(modal.body, /session\.allowedRepositories/u);
  assert.match(modal.body, /simplify-code/u);
  assert.match(modal.body, /tidy-code/u);
  assert.match(modal.body, /scan-architecture/u);
  assert.match(modal.body, /doc-ablation/u);
  assert.match(modal.body, /retro-audit/u);
  assert.match(modal.body, /perf-hill-climb/u);
  assert.match(modal.body, /ad-hoc-agent\.yml/u);
  assert.match(modal.body, /\/api\/ad-hoc\/dispatch/u);
  assert.match(modal.body, /Pull request \(ready for review\)/u);

  const modalSections = router.resolveAsset("/app/ad-hoc-modal-sections.js");
  assert.ok(modalSections);
  assert.match(modalSections.body, /Context & Prefetch \(optional\)/u);
  assert.match(modalSections.body, /Advanced options/u);
  assert.match(modalSections.body, /aria-expanded/u);
  assert.match(modalSections.body, /Hold for human review \(needs-human\)/u);
  assert.match(modalSections.body, /MAX_PROMPT_CHARS = 4000/u);
  assert.match(modalSections.body, /MAX_PREFETCH_URLS_LEN = 4096/u);

  const css = buildMonitorStylesheet();
  assert.match(css, /\.review-tabpanel[\s\S]*min-width:\s*0;\s*max-width:\s*100%;/u);
  assert.match(css, /\.diff-file summary > span:first-child\s*\{[^}]*overflow-wrap:\s*anywhere;/u);
  assert.match(css, /@media \(max-width: 72rem\)\s*\{[\s\S]*\.matrix\.data-grid thead th/u);

  const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
  assert.equal(
    existsSync(path.join(repoRoot, ".claude", "skills", "verify-automation-console", "SKILL.md")),
    true,
  );
  assert.equal(existsSync(path.join(repoRoot, "features", "README.md")), true);

  const inspector = router.resolveAsset("/app/entity-inspector.js");
  const mainJs = router.resolveAsset("/app/main.js");
  assert.ok(inspector && mainJs);
  assert.match(inspector.body, /clearFocusExpanded/u);
  assert.match(inspector.body, /inspectorHooks\.showToast/u);
  assert.match(mainJs.body, /initEntityInspector\(\{\s*showToast\s*\}\)/u);
  assert.match(mainJs.body, /focus-expanded/u);

  const tracker = router.resolveAsset("/app/run-tracker.js");
  assert.ok(tracker);
  assert.match(tracker.body, /\/api\/hil\/cancel-run/u);
  assert.match(tracker.body, /\/api\/hil\/runs\//u);
  assert.match(tracker.body, /\/api\/hil\/artifacts\//u);

  const sharedDir = path.resolve(import.meta.dirname, "..", "..", "shared");
  assert.equal(existsSync(path.join(sharedDir, "work-lifecycle.ts")), true);
  assert.equal(existsSync(path.join(sharedDir, "dossier-lifecycle.ts")), false);
});
