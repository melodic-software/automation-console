/**
 * Persistent Mission-Control workspace shell: single 56px glass topbar,
 * left glass rail with non-heading group labels, accessible mobile drawer,
 * overlays (Live/Collection popover, Customize popover, Run Inspector drawer,
 * Cmd+K Command Palette, HIL confirmation dialog), and footer outside `<main>`.
 */

import { collectionBanner, renderCollectionPopover } from "./collection-banner.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { renderIcon } from "./icons.ts";
import { hidden, type Query, target, url } from "./query.ts";
import { ACCENT_REGISTRY, HUB_REGISTRY, OVERVIEW_WIDGET_REGISTRY } from "./registries.ts";
import type { HubDefinition, RenderExtras } from "./registry-types.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderSwitch } from "./ui-primitives.ts";

function renderCustomizePopover(q: Query): string {
  const themeBtns = (
    [
      ["dark", "Obsidian"],
      ["light", "Daylight"],
      ["auto", "System"],
    ] as const
  )
    .map(
      ([val, label]) =>
        `<button type="button" class="seg-btn" data-pref-key="theme" data-pref-value="${val}" aria-pressed="${q.theme === val}">${label}</button>`,
    )
    .join("");
  const accentBtns = ACCENT_REGISTRY.map(
    (a) =>
      `<button type="button" class="chip" data-pref-key="accent" data-pref-value="${a.accent}" aria-pressed="${q.accent === a.accent}">${esc(a.label)}</button>`,
  ).join("");
  const signalBtns = (
    [
      ["semantic", "Semantic"],
      ["monochrome", "Monochrome"],
    ] as const
  )
    .map(
      ([val, label]) =>
        `<button type="button" class="seg-btn" data-pref-key="signals" data-pref-value="${val}" aria-pressed="${q.signals === val}">${label}</button>`,
    )
    .join("");
  const densityBtns = (
    [
      ["compact", "Compact"],
      ["comfortable", "Comfortable"],
      ["spacious", "Spacious"],
    ] as const
  )
    .map(
      ([val, label]) =>
        `<button type="button" class="seg-btn" data-pref-key="density" data-pref-value="${val}" aria-pressed="${q.density === val}">${label}</button>`,
    )
    .join("");
  const widgets = OVERVIEW_WIDGET_REGISTRY.map((w) => {
    const toggle = renderSwitch({
      label: w.title,
      checked: w.defaultVisible,
      dataAttrs: { "widget-toggle": w.id },
      className: "switch-row",
    });
    return `<div class="between">${toggle}<div class="flex-row"><button type="button" class="btn btn-ghost btn-sm" data-widget-move="up" data-widget-id="${esc(w.id)}" aria-label="Move ${esc(w.title)} up">↑</button><button type="button" class="btn btn-ghost btn-sm" data-widget-move="down" data-widget-id="${esc(w.id)}" aria-label="Move ${esc(w.title)} down">↓</button></div></div>`;
  }).join("");

  return `<div id="customize-popover" class="popover" data-popover role="dialog" aria-labelledby="customize-popover-title" hidden>
    <div class="between"><p class="pop-title" id="customize-popover-title">Appearance</p><small>Saved locally</small></div>
    <div class="pop-section"><span class="pop-label">Theme</span><div class="segmented" role="group" aria-label="Theme">${themeBtns}</div></div>
    <div class="pop-section"><span class="pop-label">Accent</span><div class="chip-group" role="group" aria-label="Accent">${accentBtns}</div></div>
    <div class="pop-section"><span class="pop-label">Signals</span><div class="segmented" role="group" aria-label="Status signals">${signalBtns}</div></div>
    <div class="pop-section"><span class="pop-label">Density</span><div class="segmented" role="group" aria-label="Density">${densityBtns}</div></div>
    <div class="pop-section"><span class="pop-label">Overview widgets</span><div class="stack-sm">${widgets}</div></div>
  </div>`;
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
  const coll = vm.collection;
  const dotCls =
    !coll || coll.state === "active"
      ? "pulse-dot"
      : coll.state === "paused"
        ? "pulse-dot paused"
        : "pulse-dot warn";
  const pillText = coll
    ? coll.state === "active"
      ? `Live · ${Math.round(coll.pollIntervalMs / 1_000)}s`
      : coll.state === "paused"
        ? "Paused"
        : "Reserve"
    : "Snapshot";

  return `<header class="topbar" aria-label="Console controls">
    <div class="topbar-left">
      <button type="button" id="mobile-nav-toggle" class="btn btn-icon btn-ghost menu-toggle" aria-label="Toggle navigation menu" aria-expanded="false" aria-controls="topics">
        ${renderIcon("menu", { size: 18 })}
      </button>
      <a class="brand" href="${target(q, "overview")}">
        <span class="brand-mark" aria-hidden="true">${renderIcon("brand", { size: 14 })}</span>
        <span class="brand-text">${esc(vm.title)}</span>
      </a>
      <span class="crumb-sep" aria-hidden="true">/</span>
      <span id="topbar-hub-label" class="crumb-hub topbar-crumb">${esc(hub.label)}</span>
      <form class="scope-pill" method="get">
        ${hidden(q, ["repo", "page", "open"])}
        <label class="sr-only" for="scope-repo-select">Repository scope</label>
        <select id="scope-repo-select" class="field-select" name="repo" data-scope-select>${repoOptions}</select>
        <a class="scope-clear" href="${url(q, { repo: "", page: "1", open: "" })}" data-scope-clear aria-label="Clear repository filter"${q.repo ? "" : " hidden"}>×</a>
        <noscript><button class="btn btn-secondary btn-sm">Apply</button></noscript>
      </form>
    </div>
    <div class="topbar-right">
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

function renderRail(vm: Model, q: Query): string {
  const groups: readonly [HubDefinition<Model>["group"], string][] = [
    ["workspace", "Workspace"],
    ["operations", "Operations"],
    ["analytics", "Analytics"],
    ["system", "System"],
  ];
  const sections = groups
    .map(([groupKey, heading]) => {
      const items = HUB_REGISTRY.filter((h) => h.group === groupKey)
        .map((hub) => {
          const isCurrent = hub.id === q.hub;
          const current = isCurrent ? ' aria-current="page"' : "";
          const fleetTag = hub.fleetOnly ? '<span class="badge badge-neutral">Fleet</span>' : "";
          return `<li><a class="rail-link" href="${target(q, hub.id)}" data-hub="${hub.id}" data-hub-label="${esc(hub.label)}"${current}>${renderIcon(hub.id, { size: 16, active: isCurrent })}<span class="rail-link-label">${esc(hub.label)}</span>${fleetTag}</a></li>`;
        })
        .join("");
      return `<div><p class="rail-group-label">${heading}</p><ul class="rail-list">${items}</ul></div>`;
    })
    .join("");

  return `<div class="rail-backdrop" aria-hidden="true"></div>
  <nav id="topics" class="rail" aria-label="Workspace hubs" data-open="false" tabindex="-1">
    <div class="stack-sm">
      <div class="between rail-mobile-head">
        <span class="rail-group-label">Navigation</span>
        <button type="button" id="mobile-nav-close" class="btn btn-ghost btn-sm rail-close" aria-label="Close navigation menu">×</button>
      </div>
      ${sections}
    </div>
    <div class="rail-footer">
      <small>${vm.snapshot.status.repositories.length} repos · ${vm.snapshot.status.summary.totalPrs} open PRs</small>
      <a class="btn btn-ghost btn-sm" href="/report" data-no-spa>Static report <span class="glyph-arrow" aria-hidden="true">↗</span></a>
    </div>
  </nav>`;
}

function renderOverlays(): string {
  return `<div id="drawer-backdrop" class="drawer-backdrop" hidden></div>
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
      <label class="sr-only" for="cmdk-input">Search hubs, repositories, pull requests, and actions</label>
      <input id="cmdk-input" class="field-input flex-grow" type="search" autocomplete="off" placeholder="Jump to hub, repository, PR, or action…">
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
        <div class="shortcuts-row"><span>Open command palette</span><kbd class="kbd">⌘K</kbd></div>
        <div class="shortcuts-row"><span>Go to Overview</span><span><kbd class="kbd">g</kbd> <kbd class="kbd">o</kbd></span></div>
        <div class="shortcuts-row"><span>Go to PRs &amp; Checks</span><span><kbd class="kbd">g</kbd> <kbd class="kbd">p</kbd></span></div>
        <div class="shortcuts-row"><span>Go to Repos &amp; Config</span><span><kbd class="kbd">g</kbd> <kbd class="kbd">r</kbd></span></div>
        <div class="shortcuts-row"><span>Go to Delivery &amp; Trends</span><span><kbd class="kbd">g</kbd> <kbd class="kbd">d</kbd></span></div>
        <div class="shortcuts-row"><span>Go to Spend &amp; Waste</span><span><kbd class="kbd">g</kbd> <kbd class="kbd">s</kbd></span></div>
        <div class="shortcuts-row"><span>Go to Live &amp; HIL</span><span><kbd class="kbd">g</kbd> <kbd class="kbd">l</kbd></span></div>
        <div class="shortcuts-row"><span>Go to Diagnostics</span><span><kbd class="kbd">g</kbd> <kbd class="kbd">x</kbd></span></div>
        <div class="shortcuts-row"><span>Show keyboard shortcuts</span><kbd class="kbd">?</kbd></div>
        <div class="shortcuts-row"><span>Close dialog, drawer, or popover</span><kbd class="kbd">Esc</kbd></div>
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
  const initializing =
    vm.snapshot.collector !== null &&
    vm.snapshot.collector.discoveryMode !== "offline" &&
    (vm.snapshot.collector.cycleCount ?? 0) === 0;
  const styleHref = extras.stylesheetHref ?? "/styles.css";
  const clientScript = extras.liveConsole ? '<script type="module" src="/app.js"></script>' : "";
  const hilEnabled = Boolean(extras.hilEnabled);
  const footerMode = extras.liveConsole
    ? hilEnabled
      ? "Local console (HIL enabled)"
      : "Local console (read-only)"
    : "Read-only repository automation monitor";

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
  ${clientScript}
</head>
<body data-scope-repo="${esc(q.repo)}" data-hil-enabled="${hilEnabled ? "true" : "false"}"${initializing ? ' data-initializing="true"' : ""}>
  <a class="skip" href="#main">Skip to content</a>
  <div id="nav-progress" class="nav-progress-bar" aria-hidden="true" hidden></div>
  <div id="route-announcer" class="sr-only" aria-live="polite" aria-atomic="true"></div>
  ${renderTopBar(vm, q, hub, repos, extras)}
  ${collectionBanner(vm, q, extras.csrfToken)}
  <div class="shell">
    ${renderRail(vm, q)}
    <div class="main-wrap">
      <main id="main" tabindex="-1">${mainHtml}</main>
      <footer class="shell-footer">
        <span>${footerMode}</span>
        <div class="footer-links">
          <button type="button" class="btn btn-ghost btn-sm" data-open-shortcuts>${renderIcon("help", { size: 14 })} Shortcuts</button>
          <a href="${target(q, "diagnostics", { tab: "sources" })}">Data sources</a>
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
