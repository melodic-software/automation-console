export const CALM_M1_CSS = `@layer components {
  .icon-sprite { display: none; }
  .tnum, .nav-count, .tab-count, .metric-value { font-variant-numeric: tabular-nums lining-nums; }
  .topbar { min-block-size: 2.75rem; }
  .rail-system { padding-block-start: 0.5rem; border-block-start: 1px solid var(--border); margin-block-end: 0.25rem; }
  .rail-system-btn { color: var(--text-muted); }
  .rail-system-btn[data-system-alert="true"] { color: var(--text-primary); }
  .running-pill {
    display: inline-flex; align-items: center; gap: 0.375rem; min-block-size: 1.875rem;
    padding: 0 0.625rem; border-radius: 999px; border: 1px solid var(--border);
    background: transparent; color: var(--text-secondary); font-size: 0.75rem; font-weight: 500;
  }
  .running-pill:hover { background: var(--surface-hover); color: var(--text-primary); }
  .running-pill[data-active="true"] { border-color: var(--info); color: var(--info); }
  .running-dot { inline-size: 6px; block-size: 6px; border-radius: 999px; background: var(--text-muted); }
  .running-pill[data-active="true"] .running-dot { background: var(--info); }
  .running-pop { min-inline-size: 18rem; max-inline-size: 24rem; }
  .running-pop-list { display: flex; flex-direction: column; gap: 0.375rem; margin-block: 0.5rem; }
  .running-pop-row {
    display: flex; align-items: center; justify-content: space-between; gap: 0.5rem;
    padding: 0.375rem 0; border-block-end: 1px solid var(--border); font-size: 0.8125rem;
  }
  .system-hub-bar { padding-block-end: 0.5rem; border-block-end: 1px solid var(--border); }

  .workspace-split.focus-expanded #main { display: none; }
  .workspace-split.focus-expanded .inspector-sheet {
    grid-column: 1 / -1; max-inline-size: none; inline-size: 100%; border-inline-start: 0;
  }
  .inspector-head-actions { display: inline-flex; align-items: center; gap: 0.25rem; flex-shrink: 0; }

  .review-tabs {
    display: flex; align-items: center; gap: 0.25rem;
    border-block-end: 1px solid var(--border); margin-block: 0.25rem 0.5rem;
  }
  .review-tab {
    appearance: none; background: transparent; border: 0; border-block-end: 2px solid transparent;
    padding: 0.5rem 0.75rem; color: var(--text-secondary); font-size: 0.8125rem; font-weight: 500;
    cursor: pointer;
  }
  .review-tab:hover { color: var(--text-primary); }
  .review-tab[aria-selected="true"] {
    color: var(--text-primary); font-weight: 600; border-block-end-color: var(--accent);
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
  .review-tabpanel { display: flex; flex-direction: column; gap: 0.75rem; }
  .review-tabpanel[hidden] { display: none; }

  .evidence-media-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr)); gap: 0.75rem; }
  .evidence-card {
    border: 1px solid var(--border); border-radius: var(--radius-sm, 6px);
    background: var(--surface); overflow: hidden; display: flex; flex-direction: column;
  }
  .evidence-card-head {
    display: flex; align-items: center; justify-content: space-between; gap: 0.5rem;
    padding: 0.5rem 0.75rem; border-block-end: 1px solid var(--border); font-size: 0.75rem;
  }
  .evidence-video { display: block; inline-size: 100%; max-block-size: 22rem; background: #000; }
  .evidence-thumb { display: block; inline-size: 100%; max-block-size: 18rem; object-fit: contain; background: var(--bg); }
  .evidence-doc-pre {
    margin: 0; padding: 0.75rem; max-block-size: 18rem; overflow: auto;
    font-family: var(--font-mono); font-size: 0.75rem; line-height: 1.5; white-space: pre-wrap;
  }

  .md-render { display: flex; flex-direction: column; gap: 0.5rem; font-size: 0.875rem; line-height: 1.55; min-width: 0; max-width: 100%; }
  .md-render h3, .md-render h4 { margin: 0.25rem 0 0; font-size: 0.9375rem; font-weight: 600; overflow-wrap: anywhere; }
  .md-render p, .md-render li, .md-render a, .md-render code { margin: 0; min-width: 0; max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }
  .md-render ul { margin: 0; padding-inline-start: 1.25rem; display: flex; flex-direction: column; gap: 0.25rem; min-width: 0; max-width: 100%; }
  .md-render pre {
    margin: 0; padding: 0.625rem 0.75rem; border-radius: var(--radius-sm, 6px);
    border: 1px solid var(--border); background: var(--bg); overflow-x: auto; max-width: 100%; font-size: 0.75rem;
  }
  .md-render pre code { overflow-wrap: normal; word-break: normal; }

  .diff-summary { display: flex; align-items: center; gap: 0.75rem; flex-wrap: wrap; font-size: 0.8125rem; color: var(--text-secondary); }
  .diff-file { border: 1px solid var(--border); border-radius: var(--radius-sm, 6px); overflow: hidden; min-width: 0; max-width: 100%; }
  .diff-file summary {
    display: flex; align-items: center; justify-content: space-between; gap: 0.5rem;
    padding: 0.5rem 0.75rem; cursor: pointer; font-family: var(--font-mono); font-size: 0.75rem;
    background: var(--surface); min-width: 0; max-width: 100%;
  }
  .diff-file summary > span:first-child { min-width: 0; flex: 1 1 auto; overflow-wrap: anywhere; }
  .diff-file summary > span:last-child { flex: 0 0 auto; white-space: nowrap; }
  .diff-patch {
    margin: 0; padding: 0.5rem 0; overflow-x: auto; max-width: 100%; font-family: var(--font-mono);
    font-size: 0.75rem; line-height: 1.45; border-block-start: 1px solid var(--border);
  }
  .diff-line { display: block; padding-inline: 0.75rem; white-space: pre; }
  .diff-line-add { background: var(--ok-bg); color: var(--ok); }
  .diff-line-del { background: var(--danger-bg); color: var(--danger); }
  .diff-line-hunk { color: var(--info); }

  .check-fail-row {
    display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap;
    padding: 0.5rem 0.625rem; border: 1px solid var(--border); border-radius: var(--radius-sm, 6px);
  }
  .check-fail-row.is-danger { border-color: var(--danger); }
  .check-lock-reason { font-size: 0.75rem; color: var(--warn); display: inline-flex; align-items: center; gap: 0.25rem; }

  .decision-dock {
    position: sticky; inset-block-end: 0; z-index: 4;
    padding: 0.75rem 1rem; border-block-start: 1px solid var(--border);
    background: var(--surface); display: flex; flex-direction: column; gap: 0.5rem;
  }
  .decision-dock-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; font-size: 0.75rem; color: var(--text-secondary); }
  .decision-dock-actions { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
  .decision-overflow { position: relative; }
  .decision-overflow summary { list-style: none; }
  .decision-overflow-menu {
    position: absolute; inset-inline-end: 0; inset-block-end: calc(100% + 0.375rem);
    min-inline-size: 10rem; padding: 0.25rem; border-radius: var(--radius-sm, 6px);
    border: 1px solid var(--border); background: var(--surface-elevated, var(--surface));
    display: flex; flex-direction: column; gap: 0.125rem; z-index: 10;
  }
  .decision-note-area { inline-size: 100%; min-block-size: 4.5rem; resize: vertical; }

  .ad-hoc-modal { max-inline-size: 38rem; inline-size: min(38rem, 94vw); }
  .cap-chip-grid { display: flex; flex-wrap: wrap; gap: 0.375rem; }
  .cap-chip {
    padding: 0.25rem 0.625rem; border-radius: 999px; border: 1px solid var(--border);
    background: transparent; color: var(--text-secondary); font-size: 0.75rem; cursor: pointer;
  }
  .cap-chip[aria-pressed="true"] {
    background: var(--accent); color: var(--ink, #071f1b); border-color: var(--accent); font-weight: 600;
  }
  .ad-hoc-prompt { inline-size: 100%; min-block-size: 7rem; font-family: var(--font-mono); font-size: 0.8125rem; resize: vertical; }
  .run-artifacts-drawer {
    margin-block-start: 0.5rem; padding-block-start: 0.5rem;
    border-block-start: 1px solid var(--border); display: flex; flex-direction: column; gap: 0.5rem;
  }
  .run-artifact-row {
    display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap;
    padding: 0.375rem 0; border-block-end: 1px solid var(--border); font-size: 0.8125rem;
  }
}`;
