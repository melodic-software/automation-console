export const ENTITY_INSPECTOR_CSS = `@layer components {
  .icon-sprite { display: none; }
  .tnum, .nav-count, .tab-count, .metric-value { font-variant-numeric: tabular-nums lining-nums; }
  .topbar { min-block-size: 2.75rem; }
  .rail-system { padding-block-start: var(--space-2); border-block-start: var(--border-w) solid var(--border); margin-block-end: var(--space-1); }
  .rail-system-btn { color: var(--text-muted); }
  .rail-system-btn[data-system-alert="true"] { color: var(--text-primary); }
  .running-pill {
    display: inline-flex; align-items: center; gap: var(--space-1); min-block-size: 1.875rem;
    padding: 0 var(--space-3); border-radius: var(--radius-pill); border: var(--border-w) solid var(--edge);
    background: transparent; color: var(--text-secondary); font-size: var(--text-xs); font-weight: var(--fw-medium);
  }
  .running-pill:hover { background: var(--surface-hover); color: var(--text-primary); }
  .running-pill[data-active="true"] { border-color: var(--tone-info); color: var(--tone-info); }
  .running-dot { inline-size: 6px; block-size: 6px; border-radius: var(--radius-pill); background: var(--text-muted); }
  .running-pill[data-active="true"] .running-dot { background: var(--tone-info); }
  .running-pop { min-inline-size: 18rem; max-inline-size: 24rem; }
  .running-pop-list { display: flex; flex-direction: column; gap: var(--space-1); margin-block: var(--space-2); }
  .running-pop-row {
    display: flex; align-items: center; justify-content: space-between; gap: var(--space-2);
    padding: var(--space-1) 0; border-block-end: var(--border-w) solid var(--border); font-size: var(--text-xs);
  }
  .system-hub-bar { padding-block-end: var(--space-2); border-block-end: var(--border-w) solid var(--border); }

  .overview-strip { border: var(--border-w) solid var(--border); border-radius: var(--radius-md); background: var(--surface); }
  :root[data-overview-strip="off"] .overview-strip { display: none; }
  .overview-strip-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr)); gap: var(--space-3); }

  .workspace-split.focus-expanded #main { display: none; }
  .workspace-split.focus-expanded .inspector-sheet {
    grid-column: 1 / -1; max-inline-size: none; inline-size: 100%; border-inline-start: 0;
  }
  .inspector-head-actions { display: inline-flex; align-items: center; gap: var(--space-1); flex-shrink: 0; }

  .review-tabs {
    display: flex; align-items: center; gap: var(--space-1);
    border-block-end: var(--border-w) solid var(--border); margin-block: var(--space-1) var(--space-2);
  }
  .review-tab {
    appearance: none; background: transparent; border: 0; border-block-end: 2px solid transparent;
    padding: var(--space-2) var(--space-3); color: var(--text-secondary); font-size: var(--text-xs); font-weight: var(--fw-medium);
    cursor: pointer;
  }
  .review-tab:hover { color: var(--text-primary); }
  .review-tab[aria-selected="true"] {
    color: var(--text-primary); font-weight: var(--fw-semibold); border-block-end-color: var(--accent);
  }
  .inspector-sheet,
  .inspector-sheet-body,
  .inspector-sheet-body > *,
  #entity-live-root,
  #entity-live-root > *,
  .review-tabpanel,
  .review-tabpanel > *,
  .insp-section,
  .ac-activity-list,
  .ac-activity-item {
    min-width: 0;
    max-width: 100%;
  }
  .inspector-sheet-body { overflow-x: hidden; }
  .review-tabpanel { display: flex; flex-direction: column; gap: var(--space-3); }
  .review-tabpanel[hidden] { display: none; }

  .evidence-media-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr)); gap: var(--space-3); }
  .evidence-card {
    border: var(--border-w) solid var(--border); border-radius: var(--radius-sm);
    background: var(--surface); overflow: hidden; display: flex; flex-direction: column;
  }
  .evidence-card-head {
    display: flex; align-items: center; justify-content: space-between; gap: var(--space-2);
    padding: var(--space-2) var(--space-3); border-block-end: var(--border-w) solid var(--border); font-size: var(--text-xs);
  }
  .evidence-video { display: block; inline-size: 100%; max-block-size: 22rem; background: var(--bg); }
  .evidence-thumb { display: block; inline-size: 100%; max-block-size: 18rem; object-fit: contain; background: var(--bg); }
  .evidence-doc-pre {
    margin: 0; padding: var(--space-3); max-block-size: 18rem; overflow: auto;
    font-family: var(--font-mono); font-size: var(--text-xs); line-height: 1.5; white-space: pre-wrap;
  }

  .md-render { display: flex; flex-direction: column; gap: var(--space-2); font-size: var(--text-sm); line-height: 1.55; min-width: 0; max-width: 100%; }
  .md-render h3, .md-render h4 { margin: var(--space-1) 0 0; font-size: var(--text-base); font-weight: var(--fw-semibold); overflow-wrap: anywhere; }
  .md-render p, .md-render li, .md-render a, .md-render code { margin: 0; min-width: 0; max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }
  .md-render ul { margin: 0; padding-inline-start: var(--space-5); display: flex; flex-direction: column; gap: var(--space-1); min-width: 0; max-width: 100%; }
  .md-render pre {
    margin: 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--border); background: var(--bg); overflow-x: auto; max-width: 100%; font-size: var(--text-xs);
  }
  .md-render pre code { overflow-wrap: normal; word-break: normal; }

  .diff-summary { display: flex; align-items: center; gap: var(--space-3); flex-wrap: wrap; font-size: var(--text-xs); color: var(--text-secondary); }
  .diff-file { border: var(--border-w) solid var(--border); border-radius: var(--radius-sm); overflow: hidden; min-width: 0; max-width: 100%; }
  .diff-file summary {
    display: flex; align-items: center; justify-content: space-between; gap: var(--space-2);
    padding: var(--space-2) var(--space-3); cursor: pointer; font-family: var(--font-mono); font-size: var(--text-xs);
    background: var(--surface); min-width: 0; max-width: 100%;
  }
  .diff-file summary > span:first-child { min-width: 0; flex: 1 1 auto; overflow-wrap: anywhere; }
  .diff-file summary > span:last-child { flex: 0 0 auto; white-space: nowrap; }
  .diff-patch {
    margin: 0; padding: var(--space-2) 0; overflow-x: auto; max-width: 100%; font-family: var(--font-mono);
    font-size: var(--text-xs); line-height: 1.45; border-block-start: var(--border-w) solid var(--border);
  }
  .diff-line { display: block; padding-inline: var(--space-3); white-space: pre; }
  .diff-line-add { background: var(--tone-ok-bg); color: var(--tone-ok); }
  .diff-line-del { background: var(--tone-danger-bg); color: var(--tone-danger); }
  .diff-line-hunk { color: var(--tone-info); }

  .check-fail-row {
    display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); flex-wrap: wrap;
    padding: var(--space-2) var(--space-3); border: var(--border-w) solid var(--border); border-radius: var(--radius-sm);
  }
  .check-fail-row.is-danger { border-color: var(--tone-danger); }
  .check-lock-reason { font-size: var(--text-xs); color: var(--tone-warn); display: inline-flex; align-items: center; gap: var(--space-1); }

  .decision-dock {
    position: sticky; inset-block-end: 0; z-index: var(--z-sticky);
    padding: var(--space-3) var(--space-4); border-block-start: var(--border-w) solid var(--border);
    background: var(--surface); display: flex; flex-direction: column; gap: var(--space-2);
  }
  .decision-dock-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); font-size: var(--text-xs); color: var(--text-secondary); }
  .decision-dock-actions { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
  .undo-inline-bar {
    display: flex; align-items: center; justify-content: space-between; gap: var(--space-2);
    padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--accent); background: var(--accent-soft); font-size: var(--text-xs);
  }
  .decision-overflow { position: relative; }
  .decision-overflow summary { list-style: none; }
  .decision-overflow-menu {
    position: absolute; inset-inline-end: 0; inset-block-end: calc(100% + var(--space-1));
    min-inline-size: 10rem; padding: var(--space-1); border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--edge); background: var(--surface-elevated);
    display: flex; flex-direction: column; gap: var(--space-1); z-index: var(--z-popover);
  }
  .decision-note-area { inline-size: 100%; min-block-size: 4.5rem; resize: vertical; }

  .ad-hoc-modal { max-inline-size: 38rem; inline-size: min(38rem, 94vw); }
  .ad-hoc-modal .confirm-body { max-block-size: 78dvh; overflow-y: auto; overscroll-behavior: contain; }
  .ad-hoc-prefetch { inline-size: 100%; min-block-size: 4rem; font-family: var(--font-mono); font-size: var(--text-xs); resize: vertical; }
  .ad-hoc-disclosure { border: var(--border-w) solid var(--border); border-radius: var(--radius-sm); background: var(--surface); }
  .ad-hoc-disclosure-btn {
    inline-size: 100%; justify-content: space-between; padding: var(--space-2) var(--space-3);
    border: 0; border-radius: var(--radius-sm); font-size: var(--text-xs); font-weight: var(--fw-medium);
  }
  .ad-hoc-advanced-panel {
    padding: 0 var(--space-3) var(--space-3); border-block-start: var(--border-w) solid var(--border);
    padding-block-start: var(--space-2);
  }
  .ad-hoc-advanced-panel[hidden] { display: none; }
  .ad-hoc-checkbox-row { display: inline-flex; align-items: center; gap: var(--space-2); cursor: pointer; font-size: var(--text-xs); }
  .cap-chip-grid { display: flex; flex-wrap: wrap; gap: var(--space-1); }
  .cap-chip {
    padding: var(--space-1) var(--space-3); border-radius: var(--radius-pill); border: var(--border-w) solid var(--edge);
    background: transparent; color: var(--text-secondary); font-size: var(--text-xs); cursor: pointer;
  }
  .cap-chip[aria-pressed="true"] {
    background: var(--accent); color: var(--ink); border-color: var(--accent); font-weight: var(--fw-semibold);
  }
  .ad-hoc-prompt { inline-size: 100%; min-block-size: 7rem; font-family: var(--font-mono); font-size: var(--text-xs); resize: vertical; }
  .run-artifacts-drawer {
    margin-block-start: var(--space-2); padding-block-start: var(--space-2);
    border-block-start: var(--border-w) solid var(--border); display: flex; flex-direction: column; gap: var(--space-2);
  }
  .run-artifact-row {
    display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); flex-wrap: wrap;
    padding: var(--space-1) 0; border-block-end: var(--border-w) solid var(--border); font-size: var(--text-xs);
  }

  .cmd-mark { background: var(--accent-soft); color: var(--text-primary); border-radius: var(--radius-xs); padding-inline: 1px; }
  .cmd-empty-box { display: grid; gap: var(--space-2); padding: var(--space-3); }
  .live-event-item { content-visibility: auto; contain-intrinsic-size: auto 72px; }

  .delegation-tree {
    border: var(--border-w) solid var(--border); border-radius: var(--radius-md);
    background: var(--surface-elevated); padding: var(--space-3); display: grid; gap: var(--space-2);
  }
  .delegation-rollup-svg { display: block; inline-size: 100%; block-size: 8px; border-radius: var(--radius-pill); overflow: hidden; }
  .tree-children {
    padding-inline-start: var(--space-3); margin-inline-start: var(--space-1);
    border-inline-start: 2px solid var(--border); display: grid; gap: var(--space-2);
  }
  .tree-node {
    display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); flex-wrap: wrap;
    padding: var(--space-2); border-radius: var(--radius-sm); background: var(--surface);
    border: var(--border-w) solid var(--border-hairline); font-size: var(--text-xs);
  }
  .tree-node:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .preview-card {
    display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3); min-width: 0; max-width: 100%;
    padding: var(--space-3) var(--space-4); border-radius: var(--radius-md);
    border: var(--border-w) solid var(--border); background: var(--surface-elevated);
  }
  .preview-artifact {
    display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-2); min-width: 0;
  }
  .preview-artifact + .preview-artifact {
    padding-block-start: var(--space-3); border-block-start: var(--border-w) solid var(--border);
  }
  .preview-row {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: var(--space-2); min-width: 0;
  }
  .preview-status-line {
    display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); min-width: 0;
  }
  .preview-title { font-size: var(--text-sm); font-weight: var(--fw-semibold); }
  .preview-dot {
    inline-size: 8px; block-size: 8px; border-radius: var(--radius-pill); flex-shrink: 0;
    background: var(--tone-ok); box-shadow: 0 0 0 3px var(--tone-ok-bg);
  }
  .preview-dot.is-warn { background: var(--tone-warn); box-shadow: 0 0 0 3px var(--tone-warn-bg); }
  .preview-primary-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); flex-shrink: 0; }
  .preview-url-pill {
    display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); min-width: 0;
    padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm);
    background: var(--surface); border: var(--border-w) solid var(--border);
    font-family: var(--font-mono); font-size: var(--text-xs); color: var(--text-secondary);
  }
  .preview-url-text {
    min-width: 0; flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .preview-url-actions { display: flex; align-items: center; gap: var(--space-1); flex-shrink: 0; }
  .preview-share-box {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-3);
    min-width: 0; padding: var(--space-3); border-radius: var(--radius-sm);
    background: var(--surface); border: var(--border-w) solid var(--border); font-size: var(--text-xs);
  }
  .preview-share-box[hidden] { display: none; }
  .preview-share-copy { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-1); min-width: 0; flex: 1 1 14rem; }

  .owner-actions-card {
    display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-2); min-width: 0; max-width: 100%;
    padding-block-start: var(--space-3); border-block-start: var(--border-w) solid var(--border);
  }
  .owner-actions-head {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: var(--space-2); font-size: var(--text-xs); color: var(--text-secondary);
  }
  .owner-actions-title { font-weight: var(--fw-semibold); }
  .owner-actions-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
  .owner-btn-ok { color: var(--tone-ok); border-color: var(--tone-ok); background: var(--tone-ok-bg); }
  .owner-btn-warn { color: var(--tone-warn); border-color: var(--tone-warn); background: var(--tone-warn-bg); }
  .owner-btn-danger { color: var(--tone-danger); border-color: var(--tone-danger); background: var(--tone-danger-bg); }
  .owner-actions-row button[aria-pressed="true"] {
    outline: 2px solid var(--accent); outline-offset: 1px; font-weight: var(--fw-semibold);
  }
  .owner-note-drawer { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-2); min-width: 0; }
  .owner-note-drawer[hidden] { display: none; }
  .owner-note-footer {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2);
  }
  .owner-as-issue-toggle { display: inline-flex; align-items: center; gap: var(--space-2); cursor: pointer; font-size: var(--text-xs); }
}`;
