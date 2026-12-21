/**
 * Scoped UI control primitives: orthogonal button matrix, form fields,
 * accessible [role="switch"], unified status badges (including info),
 * optical glyph helpers, sub-tabs, stage/micro-viz bars, live console, and HIL forms.
 */

export const COMPONENTS_CSS = `
@layer components {
  .prose, .warning, .empty-state, .intro p, .note, .section-note { max-width: 70ch; }
  .between, .flex-between { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2) var(--space-4); min-width: 0; }
  .flex-row, .actions, .badge-strip, .chip-group { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); min-width: 0; }
  .flex-grow { flex: 1; min-width: 0; }
  .page-input { width: 4.5rem; }
  .stack-sm { display: grid; gap: var(--space-2); min-width: 0; }
  .stack-md { display: grid; gap: var(--space-4); min-width: 0; }
  .section-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--space-2) var(--space-4); min-width: 0; }
  h1 + .badge-strip, h1 + .hero-badges, h1 + .badge-row, h2 + .badge-strip { margin-block-start: var(--space-2); }

  .btn, .btn-primary, .btn-secondary, .btn-danger, .btn-ghost {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    min-height: var(--control-h);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--btn-radius);
    border: var(--border-w) solid var(--btn-border);
    background: var(--btn-bg);
    box-shadow: var(--highlight-inset);
    color: var(--text-primary);
    font-size: var(--text-sm);
    font-weight: var(--fw-medium);
    line-height: 1.25;
    cursor: pointer;
    white-space: nowrap;
    text-decoration: none;
  }
  .btn:hover:not(:disabled), .btn-secondary:hover:not(:disabled) { background: var(--btn-hover-bg); border-color: var(--accent); text-decoration: none; }
  .btn:active:not(:disabled), .btn-primary:active:not(:disabled), .btn-secondary:active:not(:disabled), .btn-danger:active:not(:disabled), .btn-ghost:active:not(:disabled) { transform: scale(0.98); }
  .btn[aria-busy="true"], .btn-primary[aria-busy="true"], .btn-secondary[aria-busy="true"], .btn-danger[aria-busy="true"] { position: relative; pointer-events: none; opacity: 0.72; }
  .btn:disabled, .btn-primary:disabled, .btn-secondary:disabled, .btn-danger:disabled, .btn-ghost:disabled, .field-input:disabled, .field-select:disabled, input:disabled, select:disabled {
    background: var(--surface-elevated);
    border-color: var(--border);
    color: var(--text-muted);
    cursor: not-allowed;
    box-shadow: none;
  }
  .btn-primary { background: var(--accent); border-color: var(--accent); color: var(--ink); font-weight: var(--fw-semibold); }
  .btn-primary:hover:not(:disabled) { background: var(--accent-hover); border-color: var(--accent-hover); text-decoration: none; }
  .btn-secondary { background: var(--surface-elevated); border-color: var(--edge); color: var(--text-primary); }
  .btn-danger { background: var(--tone-danger-bg); border-color: var(--tone-danger); color: var(--tone-danger); }
  .btn-danger:hover:not(:disabled) { background: var(--tone-danger-bg); border-color: var(--tone-danger); filter: brightness(1.08); text-decoration: none; }
  .btn-ghost { background: transparent; border-color: transparent; box-shadow: none; color: var(--text-secondary); }
  .btn-ghost:hover:not(:disabled) { background: var(--state-hover); border-color: var(--border); color: var(--text-primary); text-decoration: none; }
  .btn-md { min-height: var(--control-h); padding: var(--space-2) var(--space-4); }
  .btn-sm { position: relative; min-height: 2rem; padding: var(--space-1) var(--space-3); font-size: var(--text-xs); }
  .btn-icon { position: relative; min-width: var(--control-h); padding: var(--space-2); }
  .btn-sm::after, .btn-icon::after, .chip::after, [role="switch"]::after { content: ""; position: absolute; inset: -6px; }

  .glyph-arrow, .glyph-chevron { display: inline-block; line-height: 1; transition: transform var(--dur-fast) var(--motion-out); }
  .glyph-chevron { transform: translateY(-0.04em); }
  a:hover .glyph-arrow, .btn:hover .glyph-arrow { transform: translateX(2px); }
  :dir(rtl) .glyph-arrow, :dir(rtl) .glyph-chevron { transform: scaleX(-1); }
  :dir(rtl) a:hover .glyph-arrow, :dir(rtl) .btn:hover .glyph-arrow { transform: scaleX(-1) translateX(2px); }

  .switch, .switch-row { display: inline-flex; align-items: center; gap: var(--space-2); font-size: var(--text-sm); color: var(--text-secondary); cursor: pointer; }
  .switch-input[role="switch"], [role="switch"] {
    appearance: none;
    -webkit-appearance: none;
    margin: 0;
    position: relative;
    width: var(--switch-w);
    height: var(--switch-h);
    padding: 2px;
    border-radius: var(--radius-pill);
    border: var(--border-w) solid var(--border);
    background: var(--surface-track);
    display: inline-flex;
    align-items: center;
    cursor: pointer;
    flex: 0 0 auto;
  }
  .switch-input[role="switch"]::before, [role="switch"]::before {
    content: "";
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--text-primary);
    transition: transform var(--dur-fast) var(--motion-spring);
  }
  .switch-input:checked, [role="switch"]:not(input)[aria-checked="true"] { background: var(--accent); border-color: var(--accent); }
  .switch-input:checked::before, [role="switch"]:not(input)[aria-checked="true"]::before { background: var(--ink); transform: translateX(calc(var(--switch-w) - 20px)); }
  :dir(rtl) .switch-input:checked::before, :dir(rtl) [role="switch"]:not(input)[aria-checked="true"]::before { transform: translateX(calc(-1 * (var(--switch-w) - 20px))); }
  [data-widget-move] { color: var(--text-secondary); border-color: var(--border); min-width: 1.75rem; padding: var(--space-1) var(--space-2); }
  [data-widget-move]:hover:not(:disabled) { color: var(--text-primary); background: var(--surface-hover); border-color: var(--edge); }

  .field-input, .field-select, .filters input, .filters select, .filter-bar input, .filter-bar select,
  .hil-form input, .hil-form select, .drawer-toolbar input, .live-controls-row input, .live-controls-row select,
  .preset-popover input, .paging input {
    min-height: var(--control-h);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--edge);
    background: var(--surface);
    color: var(--text-primary);
    font-size: var(--text-sm);
    max-width: 100%;
    min-width: 0;
  }
  .field-input:hover:not(:disabled), .field-select:hover:not(:disabled),
  .filters input:hover:not(:disabled), .filters select:hover:not(:disabled),
  .filter-bar input:hover:not(:disabled), .filter-bar select:hover:not(:disabled),
  .hil-form input:hover:not(:disabled), .hil-form select:hover:not(:disabled), summary:hover { border-color: var(--accent); }
  .scope-pill .field-select, .scope-pill select { border: 0; background: transparent; box-shadow: none; min-height: 0; height: 100%; padding: 0 var(--space-2) 0 var(--space-1); }
  .scope-pill .field-select:hover:not(:disabled), .scope-pill select:hover:not(:disabled) { border-color: transparent; }
  input[aria-invalid="true"], select[aria-invalid="true"] { border-color: var(--tone-danger); box-shadow: 0 0 0 1px var(--tone-danger); }
  .field-error { font-size: var(--text-xs); font-weight: var(--fw-medium); color: var(--tone-danger); }
  .form-error-summary { padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); border: var(--border-w) solid var(--tone-danger); background: var(--tone-danger-bg); color: var(--tone-danger); font-size: var(--text-sm); font-weight: var(--fw-medium); }
  .field-hint { font-size: var(--text-xs); color: var(--text-muted); }
  form label, .field label { display: grid; gap: var(--space-1); font-size: var(--text-xs); font-weight: var(--fw-semibold); color: var(--text-secondary); min-width: 0; }
  .hil-form { display: grid; gap: var(--space-3); }
  .hil-fieldset { margin: 0; padding: var(--space-4); border-radius: var(--radius-md); border: var(--border-w) solid var(--border); background: var(--surface-elevated); display: grid; gap: var(--space-3); }
  .hil-fieldset legend { padding-inline: var(--space-2); font-size: var(--text-sm); font-weight: var(--fw-semibold); color: var(--text-primary); }
  .hil-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 10.5rem), 1fr)); gap: var(--space-3); align-items: start; }
  .hil-row label { align-content: start; }
  .hil-row select { width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .badge, .signal {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    padding: 0.16rem 0.56rem;
    border-radius: var(--badge-radius);
    font-size: var(--text-xs);
    font-weight: var(--fw-semibold);
    line-height: 1.35;
    white-space: nowrap;
    border: var(--border-w) solid var(--border);
    background: var(--tone-neutral-bg);
    color: var(--tone-neutral);
  }
  .badge::before, .signal::before { content: ""; flex: none; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
  .badge-ok, .signal.ok { color: var(--tone-ok); background: var(--tone-ok-bg); border-color: var(--tone-ok); }
  .badge-ok::before, .signal.ok::before { width: 5px; height: 8px; border-radius: 0; background: none; border: solid currentColor; border-width: 0 2px 2px 0; transform: translateY(-1px) rotate(45deg); }
  .badge-warn, .signal.warn { color: var(--tone-warn); background: var(--tone-warn-bg); border-color: var(--tone-warn); }
  .badge-warn::before, .signal.warn::before { width: 7px; height: 7px; border-radius: 1.5px; transform: rotate(45deg); }
  .badge-danger, .signal.danger { color: var(--tone-danger); background: var(--tone-danger-bg); border-color: var(--tone-danger); }
  .badge-danger::before, .signal.danger::before { width: 9px; height: 8px; border-radius: 0; clip-path: polygon(50% 0, 100% 100%, 0 100%); }
  .badge-info, .signal.info { color: var(--tone-info); background: var(--tone-info-bg); border-color: var(--tone-info); }
  .badge-info::before, .signal.info::before { width: 7px; height: 7px; border-radius: 2px; }
  .badge-neutral, .signal.neutral { color: var(--tone-neutral); background: var(--tone-neutral-bg); border-color: var(--border); }
  .ok { color: var(--tone-ok); }
  .warn { color: var(--tone-warn); }
  .danger { color: var(--tone-danger); }
  .info { color: var(--tone-info); }

  .stage-pill {
    display: inline-flex;
    align-items: center;
    padding: 0.1rem var(--space-2);
    border-radius: var(--radius-xs);
    font: var(--fw-medium) var(--text-xs)/1.3 var(--font-mono);
    border: var(--border-w) solid var(--accent-ring);
    background: var(--accent-soft);
    color: var(--text-primary);
  }
  .stage-pill.defaulted { border-style: dashed; border-color: var(--edge); background: transparent; color: var(--text-muted); }
  .preset-chip { display: inline-flex; align-items: center; gap: var(--space-1); padding: var(--space-1) var(--space-2); border-radius: var(--radius-pill); border: var(--border-w) solid var(--edge); background: var(--surface-elevated); font-size: var(--text-xs); }

  .tabs { display: flex; flex-wrap: wrap; gap: var(--space-1); padding: var(--space-1); background: var(--surface-elevated); border: var(--border-w) solid var(--border); border-radius: var(--radius-md); width: fit-content; max-width: 100%; }
  .tab-btn {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    min-height: 2rem;
    padding: var(--space-1) var(--space-3);
    border: var(--border-w) solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--text-sm);
    font-weight: var(--fw-medium);
    cursor: pointer;
    text-decoration: none;
  }
  .tab-btn:hover { color: var(--text-primary); text-decoration: none; }
  .tab-btn[aria-current="page"], .tab-btn[aria-selected="true"] { background: var(--surface); border-color: var(--edge); box-shadow: var(--highlight-inset); color: var(--text-primary); font-weight: var(--fw-semibold); }
  .chip {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    min-height: 2rem;
    padding: var(--space-1) var(--space-3);
    border-radius: var(--radius-pill);
    border: var(--border-w) solid var(--edge);
    background: var(--surface-elevated);
    color: var(--text-secondary);
    font-size: var(--text-xs);
    font-weight: var(--fw-medium);
    cursor: pointer;
  }
  .chip:hover { border-color: var(--accent); color: var(--text-primary); }
  .chip[aria-pressed="true"] { background: var(--accent-soft); border-color: var(--accent); color: var(--text-primary); font-weight: var(--fw-semibold); }

  .warning, .empty-state { padding: var(--space-4); border: var(--border-w) solid var(--border); border-radius: var(--radius-md); background: var(--surface); box-shadow: var(--highlight-inset); }
  .warning { border-color: var(--tone-danger); background: var(--tone-danger-bg); }
  .collection-banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-4);
    padding: var(--space-3) clamp(var(--space-4), 2.4vw, 2.25rem);
    background: var(--tone-warn-bg);
    border-block: var(--border-w) solid var(--tone-warn);
  }
  .collection-banner[data-collection="budget-reserve"] { background: var(--tone-danger-bg); border-color: var(--tone-danger); }

  .stage-bars { display: grid; gap: var(--space-2); }
  .stage-bar-row { display: grid; grid-template-columns: minmax(9.5rem, 13rem) minmax(0, 1fr) auto; align-items: center; gap: var(--space-3); padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); border: var(--border-w) solid transparent; }
  .stage-bar-row:hover { background: var(--surface-hover); border-color: var(--border); }
  .tab-count { display: inline-flex; align-items: center; padding: 0 0.35rem; margin-inline-start: var(--space-1); border-radius: var(--radius-pill); background: var(--surface); font-size: var(--text-xs); font-variant-numeric: tabular-nums; color: var(--text-secondary); }
  .stage-bar-track, .meter-track { height: 11px; border-radius: var(--radius-pill); background: var(--surface-track); border: var(--border-w) solid var(--edge); overflow: hidden; }
  svg.stage-bar-track { width: 100%; height: auto; display: block; border: 0; background: transparent; border-radius: 0; }
  .stage-bar-fill, .meter-fill { height: 100%; border-radius: var(--radius-pill); background: var(--tone-ok); }
  .stage-bar-fill.warn, .meter-fill.warn { background: var(--tone-warn); }
  .stage-bar-fill.danger, .meter-fill.danger { background: var(--tone-danger); }
  .stage-bar-fill.info, .meter-fill.info { background: var(--tone-info); }
  .stage-bar-fill.neutral, .meter-fill.neutral { background: var(--tone-neutral); }

  .spark-wrap { position: relative; padding-block-start: var(--space-6); }
  .spark-tooltip {
    position: absolute;
    inset-block-start: 0;
    transform: translateX(-50%);
    padding: 0.14rem var(--space-2);
    border-radius: var(--radius-xs);
    background: var(--surface);
    border: var(--border-w) solid var(--edge);
    box-shadow: var(--elevation-1);
    color: var(--text-primary);
    font: var(--fw-medium) var(--text-xs)/1.3 var(--font-mono);
    white-space: nowrap;
    pointer-events: none;
    z-index: var(--z-sticky);
  }
  .sparkline, .meter-bar, .stage-chart, .micro-viz { max-width: 100%; height: auto; display: block; }
  .sparkline, .meter-bar, .stage-chart { width: 100%; }
  .sparkline[data-points] { cursor: crosshair; }

  main, main.workspace { view-transition-name: workspace-main; }
  ::view-transition-old(workspace-main) { animation: vt-out var(--dur-exit) var(--motion-in) both; }
  ::view-transition-new(workspace-main) { animation: vt-in var(--dur-enter) var(--motion-out) both; }
  @keyframes vt-out { from { opacity: 1; transform: translateY(0); } to { opacity: 0; transform: translateY(-4px); } }
  @keyframes vt-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
  @keyframes counter-punch { 0% { transform: scale(1); } 40% { transform: scale(1.04); } 100% { transform: scale(1); } }
  .counter-punch { display: inline-block; animation: counter-punch 180ms var(--motion-spring); }

  .nav-progress-bar {
    position: fixed;
    inset-block-start: 0;
    inset-inline: 0;
    height: 2px;
    z-index: var(--z-toast);
    pointer-events: none;
    overflow: hidden;
    background: var(--accent-soft);
  }
  .nav-progress-bar::after {
    content: "";
    position: absolute;
    inset-block: 0;
    inset-inline-start: 0;
    width: 38%;
    background: var(--accent);
    animation: nav-progress-slide 1.1s var(--motion-linear) infinite;
  }
  @keyframes nav-progress-slide { 0% { transform: translateX(-100%); } 100% { transform: translateX(320%); } }

  .skeleton-stack { display: grid; gap: var(--space-2); }
  .skeleton-line {
    position: relative;
    height: 0.9rem;
    border-radius: var(--radius-xs);
    background: var(--surface-elevated);
    overflow: hidden;
  }
  .skeleton-line-short { width: 55%; }
  .skeleton-line-tall { height: 2.25rem; }
  .skeleton-line::after {
    content: "";
    position: absolute;
    inset: 0;
    background: linear-gradient(90deg, transparent, var(--state-hover), transparent);
    animation: skeleton-shimmer 1.3s var(--motion-linear) infinite;
  }
  @keyframes skeleton-shimmer { 0% { transform: translateX(-100%); } 100% { transform: translateX(100%); } }

  .live-console, .live-grid, .hil-grid { display: grid; gap: var(--step); }
  .live-grid, .hil-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 19rem), 1fr)); align-items: start; }
  .live-events { display: grid; gap: var(--space-2); max-height: 22rem; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; overflow-anchor: auto; }
  .live-event-item { padding: var(--space-3); border: var(--border-w) solid var(--border); border-radius: var(--radius-sm); background: var(--surface-elevated); box-shadow: var(--highlight-inset); display: grid; gap: var(--space-2); font-size: var(--text-sm); min-width: 0; }
  .live-event-item.warn { border-color: var(--tone-warn); background: var(--tone-warn-bg); }
  .live-event-item.danger { border-color: var(--tone-danger); background: var(--tone-danger-bg); }
  .live-event-item.info { border-color: var(--tone-info); background: var(--tone-info-bg); }
  .live-event-item.chosen { border-color: var(--accent); background: var(--chosen-bg); }
  .live-event-head, .live-links, .hil-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
  .live-meta-token { white-space: nowrap; }
  .hil-feedback { font-size: var(--text-sm); font-weight: var(--fw-medium); }

  @media (prefers-reduced-motion: no-preference) {
    .btn, .btn-primary, .btn-secondary, .btn-danger, .btn-ghost, .rail-link, .kpi-tile, .dod-card, .stage-bar-row, .matrix tbody tr, summary {
      transition: background-color var(--dur-fast) var(--motion-out), border-color var(--dur-fast) var(--motion-out), transform var(--dur-fast) var(--motion-spring);
    }
  }
  @container workspace (max-width: 38rem) {
    .stage-bar-row { grid-template-columns: minmax(0, 1fr) auto; }
    .stage-bar-track { grid-column: 1 / -1; }
  }
  @media (pointer: coarse), (max-width: 40rem) {
    :root { --control-h: 2.75rem; }
    .rail-link, .tab-btn, .chip, .btn-sm, .filters a, .filter-bar a, .live-pill, .cmd-trigger, .customize-trigger { min-height: 2.75rem; }
  }
}
`;
