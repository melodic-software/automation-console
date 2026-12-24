export const OVERLAYS_CSS = `
@layer overlays {
  .popover-anchor { position: relative; }
  .popover {
    position: absolute;
    inset-block-start: calc(100% + var(--space-2));
    inset-inline-end: 0;
    width: min(92vw, 24rem);
    z-index: var(--z-popover);
    background: var(--surface);
    border: var(--border-w) solid var(--edge);
    border-radius: var(--radius-lg);
    padding: var(--space-4);
    box-shadow: var(--highlight-inset), var(--elevation-2);
    display: grid;
    gap: var(--space-3);
    opacity: 1;
    transform: translateY(0) scale(1);
    transform-origin: top right;
    transition: opacity var(--dur-enter) var(--motion-out), transform var(--dur-enter) var(--motion-out), display var(--dur-exit) allow-discrete;
  }
  @starting-style {
    .popover:not([hidden]) { opacity: 0; transform: translateY(-4px) scale(0.98); }
  }
  .popover[data-transitioning="exiting"] { opacity: 0; transform: translateY(-4px) scale(0.98); pointer-events: none; transition-duration: var(--dur-exit); transition-timing-function: var(--motion-in); }
  .pop-title { font-size: var(--text-base); font-weight: var(--fw-semibold); color: var(--text-primary); }
  .pop-section { display: grid; gap: var(--space-2); }
  .pop-label { font-size: var(--text-xs); font-weight: var(--fw-semibold); text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); }
  #customize-popover .chip-group { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: var(--space-1); }
  #customize-popover .chip { justify-content: center; padding-inline: var(--space-1); min-width: 0; }
  #live-popover .pop-action-row { display: grid; gap: var(--space-2); }
  #live-popover form .btn { width: 100%; }
  .pop-divider { height: 1px; background: var(--border-hairline); }
  .status-kv { display: grid; gap: var(--space-2); font-size: var(--text-xs); }
  .status-kv-row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
  .status-kv-k { color: var(--text-muted); }
  .coverage-pop { width: min(94vw, 30rem); max-height: 76dvh; overflow-y: auto; overscroll-behavior: contain; }
  .system-status-pop {
    position: fixed;
    inset-block-start: auto;
    inset-block-end: 5.5rem;
    inset-inline-start: var(--space-3);
    inset-inline-end: auto;
    width: min(24rem, calc(100vw - 1.5rem));
    max-height: calc(100dvh - var(--topbar-h) - 2rem);
    overflow-y: auto;
    transform-origin: bottom left;
  }
  .cov-list { display: grid; gap: var(--space-2); }
  .cov-card { padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: var(--bg); border: var(--border-w) solid var(--border-hairline); display: grid; gap: var(--space-1); }
  .cov-card-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
  .cov-card-title { font-size: var(--text-xs); font-weight: var(--fw-semibold); color: var(--text-primary); }
  .cov-card-desc { font-size: var(--text-xs); color: var(--text-muted); line-height: 1.4; }
  .row-menu {
    position: fixed;
    z-index: var(--z-menu);
    min-width: 13.5rem;
    max-width: min(92vw, 18rem);
    padding: var(--space-1);
    border-radius: var(--radius-md);
    background: var(--surface);
    border: var(--border-w) solid var(--edge);
    box-shadow: var(--highlight-inset), var(--elevation-2);
    display: grid;
    gap: 2px;
  }
  .row-menu-item {
    width: 100%;
    text-align: start;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    border: 0;
    background: transparent;
    color: var(--text-primary);
    font-size: var(--text-sm);
    font-weight: var(--fw-medium);
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    text-decoration: none;
  }
  .row-menu-item:hover { background: var(--surface-hover); text-decoration: none; }
  .row-menu-sep { height: 1px; background: var(--border-hairline); margin: var(--space-1) var(--space-2); }
  .segmented {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: 1fr;
    gap: var(--space-1);
    padding: var(--space-1);
    border-radius: var(--radius-md);
    background: var(--surface-elevated);
    border: var(--border-w) solid var(--border);
  }
  .seg-btn {
    min-height: 2rem;
    padding: var(--space-1) var(--space-2);
    border: var(--border-w) solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--text-xs);
    font-weight: var(--fw-medium);
    cursor: pointer;
  }
  .seg-btn:hover { color: var(--text-primary); }
  .seg-btn[aria-pressed="true"] {
    background: var(--surface);
    border-color: var(--edge);
    box-shadow: var(--highlight-inset);
    color: var(--text-primary);
    font-weight: var(--fw-semibold);
  }

  .cmd-trigger, .live-pill {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 2.1rem;
    padding: var(--space-1) var(--space-3);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--edge);
    background: var(--surface-elevated);
    box-shadow: var(--highlight-inset);
    color: var(--text-primary);
    font-size: var(--text-xs);
    font-weight: var(--fw-medium);
    cursor: pointer;
    white-space: nowrap;
  }
  .cmd-trigger:hover, .live-pill:hover { background: var(--surface-hover); border-color: var(--accent); }
  @media (max-width: 36rem) {
    .menu-toggle, .cmd-trigger, .live-pill, .customize-trigger {
      min-width: 2.75rem;
      min-height: 2.75rem;
      padding: 0 var(--space-2);
      justify-content: center;
    }
  }
  .pulse-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--tone-ok); flex: none; }
  .pulse-dot.paused { border-radius: 1px; background: transparent; border-inline: 2.5px solid var(--tone-danger); }
  .pulse-dot.warn { width: 7px; height: 7px; border-radius: 1px; background: var(--tone-warn); transform: rotate(45deg); }
  .kbd {
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    font-weight: var(--fw-medium);
    padding: 0.08rem var(--space-1);
    border-radius: var(--radius-xs);
    background: var(--surface);
    border: var(--border-w) solid var(--border);
    color: var(--text-secondary);
  }

  .drawer-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-backdrop);
    background: var(--scrim-bg);
    backdrop-filter: blur(4px);
    -webkit-backdrop-filter: blur(4px);
    opacity: 1;
    transition: opacity var(--dur-enter) var(--motion-out), display var(--dur-exit) allow-discrete;
  }
  @starting-style {
    .drawer-backdrop:not([hidden]) { opacity: 0; }
  }
  .drawer-backdrop[data-transitioning="exiting"] { opacity: 0; pointer-events: none; transition-duration: var(--dur-exit); transition-timing-function: var(--motion-in); }
  .drawer {
    position: fixed;
    inset-block: 0;
    inset-inline-end: 0;
    width: min(96vw, 40rem);
    z-index: var(--z-drawer);
    padding-block-end: env(safe-area-inset-bottom, 0px);
    padding-inline-end: env(safe-area-inset-right, 0px);
    background: var(--surface);
    border-inline-start: var(--border-w) solid var(--edge);
    box-shadow: var(--elevation-2);
    display: flex;
    flex-direction: column;
    opacity: 1;
    transform: translateX(0);
    transition: opacity var(--dur-enter) var(--motion-out), transform var(--dur-enter) var(--motion-out), display var(--dur-exit) allow-discrete;
  }
  @starting-style {
    .drawer:not([hidden]) { opacity: 0; transform: translateX(24px); }
    :dir(rtl) .drawer:not([hidden]) { opacity: 0; transform: translateX(-24px); }
  }
  .drawer[data-transitioning="exiting"] { opacity: 0; transform: translateX(24px); pointer-events: none; transition-duration: var(--dur-exit); transition-timing-function: var(--motion-in); }
  :dir(rtl) .drawer[data-transitioning="exiting"] { transform: translateX(-24px); }
  @media (max-width: 60rem) {
    .rail { transition: transform var(--dur-enter) var(--motion-out), display var(--dur-exit) allow-discrete; }
    .rail-backdrop { transition: opacity var(--dur-enter) var(--motion-out), display var(--dur-exit) allow-discrete; }
    @starting-style {
      .rail.open, .rail[data-open="true"] { transform: translateX(-104%); }
      :dir(rtl) .rail.open, :dir(rtl) .rail[data-open="true"] { transform: translateX(104%); }
      .rail-backdrop.open, .rail-backdrop[data-open="true"] { opacity: 0; }
    }
  }
  .drawer-head { padding: var(--space-4) var(--space-5); border-block-end: var(--border-w) solid var(--border); display: flex; align-items: flex-start; justify-content: space-between; gap: var(--space-3); }
  .drawer-meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1) var(--space-2); font: var(--fw-medium) var(--text-xs)/1.4 var(--font-mono); color: var(--text-muted); margin-block-start: var(--space-1); }
  .meta-chip { display: inline-flex; align-items: center; padding: 0.08rem var(--space-2); border-radius: var(--radius-xs); background: var(--surface-elevated); border: var(--border-w) solid var(--border); white-space: nowrap; }
  .inspector-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr)); gap: var(--space-3) var(--space-4); padding: var(--space-3); border-radius: var(--radius-sm); background: var(--surface-elevated); border: var(--border-w) solid var(--border); }
  .inspector-summary .kv-pair { display: grid; gap: 2px; min-width: 0; align-content: start; }
  .inspector-summary dt { font-size: var(--text-xs); color: var(--text-muted); }
  .inspector-summary dd { font-size: var(--text-sm); font-weight: var(--fw-semibold); overflow-wrap: break-word; min-width: 0; }
  .drawer-toolbar { padding: var(--space-3) var(--space-5); border-block-end: var(--border-w) solid var(--border); background: var(--surface-elevated); display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2); }
  .drawer-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: var(--space-4) var(--space-5);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .drawer-body > * { flex: 0 0 auto; min-width: 0; }
  .drawer-body pre:not(.tx-line) { overflow-x: auto; max-width: 100%; }
  .tx-line {
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--border);
    background: var(--surface-elevated);
    font: var(--fw-regular) 0.8rem/1.5 var(--font-mono);
    font-variant-numeric: slashed-zero tabular-nums;
    font-variant-ligatures: none;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    overflow: visible;
  }
  .tx-tool { border-color: var(--accent-ring); }
  .tx-error { border-color: var(--tone-danger); background: var(--tone-danger-bg); }
  .tx-message { border-color: var(--tone-ok); }

  dialog.modal {
    padding: 0;
    border: var(--border-w) solid var(--edge);
    border-radius: var(--radius-lg);
    background: var(--surface);
    color: var(--text-primary);
    box-shadow: var(--highlight-inset), var(--elevation-2);
    width: min(94vw, 36rem);
    max-height: 82dvh;
    z-index: var(--z-modal);
    overflow: hidden;
    opacity: 0;
    transform: translateY(6px) scale(0.98);
    transition: opacity var(--dur-exit) var(--motion-in), transform var(--dur-exit) var(--motion-in), overlay var(--dur-exit) allow-discrete, display var(--dur-exit) allow-discrete;
  }
  dialog.modal[open] {
    opacity: 1;
    transform: translateY(0) scale(1);
    transition-duration: var(--dur-enter);
    transition-timing-function: var(--motion-out);
  }
  @starting-style {
    dialog.modal[open] { opacity: 0; transform: translateY(6px) scale(0.98); }
    dialog.modal[open]::backdrop { opacity: 0; }
  }
  dialog.modal::backdrop {
    background: var(--scrim-bg);
    backdrop-filter: blur(5px);
    opacity: 0;
    transition: opacity var(--dur-exit) var(--motion-in), overlay var(--dur-exit) allow-discrete, display var(--dur-exit) allow-discrete;
  }
  dialog.modal[open]::backdrop { opacity: 1; transition-duration: var(--dur-enter); transition-timing-function: var(--motion-out); }
  .cmd-input-row { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-3) var(--space-4); border-block-end: var(--border-w) solid var(--border); }
  .cmd-input-row:focus-within { border-block-end-color: var(--accent); box-shadow: inset 0 -1px 0 var(--accent); }
  .cmd-input-row input { flex: 1; border: 0; background: transparent; min-height: 2rem; padding: 0; }
  .cmd-input-row input:focus-visible { outline: none; box-shadow: none; }
  .cmd-results { overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; padding: var(--space-2); display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-1); max-height: 54dvh; }
  .cmdk-item, .cmd-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    width: 100%;
    max-width: 100%;
    min-width: 0;
    min-height: 2.35rem;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid transparent;
    background: transparent;
    color: var(--text-primary);
    font-size: var(--text-sm);
    font-weight: var(--fw-medium);
    text-align: start;
    cursor: pointer;
  }
  .cmd-row-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cmd-category {
    flex: none;
    padding: 0.1rem var(--space-2);
    border-radius: var(--radius-xs);
    background: var(--surface-elevated);
    border: var(--border-w) solid var(--border);
    font-size: var(--text-xs);
    font-weight: var(--fw-medium);
    color: var(--text-muted);
  }
  .cmdk-item:hover, .cmdk-item.is-active, .cmdk-item[aria-selected="true"], .cmd-row:hover, .cmd-row.selected, .cmd-row[aria-selected="true"] { background: var(--accent-soft); border-color: var(--accent-ring); }

  .confirm-body { padding: var(--space-5); display: grid; gap: var(--space-4); }
  .confirm-summary { padding: var(--space-3) var(--space-4); border-radius: var(--radius-sm); background: var(--surface-elevated); border: var(--border-w) solid var(--border); display: grid; gap: var(--space-2); font-size: var(--text-sm); }
  .confirm-actions { display: flex; justify-content: flex-end; gap: var(--space-2); }
  .shortcuts-list { display: grid; gap: var(--space-2); }
  .shortcuts-row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); padding-block: var(--space-1); border-block-end: var(--border-w) solid var(--border-hairline); font-size: var(--text-sm); }
  .shortcuts-row:last-child { border-block-end: 0; }

  .toast-stack {
    position: fixed;
    inset-block-end: calc(var(--space-4) + env(safe-area-inset-bottom, 0px));
    inset-inline-end: calc(var(--space-4) + env(safe-area-inset-right, 0px));
    z-index: var(--z-toast);
    display: grid;
    gap: var(--space-2);
    max-width: min(92vw, 24rem);
    pointer-events: none;
  }
  .toast {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
    border-radius: var(--radius-md);
    background: var(--surface);
    border: var(--border-w) solid var(--edge);
    box-shadow: var(--highlight-inset), var(--elevation-2);
    font-size: var(--text-sm);
    opacity: 1;
    transform: translateY(0);
    transition: opacity var(--dur-enter) var(--motion-out), transform var(--dur-enter) var(--motion-out), display var(--dur-exit) allow-discrete;
  }
  @starting-style {
    .toast { opacity: 0; transform: translateY(8px); }
  }
  .toast[data-transitioning="exiting"] { opacity: 0; transform: translateY(6px); transition-duration: var(--dur-exit); transition-timing-function: var(--motion-in); }
  .toast-undo-btn {
    margin-inline-start: var(--space-1);
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-xs);
    border: var(--border-w) solid var(--accent-ring);
    background: transparent;
    color: var(--accent);
    font-size: var(--text-xs);
    font-weight: var(--fw-semibold);
    cursor: pointer;
    white-space: nowrap;
  }
  .toast-undo-btn:hover { background: var(--accent-soft); }
  .toast-ok { border-color: var(--tone-ok); }
  .toast-warn { border-color: var(--tone-warn); }
  .toast-danger { border-color: var(--tone-danger); }
  .toast-info { border-color: var(--tone-info); background: var(--tone-info-bg); }
}
`;
