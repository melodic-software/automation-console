/**
 * Overlay layer styles: top-bar Live/Collection and Customize popovers,
 * Cmd+K Command Palette dialog, Slide-Over Run Inspector Drawer,
 * HIL Confirmation dialog, and live toast stack.
 */

export const OVERLAYS_CSS = `
@layer overlays {
  .popover-anchor { position: relative; }
  .popover {
    position: absolute;
    inset-block-start: calc(100% + 0.5rem);
    inset-inline-end: 0;
    width: min(92vw, 22.5rem);
    z-index: 90;
    background: var(--surface);
    border: 1px solid var(--edge);
    border-radius: var(--radius-lg);
    padding: 1rem;
    box-shadow: var(--elevation-2);
    display: grid;
    gap: 0.85rem;
  }
  .popover[hidden], .drawer[hidden], .drawer-backdrop[hidden] { display: none !important; }
  .pop-section { display: grid; gap: 0.42rem; }
  .pop-label {
    font-size: var(--text-xs);
    font-weight: 650;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
  }
  .segmented {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: 1fr;
    gap: 0.25rem;
    padding: 0.2rem;
    border-radius: var(--radius-sm);
    background: var(--surface-elevated);
    border: 1px solid var(--border);
  }
  .seg-btn {
    min-height: 2rem;
    border: 1px solid transparent;
    border-radius: 4px;
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--text-xs);
    font-weight: 560;
  }
  .seg-btn[aria-pressed="true"] {
    background: var(--surface);
    border-color: var(--edge);
    color: var(--text-primary);
    font-weight: 640;
  }

  /* Compact Top-Bar Live Pill & Command Trigger */
  .cmd-trigger, .live-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    min-height: 2.1rem;
    padding-inline: 0.65rem;
    border-radius: var(--radius-sm);
    border: 1px solid var(--edge);
    background: var(--surface-elevated);
    color: var(--text-primary);
    font-size: var(--text-xs);
    font-weight: 560;
    cursor: pointer;
    white-space: nowrap;
  }
  .live-pill { border-radius: var(--radius-pill); }
  @media (max-width: 36rem) {
    .menu-toggle, .cmd-trigger, .live-pill, .customize-trigger {
      min-width: 2.75rem;
      min-height: 2.75rem;
      height: 2.75rem;
      padding-inline: 0.5rem;
      justify-content: center;
    }
  }
  .pulse-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--tone-ok);
    flex: none;
  }
  .pulse-dot.paused { background: var(--tone-danger); }
  .pulse-dot.warn { background: var(--tone-warn); }
  .kbd {
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    padding: 0.08rem 0.35rem;
    border-radius: 4px;
    background: var(--surface);
    border: 1px solid var(--border);
    color: var(--text-secondary);
  }

  /* Slide-Over Run Inspector Drawer (No Orphan Leading Dot Wrap) */
  .drawer-backdrop {
    position: fixed;
    inset: 0;
    z-index: 100;
    background: rgba(0, 0, 0, 0.54);
    backdrop-filter: blur(4px);
    -webkit-backdrop-filter: blur(4px);
  }
  .drawer {
    position: fixed;
    inset-block: 0;
    inset-inline-end: 0;
    width: min(96vw, 40rem);
    z-index: 110;
    background: var(--surface);
    border-inline-start: 1px solid var(--edge);
    box-shadow: var(--elevation-2);
    display: flex;
    flex-direction: column;
  }
  .drawer-head {
    padding: 1rem 1.2rem;
    border-block-end: 1px solid var(--border);
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.75rem;
  }
  .drawer-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.3rem 0.65rem;
    font: 500 var(--text-xs)/1.4 var(--font-mono);
    color: var(--text-muted);
    margin-block-start: 0.25rem;
  }
  .drawer-meta-item, .meta-chip {
    display: inline-flex;
    align-items: center;
    padding: 0.08rem 0.42rem;
    border-radius: 4px;
    background: var(--surface-elevated);
    border: 1px solid var(--border);
    white-space: nowrap;
  }
  .inspector-summary {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr));
    gap: 0.55rem 0.9rem;
    padding: 0.75rem;
    border-radius: var(--radius-sm);
    background: var(--surface-elevated);
    border: 1px solid var(--border);
  }
  .inspector-summary dt { font-size: var(--text-xs); color: var(--text-muted); }
  .inspector-summary dd { font-size: var(--text-sm); font-weight: 600; }
  .drawer-toolbar {
    padding: 0.72rem 1.2rem;
    border-block-end: 1px solid var(--border);
    background: var(--surface-elevated);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.55rem;
  }
  .drawer-body {
    flex: 1;
    overflow-y: auto;
    padding: 1rem 1.2rem;
    display: grid;
    gap: 0.6rem;
    align-content: start;
  }
  .log-line, .tx-line {
    padding: 0.55rem 0.75rem;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    border-inline-start: 3px solid var(--edge);
    background: var(--surface-elevated);
    font: 400 0.8rem/1.48 var(--font-mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .log-line.tool, .tx-tool { border-inline-start-color: var(--accent); }
  .log-line.error, .tx-error { border-inline-start-color: var(--tone-danger); background: var(--tone-danger-bg); }
  .log-line.message, .tx-message { border-inline-start-color: var(--tone-ok); }

  /* Native <dialog> Modals (Command Palette & HIL Confirmation) */
  dialog.modal {
    padding: 0;
    border: 1px solid var(--edge);
    border-radius: var(--radius-lg);
    background: var(--surface);
    color: var(--text-primary);
    box-shadow: var(--elevation-2);
    width: min(94vw, 36rem);
    max-height: 82dvh;
    overflow: hidden;
  }
  dialog.modal::backdrop { background: rgba(0, 0, 0, 0.58); backdrop-filter: blur(5px); }
  .cmd-input-row {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.8rem 1rem;
    border-block-end: 1px solid var(--border);
  }
  .cmd-input-row input { flex: 1; border: 0; background: transparent; min-height: 2rem; padding: 0; }
  .cmd-results { overflow-y: auto; padding: 0.5rem; display: grid; gap: 0.2rem; max-height: 54dvh; }
  .cmd-item, .cmdk-item {
    width: 100%;
    justify-content: space-between;
    text-align: start;
    background: transparent;
    border-color: transparent;
  }
  .cmdk-group { font-size: var(--text-xs); color: var(--text-muted); font-weight: 620; }
  .cmd-item:hover, .cmd-item[aria-selected="true"], .cmdk-item:hover, .cmdk-item.is-active { background: var(--accent-soft); border-color: var(--accent-ring); }
  .confirm-body { padding: 1.2rem; display: grid; gap: 0.95rem; }
  .confirm-summary { padding: 0.8rem 0.95rem; border-radius: var(--radius-sm); background: var(--surface-elevated); border: 1px solid var(--border); display: grid; gap: 0.4rem; font-size: var(--text-sm); }
  .confirm-actions { display: flex; justify-content: flex-end; gap: 0.55rem; }

  /* Live Toast Stack */
  .toast-stack {
    position: fixed;
    inset-block-end: 1rem;
    inset-inline-end: 1rem;
    z-index: 150;
    display: grid;
    gap: 0.5rem;
    max-width: min(92vw, 24rem);
  }
  .toast {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.72rem 0.95rem;
    border-radius: var(--radius-md);
    background: var(--surface);
    border: 1px solid var(--edge);
    border-inline-start: 3.5px solid var(--accent);
    box-shadow: var(--elevation-2);
    font-size: var(--text-sm);
  }
  .toast.ok, .toast-ok { border-inline-start-color: var(--tone-ok); }
  .toast.warn, .toast-warn { border-inline-start-color: var(--tone-warn); }
  .toast.danger, .toast-danger { border-inline-start-color: var(--tone-danger); }
}
`;
