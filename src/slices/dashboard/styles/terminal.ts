export const TERMINAL_CSS = `
@layer components {
  .ac-term-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
    border: var(--border-w) solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface);
  }
  .ac-term-tabs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1);
    min-height: 2.25rem;
  }
  .ac-term-tab {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 2rem;
    padding: var(--space-1) var(--space-3);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--border);
    background: var(--surface-elevated);
    color: var(--text-secondary);
    font-size: var(--text-xs);
    font-weight: var(--fw-medium);
    cursor: pointer;
  }
  .ac-term-tab:hover { border-color: var(--edge); color: var(--text-primary); }
  .ac-term-tab.active {
    background: var(--accent-soft);
    border-color: var(--accent);
    color: var(--text-primary);
    font-weight: var(--fw-semibold);
  }
  .ac-term-stage {
    position: relative;
    min-height: 28rem;
    height: min(64dvh, 42rem);
    border-radius: var(--radius-md);
    border: var(--border-w) solid var(--border);
    background: var(--bg);
    overflow: hidden;
    padding: var(--space-2);
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: stretch;
  }
  .ac-term-stage .xterm { height: 100%; width: 100%; }
  .ac-term-parking { display: none; }
  .ac-term-pane { flex: 1 1 auto; min-height: 0; width: 100%; height: 100%; }
  .ac-term-empty, .ac-term-detached-note {
    text-align: center;
    color: var(--text-muted);
    font-size: var(--text-sm);
    padding: var(--space-6);
  }
  .ac-term-stage > .btn { align-self: center; }
  .ac-term-error {
    padding: var(--space-3) var(--space-4);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--tone-danger);
    background: var(--tone-danger-bg);
    color: var(--tone-danger);
    font-size: var(--text-sm);
  }
  .ac-term-error-tail {
    margin: var(--space-3);
    padding: var(--space-3);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--tone-danger);
    background: var(--surface);
    color: var(--tone-danger);
    font: var(--fw-regular) 0.78rem/1.45 var(--font-mono);
    max-height: 12rem;
    overflow: auto;
    white-space: pre-wrap;
  }
  .ac-term-popover {
    z-index: var(--z-popover);
    min-width: 15rem;
    max-width: min(92vw, 24rem);
    padding: var(--space-3);
    border-radius: var(--radius-md);
    background: var(--surface);
    border: var(--border-w) solid var(--edge);
    box-shadow: var(--highlight-inset), var(--elevation-2);
    display: grid;
    gap: var(--space-2);
  }
  .ac-term-popover input {
    min-height: 2rem;
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--edge);
    background: var(--bg);
    color: var(--text-primary);
    font-size: var(--text-sm);
  }
  .ac-term-history-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    font-size: var(--text-xs);
    color: var(--text-secondary);
  }
  .ac-term-modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    background: var(--scrim-bg);
    backdrop-filter: blur(5px);
    -webkit-backdrop-filter: blur(5px);
    display: grid;
    place-items: center;
    padding: var(--space-4);
  }
  .ac-term-modal {
    width: min(94vw, 45rem);
    max-height: 86dvh;
    overflow-y: auto;
    border-radius: var(--radius-lg);
    background: var(--surface);
    border: var(--border-w) solid var(--edge);
    box-shadow: var(--highlight-inset), var(--elevation-2);
    padding: var(--space-5);
  }
  .ac-term-modal-form {
    display: grid;
    gap: var(--space-3);
  }
  .ac-term-modal-form input,
  .ac-term-modal-form select,
  .ac-term-modal-form textarea {
    width: 100%;
    min-height: var(--control-h);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--edge);
    background: var(--bg);
    color: var(--text-primary);
    font-size: var(--text-sm);
  }
  .ac-term-modal-form textarea {
    min-height: 7.5rem;
    resize: vertical;
    line-height: 1.5;
  }
  .ac-modal-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: var(--space-2);
    padding-block-start: var(--space-2);
    border-block-start: var(--border-w) solid var(--border-hairline);
  }
  .ac-entity-prose {
    font-size: var(--text-sm);
    color: var(--text-secondary);
    line-height: 1.55;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: 16rem;
    overflow-y: auto;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    background: var(--surface);
    border: var(--border-w) solid var(--border-hairline);
  }
  .ac-activity-list { display: grid; gap: var(--space-2); }
  .ac-activity-item {
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    background: var(--surface);
    border: var(--border-w) solid var(--border-hairline);
    display: grid;
    gap: var(--space-1);
    font-size: var(--text-xs);
  }
  .ac-activity-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    color: var(--text-muted);
  }
  .ac-activity-body {
    color: var(--text-secondary);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    line-height: 1.45;
  }
  .ac-label-picker {
    display: grid;
    gap: var(--space-2);
    padding-block-start: var(--space-2);
    border-block-start: var(--border-w) solid var(--border-hairline);
  }
  .ac-label-chip {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    padding: 0.2rem var(--space-2);
    border-radius: var(--radius-pill);
    border: var(--border-w) solid var(--edge);
    background: var(--surface);
    color: var(--text-secondary);
    font-size: var(--text-xs);
    cursor: pointer;
  }
  .ac-label-chip[aria-pressed="true"] {
    background: var(--accent-soft);
    border-color: var(--accent);
    color: var(--text-primary);
    font-weight: var(--fw-semibold);
  }
  .ac-wf-panel {
    display: grid;
    gap: var(--space-2);
    padding-block-start: var(--space-2);
    border-block-start: var(--border-w) solid var(--border-hairline);
  }
  .ac-wf-panel select, .ac-wf-panel input {
    width: 100%;
    min-height: 2rem;
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--edge);
    background: var(--surface);
    color: var(--text-primary);
    font-size: var(--text-xs);
  }
  .ac-browse-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }
  .ac-browse-controls select {
    min-height: 2.15rem;
    padding: var(--space-1) var(--space-3);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--edge);
    background: var(--bg);
    color: var(--text-primary);
    font-size: var(--text-sm);
  }
  .ac-browse-controls select:first-child { flex: 1 1 16rem; min-width: 0; }
  .ac-issue-row-head {
    display: flex;
    flex-wrap: nowrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-3);
  }
  .ac-issue-row-title {
    flex: 1 1 auto;
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: var(--text-sm);
    line-height: 1.4;
    color: var(--text-primary);
  }
  .ac-issue-row-actions {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    flex: none;
    white-space: nowrap;
  }
  .ac-check-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-xs);
    background: var(--surface);
    border: var(--border-w) solid var(--border-hairline);
    font-size: var(--text-xs);
  }
  .ac-term-cwd-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .ac-term-cwd-row input { flex: 1 1 auto; min-width: 0; }
  .ac-term-fs-panel {
    display: grid;
    gap: var(--space-2);
    padding: var(--space-2);
    border: var(--border-w) solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-elevated);
  }
  .ac-term-fs-crumbs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1);
  }
  .ac-term-fs-list {
    display: grid;
    gap: var(--space-1);
    max-height: 11rem;
    overflow-y: auto;
  }
  .ac-term-fs-entry {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
  }
  .ac-term-opt-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-xs);
  }
  .ac-term-opt-row input[type="checkbox"] { width: auto; min-height: auto; }
  .ac-term-opt-danger { color: var(--tone-danger); }
  .ac-term-drift-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    font-size: var(--text-xs);
  }
  .ac-term-notice {
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--accent);
    background: var(--accent-soft);
    color: var(--text-primary);
    font-size: var(--text-xs);
  }
}
`;
