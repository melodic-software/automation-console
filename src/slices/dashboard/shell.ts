import { collectionBanner, renderCollectionPopover } from "./collection-banner.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { isCollectorInitializing } from "./formatters.ts";
import { renderIcon, renderIconSprite } from "./icons.ts";
import { renderInspectorSheet } from "./inspector-sheet.ts";
import { hidden, type Query, resolveBreadcrumbLabel, target, url } from "./query.ts";
import { renderLeftRail } from "./rail-shell.ts";
import { ACCENT_REGISTRY, HUB_REGISTRY } from "./registries.ts";
import type { HubDefinition, RenderExtras } from "./registry-types.ts";
import { escapeHtml as esc } from "./section-renderers.ts";

function renderSegButtons(
  key: "theme" | "signals" | "density" | "overviewStrip" | "singleKeyShortcuts",
  current: string,
  options: readonly (readonly [string, string])[],
): string {
  return options
    .map(
      ([val, label]) =>
        `<button type="button" class="seg-btn" data-pref-key="${key}" data-pref-value="${val}" aria-pressed="${current === val}">${label}</button>`,
    )
    .join("");
}

function renderCustomizePopover(q: Query): string {
  const themeBtns = renderSegButtons("theme", q.theme, [
    ["dark", "Obsidian"],
    ["light", "Daylight"],
    ["auto", "System"],
  ]);
  const accentBtns = ACCENT_REGISTRY.map(
    (a) =>
      `<button type="button" class="chip" data-pref-key="accent" data-pref-value="${a.accent}" aria-pressed="${q.accent === a.accent}">${esc(a.label)}</button>`,
  ).join("");
  const signalBtns = renderSegButtons("signals", q.signals, [
    ["semantic", "Semantic"],
    ["monochrome", "Monochrome"],
  ]);
  const densityBtns = renderSegButtons("density", q.density, [
    ["compact", "Compact"],
    ["comfortable", "Comfortable"],
    ["spacious", "Spacious"],
  ]);

  const overviewStripBtns = renderSegButtons("overviewStrip", "on", [
    ["on", "Show"],
    ["off", "Hide"],
  ]);
  const singleKeyBtns = renderSegButtons("singleKeyShortcuts", "on", [
    ["on", "Enabled"],
    ["off", "Disabled"],
  ]);

  return `<div id="customize-popover" class="popover" data-popover role="dialog" aria-labelledby="customize-popover-title" hidden>
    <div class="between"><p class="pop-title" id="customize-popover-title">Appearance</p><small>Saved locally</small></div>
    <div class="pop-section"><span class="pop-label">Theme</span><div class="segmented" role="group" aria-label="Theme">${themeBtns}</div></div>
    <div class="pop-section"><span class="pop-label">Accent</span><div class="chip-group" role="group" aria-label="Accent">${accentBtns}</div></div>
    <div class="pop-section"><span class="pop-label">Signals</span><div class="segmented" role="group" aria-label="Status signals">${signalBtns}</div></div>
    <div class="pop-section"><span class="pop-label">Density</span><div class="segmented" role="group" aria-label="Density">${densityBtns}</div></div>
    <div class="pop-section"><span class="pop-label">Overview strip</span><div class="segmented" role="group" aria-label="Overview strip">${overviewStripBtns}</div></div>
    <div class="pop-section"><span class="pop-label">Single-key shortcuts</span><div class="segmented" role="group" aria-label="Single-key shortcuts">${singleKeyBtns}</div></div>
  </div>`;
}

export function collectionPill(coll: Model["collection"]): {
  readonly dotCls: string;
  readonly pillText: string;
} {
  if (!coll) return { dotCls: "pulse-dot", pillText: "Snapshot" };
  if (coll.state === "active") {
    return {
      dotCls: "pulse-dot",
      pillText: `Live · ${Math.round((coll.effectivePollIntervalMs ?? coll.pollIntervalMs) / 1_000)}s`,
    };
  }
  if (coll.state === "paused") return { dotCls: "pulse-dot paused", pillText: "Paused" };
  return { dotCls: "pulse-dot warn", pillText: "Reserve" };
}

function renderTopBar(
  vm: Model,
  q: Query,
  hub: HubDefinition<Model>,
  repos: readonly string[],
  extras: RenderExtras,
): string {
  const repoOptions = [
    '<option value="">All repositories</option>',
    ...repos.map(
      (repo) =>
        `<option value="${esc(repo)}"${q.repo === repo ? " selected" : ""}>${esc(repo)}</option>`,
    ),
  ].join("");
  const { dotCls, pillText } = collectionPill(vm.collection);

  return `<header class="topbar" aria-label="Console controls">
    <div class="topbar-left">
      <button type="button" id="mobile-nav-toggle" class="btn btn-icon btn-ghost menu-toggle" aria-label="Toggle navigation menu" aria-expanded="false" aria-controls="topics">
        ${renderIcon("menu", { size: 18 })}
      </button>
      <a class="brand" href="${target(q, "needs-you")}">
        <span class="brand-mark" aria-hidden="true">${renderIcon("brand", { size: 14 })}</span>
        <span class="brand-text">${esc(vm.title)}</span>
      </a>
      <span class="crumb-sep" aria-hidden="true">/</span>
      <span id="topbar-hub-label" class="crumb-hub topbar-crumb">${esc(resolveBreadcrumbLabel(q.hub, q.tab, hub.label))}</span>
      <form class="scope-pill" method="get">
        ${hidden(q, ["repo", "page", "open"])}
        <label class="sr-only" for="scope-repo-select">Repository scope</label>
        <select id="scope-repo-select" class="field-select" name="repo" data-scope-select>${repoOptions}</select>
        <a class="scope-clear" href="${url(q, { repo: "", page: "1", open: "" })}" data-scope-clear aria-label="Clear repository filter"${q.repo ? "" : " hidden"}>×</a>
        <noscript><button class="btn btn-secondary btn-sm">Apply</button></noscript>
      </form>
    </div>
    <div class="topbar-right">
      <div class="popover-anchor">
        <button type="button" id="running-runs-pill" class="running-pill tnum" data-popover-trigger="running-runs-popover" data-active="false" aria-expanded="false" aria-controls="running-runs-popover" title="Active background runs">
          <span class="running-dot" aria-hidden="true"></span>
          <span id="running-runs-label">0 running</span>
        </button>
        <div id="running-runs-popover" class="popover running-pop" data-popover role="dialog" aria-labelledby="running-pop-title" hidden>
          <div class="between"><p class="pop-title" id="running-pop-title">Active cloud runs</p><a class="btn btn-ghost btn-sm" href="${target(q, "runs")}">All runs →</a></div>
          <div id="running-runs-pop-list" class="running-pop-list"><p class="muted">No active runs right now.</p></div>
        </div>
      </div>
      <button type="button" id="topbar-run-task-btn" class="btn btn-primary btn-sm" data-open-ad-hoc-modal data-task-repo="${esc(q.repo)}">${renderIcon("sparkles", { size: 14 })} + Run task</button>
      <button type="button" id="cmdk-trigger" class="cmd-trigger" aria-label="Search commands and pull requests">
        ${renderIcon("search", { size: 16 })}
        <span class="cmd-hint-text">Search…</span>
        <kbd class="kbd cmd-kbd">⌘K</kbd>
      </button>
      <div class="popover-anchor">
        <button type="button" id="collection-toggle" class="live-pill" data-popover-trigger="live-popover" aria-expanded="false" aria-controls="live-popover" aria-label="Collection status: ${esc(pillText)}">
          <span class="${dotCls}" aria-hidden="true"></span>
          <span class="live-pill-label">${esc(pillText)}</span>
        </button>
        <div id="live-popover" class="popover" data-popover role="dialog" aria-labelledby="live-popover-title" hidden>
          ${renderCollectionPopover(vm, q, extras.csrfToken)}
        </div>
      </div>
      <div class="popover-anchor">
        <button type="button" id="customize-toggle" class="btn btn-sm customize-trigger" data-popover-trigger="customize-popover" aria-expanded="false" aria-controls="customize-popover" aria-label="Customize appearance">
          ${renderIcon("sliders", { size: 16 })}
          <span class="customize-label">Customize</span>
        </button>
        ${renderCustomizePopover(q)}
      </div>
    </div>
  </header>`;
}

function renderOverlays(): string {
  const hubRows = HUB_REGISTRY.map(
    (h) =>
      `<div class="shortcuts-row"><span>Go to ${esc(h.label)}</span><span><kbd class="kbd">g</kbd> <kbd class="kbd">${h.chordKey}</kbd></span></div>`,
  ).join("\n        ");
  return `<div id="drawer-backdrop" class="drawer-backdrop" hidden></div>
  <div id="row-action-menu" class="row-menu" role="menu" aria-label="Row actions" hidden></div>
  <div id="run-inspector-drawer" class="drawer" role="dialog" aria-modal="true" aria-labelledby="inspector-title" hidden>
    <div class="drawer-head">
      <div>
        <h2 id="inspector-title">Run Inspector</h2>
        <div id="inspector-meta" class="drawer-meta"></div>
      </div>
      <button type="button" id="inspector-close-btn" class="btn btn-ghost btn-sm" aria-label="Close run inspector">Close</button>
    </div>
    <div class="drawer-toolbar">
      <div class="tabs" role="tablist" aria-label="Run inspector view">
        <button type="button" id="inspector-tab-transcript" class="tab-btn" role="tab" aria-selected="true" aria-controls="inspector-body">Transcript</button>
        <button type="button" id="inspector-tab-result" class="tab-btn" role="tab" aria-selected="false" aria-controls="inspector-body">Run Result</button>
      </div>
      <div class="flex-row">
        <button type="button" id="inspector-load-head-btn" class="btn btn-ghost btn-sm" hidden>Load from start</button>
        <button type="button" id="inspector-copy-btn" class="btn btn-secondary btn-sm">Copy</button>
      </div>
    </div>
    <div id="inspector-filter-bar" class="drawer-toolbar">
      <label class="sr-only" for="inspector-search">Search transcript</label>
      <input id="inspector-search" class="field-input flex-grow" type="search" placeholder="Filter transcript lines…">
      <div class="chip-group" role="group" aria-label="Line kind">
        <button type="button" class="chip" data-tx-kind="all" aria-pressed="true">All</button>
        <button type="button" class="chip" data-tx-kind="error" aria-pressed="false">Errors</button>
        <button type="button" class="chip" data-tx-kind="tool" aria-pressed="false">Tools</button>
        <button type="button" class="chip" data-tx-kind="message" aria-pressed="false">Messages</button>
      </div>
    </div>
    <div id="inspector-body" class="drawer-body" role="tabpanel" aria-labelledby="inspector-tab-transcript" tabindex="0"></div>
  </div>

  <dialog id="cmdk-dialog" class="modal" aria-label="Command palette">
    <div class="cmd-input-row">
      <label class="sr-only" for="cmdk-input">Search views, repositories, pull requests, and actions</label>
      <input id="cmdk-input" class="field-input flex-grow" type="search" autocomplete="off" placeholder="Jump to view, repository, PR, or action…">
      <button type="button" id="cmdk-close" class="btn btn-ghost btn-sm" aria-label="Close command palette"><span aria-hidden="true">×</span> Close</button>
    </div>
    <div id="cmdk-results" class="cmd-results" role="listbox" aria-label="Command results"></div>
  </dialog>

  <dialog id="hil-confirm-dialog" class="modal" aria-labelledby="hil-confirm-heading">
    <div class="confirm-body">
      <h2 id="hil-confirm-heading">Confirm action</h2>
      <p id="hil-confirm-summary" class="confirm-summary"></p>
      <div class="confirm-actions">
        <button type="button" id="hil-confirm-cancel" class="btn btn-secondary">Cancel</button>
        <button type="button" id="hil-confirm-ok" class="btn btn-primary">Confirm</button>
      </div>
    </div>
  </dialog>

  <dialog id="shortcuts-dialog" class="modal" aria-labelledby="shortcuts-title">
    <div class="confirm-body">
      <div class="between">
        <h2 id="shortcuts-title">Keyboard shortcuts</h2>
        <button type="button" id="shortcuts-close" class="btn btn-ghost btn-sm" aria-label="Close keyboard shortcuts"><span aria-hidden="true">×</span> Close</button>
      </div>
      <div class="shortcuts-list">
        <div class="shortcuts-row"><span>Focus filter or search</span><kbd class="kbd">/</kbd></div>
        <div class="shortcuts-row"><span>Open command palette (all 19 System views)</span><kbd class="kbd">Ctrl/⌘K</kbd></div>
        ${hubRows}
        <div class="shortcuts-row"><span>Deep jump: Fleet &amp; Levers</span><span><kbd class="kbd">g</kbd> <kbd class="kbd">h</kbd></span></div>
        <div class="shortcuts-row"><span>Deep jump: Pull requests</span><span><kbd class="kbd">g</kbd> <kbd class="kbd">p</kbd></span></div>
        <div class="shortcuts-row"><span>Deep jump: Delivery &amp; Traces</span><span><kbd class="kbd">g</kbd> <kbd class="kbd">d</kbd></span></div>
        <div class="shortcuts-row"><span>Deep jump: Collection health</span><span><kbd class="kbd">g</kbd> <kbd class="kbd">x</kbd></span></div>
        <div class="shortcuts-row"><span>Alias: Inbox / Runs</span><span><kbd class="kbd">g</kbd> <kbd class="kbd">n</kbd> / <kbd class="kbd">g</kbd> <kbd class="kbd">l</kbd></span></div>
        <div class="shortcuts-row"><span>Show keyboard shortcuts</span><kbd class="kbd">?</kbd></div>
        <div class="shortcuts-row"><span>Close dialog, drawer, or popover</span><kbd class="kbd">Esc</kbd></div>
      </div>
      <div class="between">
        <label class="switch-row">
          <input type="checkbox" id="shortcuts-disable-single-key" class="switch-input" role="switch" data-toggle-single-key>
          <span>Disable single-key shortcuts (WCAG 2.1.4)</span>
        </label>
      </div>
    </div>
  </dialog>

  <div id="toast-stack" class="toast-stack"></div>`;
}

interface ShellDocumentInput {
  readonly vm: Model;
  readonly q: Query;
  readonly hub: HubDefinition<Model>;
  readonly repos: readonly string[];
  readonly title: string;
  readonly mainHtml: string;
  readonly extras: RenderExtras;
}

export function renderShellDocument(input: ShellDocumentInput): string {
  const { vm, q, hub, repos, title, mainHtml, extras } = input;
  const initializing = isCollectorInitializing(vm.snapshot.collector);
  const styleHref = extras.stylesheetHref ?? "/styles.css";
  const preloadLinks = extras.liveConsole
    ? [
        "/app/main.js",
        "/app/overlays.js",
        "/app/prefs.js",
        "/app/navigation.js",
        "/app/shortcuts.js",
        "/app/command-palette.js",
      ]
        .map((href) => `<link rel="modulepreload" href="${href}">`)
        .join("\n  ")
    : "";
  const clientScript = extras.liveConsole ? '<script type="module" src="/app.js"></script>' : "";
  const hilEnabled = Boolean(extras.hilEnabled);
  const footerMode = extras.liveConsole
    ? hilEnabled
      ? "Local console (actions enabled)"
      : "Local console (read-only)"
    : "Read-only repository automation monitor";
  const build = extras.build;
  const buildBadge = build?.bootedCommit
    ? build.stale && build.headCommit
      ? ` <span class="badge badge-warn" title="Running ${esc(build.bootedCommit)}; checkout is at ${esc(build.headCommit)}">Update ready (${esc(build.bootedCommit)} -> ${esc(build.headCommit)})</span>`
      : ` <span class="meta-chip" title="Running commit ${esc(build.bootedCommit)} (started ${esc(build.startedAt)})">${esc(build.bootedCommit)}</span>`
    : "";
  const inspectorHtml = renderInspectorSheet(vm, q);
  const inspectorOpen = !inspectorHtml.includes(" hidden></aside>");

  return `<!doctype html>
<html lang="en" data-theme="${esc(q.theme)}" data-accent="${esc(q.accent)}" data-signals="${esc(q.signals)}" data-density="${esc(q.density)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="dark light">
  <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0d1117">
  <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f8fafc">
  <title>${esc(title)}</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="stylesheet" href="${esc(styleHref)}">
  ${preloadLinks}
  ${clientScript}
</head>
<body data-scope-repo="${esc(q.repo)}" data-hil-enabled="${hilEnabled ? "true" : "false"}"${initializing ? ' data-initializing="true"' : ""}>
  ${renderIconSprite()}
  <a class="skip" href="#main">Skip to content</a>
  <div id="nav-progress" class="nav-progress-bar" aria-hidden="true" hidden></div>
  <div id="route-announcer" class="sr-only" aria-live="polite" aria-atomic="true"></div>
  ${renderTopBar(vm, q, hub, repos, extras)}
  ${collectionBanner(vm, q, extras.csrfToken)}
  <div class="shell">
    ${renderLeftRail(vm, q, extras)}
    <div class="main-wrap">
      <div class="workspace-split${inspectorOpen ? " inspector-open" : ""}">
        <main id="main" tabindex="-1">${mainHtml}</main>
        ${inspectorHtml}
      </div>
      <footer class="shell-footer">
        <span class="flex-row">${footerMode}${buildBadge}</span>
        <div class="footer-links">
          <button type="button" class="btn btn-ghost btn-sm" data-open-shortcuts>${renderIcon("help", { size: 14 })} Shortcuts</button>
          <a href="${target(q, "system", { tab: "sources" })}">Data sources</a>
          <a href="/report" data-no-spa>Static report</a>
          <a href="/api/state" data-no-spa>JSON API</a>
          <a href="/healthz" data-no-spa>Health</a>
        </div>
      </footer>
    </div>
  </div>
  ${renderOverlays()}
</body>
</html>`;
}
