/**
 * Unified UI component styles: badges with geometric shapes, 3-tier buttons,
 * bento KPI cards, HTML/CSS 7-stage pipeline bars, tabular-nums .matrix tables,
 * container-query reflow, coarse-pointer 44px targets, and semantic HIL forms.
 */

export const COMPONENTS_CSS = `
@layer components {
  .prose, .warning, .empty-state, .intro p, .note, .section-note { max-width: 70ch; }
  .between, .flex-between { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.55rem 0.9rem; min-width: 0; }
  .flex-row, .actions, .badge-strip, .chip-group { display: flex; flex-wrap: wrap; align-items: center; gap: 0.45rem; min-width: 0; }
  .stack-sm { display: grid; gap: 0.55rem; min-width: 0; }
  .stack-md { display: grid; gap: 0.95rem; min-width: 0; }

  /* 3-Tier Button System + Tactile :active + Global :disabled */
  .btn, button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    min-height: var(--control-h);
    padding: 0.36rem 0.78rem;
    border-radius: var(--radius-sm);
    border: 1px solid var(--edge);
    background: var(--surface-elevated);
    color: var(--text-primary);
    font-size: var(--text-sm);
    font-weight: 560;
    line-height: 1.25;
    cursor: pointer;
    white-space: nowrap;
  }
  .btn:hover:not(:disabled), button:hover:not(:disabled) { background: var(--surface-hover); border-color: var(--accent); }
  .btn:active:not(:disabled), button:active:not(:disabled), a:active { transform: translateY(1px); }
  .btn:disabled, button:disabled, input:disabled, select:disabled {
    background: var(--surface-elevated);
    border-color: var(--border);
    color: var(--text-muted);
    cursor: not-allowed;
  }
  .btn-primary { background: var(--accent); border-color: var(--accent); color: var(--ink); font-weight: 630; }
  .btn-primary:hover:not(:disabled) { background: var(--accent-hover); border-color: var(--accent-hover); }
  .btn-secondary { background: var(--surface-elevated); border-color: var(--edge); color: var(--text-primary); }
  .btn-danger { background: var(--tone-danger-bg); border-color: var(--tone-danger); color: var(--tone-danger); }
  .btn-ghost { background: transparent; border-color: transparent; color: var(--text-secondary); }
  .btn-ghost:hover:not(:disabled) { background: var(--surface-hover); border-color: var(--border); color: var(--text-primary); }
  .btn-sm { min-height: 1.95rem; padding: 0.24rem 0.6rem; font-size: var(--text-xs); }
  .btn-icon { width: var(--control-h); padding: 0; }

  .pr-actions { display: inline-flex; flex-wrap: nowrap; align-items: center; justify-content: flex-end; gap: 0.35rem; }
  .pr-actions .btn-sm { min-width: 4.5rem; }
  .action-link {
    display: inline-flex;
    align-items: center;
    min-height: 1.95rem;
    padding: 0.22rem 0.6rem;
    border-radius: var(--radius-sm);
    font-size: var(--text-xs);
    font-weight: 600;
    color: var(--accent);
    border: 1px solid var(--edge);
    background: var(--surface-elevated);
    text-decoration: none;
  }
  .action-link:hover { border-color: var(--accent); text-decoration: none; }
  .stage-pill {
    display: inline-flex;
    align-items: center;
    padding: 0.1rem 0.45rem;
    border-radius: 4px;
    font: 500 var(--text-xs)/1.3 var(--font-mono);
    border: 1px solid var(--accent-ring);
    background: var(--accent-soft);
    color: var(--text-primary);
  }
  .stage-pill.defaulted { border-style: dashed; border-color: var(--edge); background: transparent; color: var(--text-muted); }
  .preset-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.14rem 0.45rem;
    border-radius: var(--radius-pill);
    border: 1px solid var(--edge);
    background: var(--surface-elevated);
    font-size: var(--text-xs);
  }
  .live-console, .live-grid, .hil-grid { display: grid; gap: var(--step); }
  .live-grid, .hil-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 19rem), 1fr)); align-items: start; }
  .live-events { display: grid; gap: 0.5rem; max-height: 22rem; overflow-y: auto; }
  .live-event-item {
    padding: 0.6rem 0.75rem;
    border: 1px solid var(--border);
    border-inline-start: 3px solid var(--accent);
    border-radius: var(--radius-sm);
    background: var(--surface-elevated);
    display: grid;
    gap: 0.35rem;
    font-size: var(--text-sm);
  }
  .live-event-item.warn { border-inline-start-color: var(--tone-warn); }
  .live-event-item.danger { border-inline-start-color: var(--tone-danger); }
  .live-event-item.chosen { border-color: var(--accent); background: var(--chosen-bg); }
  .live-event-head, .live-links, .hil-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.45rem; }
  .hil-feedback { font-size: var(--text-sm); font-weight: 560; }

  /* Inputs, Selects & Semantic Fieldset Forms */
  input, select {
    min-height: var(--control-h);
    padding: 0.38rem 0.68rem;
    border-radius: var(--radius-sm);
    border: 1px solid var(--edge);
    background: var(--surface);
    color: var(--text-primary);
    font-size: var(--text-sm);
    max-width: 100%;
    min-width: 0;
  }
  input:hover:not(:disabled), select:hover:not(:disabled), summary:hover { border-color: var(--accent); }
  .scope-pill select { border: 0; background: transparent; padding: 0 0.25rem; min-height: 1.9rem; min-width: 0; }
  input[aria-invalid="true"], select[aria-invalid="true"] { border-color: var(--tone-danger); }
  form label, .field label { display: grid; gap: 0.28rem; font-size: var(--text-xs); font-weight: 600; color: var(--text-secondary); min-width: 0; }
  .hil-form { display: grid; gap: 0.85rem; }
  .hil-fieldset {
    margin: 0;
    padding: 0.95rem 1rem;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--surface-elevated);
    display: grid;
    gap: 0.75rem;
  }
  .hil-fieldset legend { padding-inline: 0.4rem; font-size: var(--text-sm); font-weight: 640; color: var(--text-primary); }
  .hil-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 10.5rem), 1fr)); gap: 0.7rem; align-items: start; }
  .hil-row label { align-content: start; }
  .hil-row [hidden] { display: none !important; }
  .hil-row select { width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  /* Unified Status Badge (Color + Geometric Shape) */
  .badge, .signal {
    display: inline-flex;
    align-items: center;
    gap: 0.36rem;
    padding: 0.16rem 0.56rem;
    border-radius: var(--radius-pill);
    font-size: var(--text-xs);
    font-weight: 620;
    line-height: 1.35;
    white-space: nowrap;
    border: 1px solid var(--border);
    background: var(--tone-neutral-bg);
    color: var(--tone-neutral);
  }
  .badge::before, .signal::before { content: ""; flex: none; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
  .badge-ok, .badge.ok, .signal.ok { color: var(--tone-ok); background: var(--tone-ok-bg); border-color: var(--tone-ok); }
  .badge-ok::before, .badge.ok::before, .signal.ok::before {
    width: 5px;
    height: 8px;
    border-radius: 0;
    background: none;
    border: solid currentColor;
    border-width: 0 2px 2px 0;
    transform: translateY(-1px) rotate(45deg);
  }
  .badge-warn, .badge.warn, .signal.warn { color: var(--tone-warn); background: var(--tone-warn-bg); border-color: var(--tone-warn); }
  .badge-warn::before, .badge.warn::before, .signal.warn::before { width: 7px; height: 7px; border-radius: 1.5px; transform: rotate(45deg); }
  .badge-danger, .badge.danger, .signal.danger { color: var(--tone-danger); background: var(--tone-danger-bg); border-color: var(--tone-danger); }
  .badge-danger::before, .badge.danger::before, .signal.danger::before {
    width: 9px;
    height: 8px;
    border-radius: 0;
    clip-path: polygon(50% 0, 100% 100%, 0 100%);
  }
  .badge-neutral, .badge.neutral, .signal.neutral { color: var(--tone-neutral); background: var(--tone-neutral-bg); border-color: var(--border); }

  /* Cards, Bento KPI Grid & Balanced 3x2 6-Card Grid */
  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    padding: var(--card-p);
    box-shadow: var(--elevation-1);
    min-width: 0;
  }
  .bento-grid, .totals { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--step); }
  .cards-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: var(--step); }
  .cards-grid-6 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--step); }
  .kpi-tile {
    display: grid;
    align-content: start;
    gap: 0.3rem;
    padding: var(--card-p);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    color: var(--text-primary);
    text-decoration: none;
    box-shadow: var(--elevation-1);
  }
  .kpi-tile:hover { background: var(--surface-elevated); border-color: var(--accent); text-decoration: none; }
  .kpi-tile-top { display: flex; justify-content: space-between; align-items: center; gap: 0.4rem; font-size: var(--text-xs); font-weight: 600; color: var(--text-muted); }
  .kpi-tile-val { font-size: clamp(1.4rem, 2.1vw, 1.85rem); font-weight: 700; letter-spacing: -0.025em; line-height: 1.15; }
  .kpi-tile-val.ok, .ok { color: var(--tone-ok); }
  .kpi-tile-val.warn, .warn { color: var(--tone-warn); }
  .kpi-tile-val.danger, .danger { color: var(--tone-danger); }
  .alert-row { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; color: var(--text-primary); text-decoration: none; }
  .alert-row:hover { background: var(--surface-elevated); border-color: var(--accent); text-decoration: none; }
  .alert-row-main { display: flex; align-items: center; gap: 0.65rem; min-width: 0; flex: 1; }
  .alert-row-copy { display: grid; gap: 0.2rem; min-width: 0; }
  .alert-row-title { font-weight: 600; color: var(--text-primary); overflow-wrap: anywhere; }
  .alert-row-chevron { flex: none; color: var(--text-muted); font-size: 1.1rem; line-height: 1; }
  .dod-card { color: var(--text-primary); text-decoration: none; }
  .dod-card:hover { background: var(--surface-elevated); border-color: var(--accent); text-decoration: none; }
  .dod-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.5rem; min-width: 0; }
  .dod-card-title { font-size: var(--text-sm); font-weight: 560; color: var(--text-primary); min-width: 0; flex: 1; }
  .dod-card-head .badge, .dod-card-head .signal { flex: none; }

  /* Multi-Column Spend, Waste, Checks & KPI Grids (Shared Across Monitor + /report) */
  .checks-grid, .spend-waste-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: var(--step); }
  .spend-category-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); gap: var(--step); }
  .spend-split-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 24rem), 1fr)); gap: var(--step); }
  .stage-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11.5rem), 1fr)); gap: var(--step); }
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 15.5rem), 1fr)); gap: var(--step); }
  .check-card, .stage-card, .kpi-card, .chart-panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    padding: var(--card-p);
    box-shadow: var(--elevation-1);
    min-width: 0;
    display: grid;
    gap: 0.4rem;
    align-content: start;
  }
  .check-card { border-inline-start: 3px solid var(--tone-neutral); }
  .check-card.tone-ok { border-inline-start-color: var(--tone-ok); }
  .check-card.tone-warn { border-inline-start-color: var(--tone-warn); }
  .check-card.tone-danger { border-inline-start-color: var(--tone-danger); }
  .stage-card { border-block-start: 3px solid var(--tone-neutral); }
  .stage-card.tone-ok { border-block-start-color: var(--tone-ok); }
  .stage-card.tone-warn { border-block-start-color: var(--tone-warn); }
  .stage-card.tone-danger { border-block-start-color: var(--tone-danger); }
  .check-value, .kpi-value { font-size: var(--text-lg); font-weight: 700; letter-spacing: -0.02em; color: var(--text-primary); }
  .kpi-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.5rem; }
  .kpi-detail { font-size: var(--text-sm); color: var(--text-muted); }
  .spend-bar { height: 8px; border-radius: var(--radius-pill); background: var(--surface-track); overflow: hidden; }
  .handoff-chips { display: flex; flex-wrap: wrap; gap: 0.35rem; }

  /* Responsive HTML/CSS 7-Stage Pipeline Bars */
  .stage-bars { display: grid; gap: 0.5rem; }
  .stage-bar-row {
    display: grid;
    grid-template-columns: minmax(9.5rem, 13rem) minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.75rem;
    padding: 0.42rem 0.55rem;
    border-radius: var(--radius-sm);
    border: 1px solid transparent;
  }
  .stage-bar-row:hover { background: var(--surface-hover); border-color: var(--border); }
  .stage-bar-track, .meter-track {
    height: 11px;
    border-radius: var(--radius-pill);
    background: var(--surface-track);
    border: 1px solid var(--edge);
    overflow: hidden;
  }
  .stage-bar-fill, .meter-fill { height: 100%; border-radius: var(--radius-pill); background: var(--tone-ok); }
  .stage-bar-fill.warn, .meter-fill.warn { background: var(--tone-warn); }
  .stage-bar-fill.danger, .meter-fill.danger { background: var(--tone-danger); }
  .stage-bar-fill.neutral, .meter-fill.neutral { background: var(--tone-neutral); }

  /* Sparklines with clear tooltip offset */
  .spark-wrap { position: relative; padding-block-start: 1.45rem; }
  .spark-tooltip {
    position: absolute;
    inset-block-start: 0;
    transform: translateX(-50%);
    padding: 0.14rem 0.42rem;
    border-radius: 4px;
    background: var(--surface);
    border: 1px solid var(--edge);
    color: var(--text-primary);
    font: 500 var(--text-xs)/1.3 var(--font-mono);
    white-space: nowrap;
    pointer-events: none;
    z-index: 4;
  }
  .spark-tooltip[hidden] { display: none; }
  .sparkline, .meter-bar { width: 100%; height: auto; display: block; }

  /* Tabs, Chips, Filters & Banners */
  .tabs { display: flex; flex-wrap: wrap; gap: 0.25rem; padding: 0.25rem; background: var(--surface-elevated); border: 1px solid var(--border); border-radius: var(--radius-md); width: fit-content; max-width: 100%; }
  .tab-btn { min-height: 2rem; padding: 0.25rem 0.72rem; border: 1px solid transparent; border-radius: var(--radius-sm); background: transparent; color: var(--text-secondary); font-size: var(--text-sm); font-weight: 560; }
  .tab-btn[aria-selected="true"] { background: var(--surface); border-color: var(--edge); color: var(--text-primary); font-weight: 620; }
  .chip { display: inline-flex; align-items: center; gap: 0.35rem; min-height: 1.95rem; padding: 0.2rem 0.65rem; border-radius: var(--radius-pill); border: 1px solid var(--edge); background: var(--surface-elevated); color: var(--text-secondary); font-size: var(--text-xs); font-weight: 560; }
  .chip[aria-pressed="true"] { background: var(--accent-soft); border-color: var(--accent); color: var(--text-primary); }
  .filters { display: flex; flex-wrap: wrap; align-items: end; gap: 0.65rem; }
  .filters a { display: inline-flex; align-items: center; min-height: var(--control-h); padding-inline: 0.5rem; }
  .warning, .empty-state { padding: 0.95rem 1rem; border-inline-start: 3px solid var(--edge); border-radius: var(--radius-sm); background: var(--surface); }
  .warning { border-inline-start-color: var(--tone-danger); }
  .collection-banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 1.1rem;
    padding: 0.75rem clamp(1rem, 2.4vw, 2.25rem);
    background: var(--tone-warn-bg);
    border-block: 2px solid var(--tone-warn);
  }
  .collection-banner[data-collection="budget-reserve"] { background: var(--tone-danger-bg); border-color: var(--tone-danger); }

  /* Tables (.matrix) with Right-Aligned .num & Fixed Last-Row Borders */
  .table-shell { overflow-x: auto; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); }
  .matrix { width: 100%; border-collapse: collapse; scroll-margin-top: 4.5rem; }
  .matrix th, .matrix td { padding: var(--row-py) 0.75rem; text-align: start; border-block-end: 1px solid var(--border); font-size: 0.875rem; vertical-align: middle; }
  .matrix thead th { background: var(--surface-elevated); color: var(--text-muted); font-size: var(--text-xs); font-weight: 630; text-transform: uppercase; letter-spacing: 0.04em; white-space: nowrap; }
  .matrix th.num, .matrix td.num { text-align: end; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .matrix tbody tr:hover { background: var(--surface-hover); }
  .matrix tbody tr.chosen { background: var(--chosen-bg); }
  .matrix tbody tr:last-child th, .matrix tbody tr:last-child td { border-block-end: none; }
  .record { padding: var(--card-p); background: var(--surface-elevated); scroll-margin-top: 4.5rem; }
  .record dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr)); gap: 0.6rem 1rem; }
  .record dt { font-size: var(--text-xs); color: var(--text-muted); }
  .record dd { font-size: var(--text-sm); color: var(--text-primary); overflow-wrap: anywhere; }

  @media (prefers-reduced-motion: no-preference) {
    .btn, button, .rail-link, .kpi-tile, .stage-bar-row, .matrix tbody tr, summary {
      transition: background-color var(--dur-fast) var(--motion-out), border-color var(--dur-fast) var(--motion-out), transform 80ms var(--motion-spring);
    }
  }

  /* Container-Query & Mobile Card Reflow (Zero Clipped Table Columns) */
  @container workspace (max-width: 58rem) {
    .cards-grid-6 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .bento-grid, .totals { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @container workspace (max-width: 44rem) {
    .table-shell { overflow-x: visible; }
    .matrix thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    .matrix tbody { display: grid; gap: 0.65rem; padding: 0.65rem; }
    .matrix tbody tr { display: grid; gap: 0.45rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface-elevated); }
    .matrix tbody th[scope="row"] { display: block; padding: 0 0 0.4rem; border-block-end: 1px solid var(--border); font-weight: 620; }
    .matrix tbody td { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; padding: 0.15rem 0; border: 0; text-align: end; }
    .matrix tbody td::before { content: attr(data-label); font-size: var(--text-xs); font-weight: 620; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-muted); text-align: start; flex: none; }
    .matrix tbody tr.detail-row { padding: 0; border: 0; background: transparent; }
    .matrix tbody tr.detail-row td { display: block; padding: 0; text-align: start; }
    .matrix tbody tr.detail-row td::before { display: none; }
    .pr-actions { flex-wrap: wrap; justify-content: flex-end; }
  }
  @media (max-width: 48rem) {
    .table-shell { overflow-x: visible; }
    .matrix thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    .matrix tbody { display: grid; gap: 0.65rem; padding: 0.65rem; }
    .matrix tbody tr { display: grid; gap: 0.45rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface-elevated); }
    .matrix tbody th[scope="row"] { display: block; padding: 0 0 0.4rem; border-block-end: 1px solid var(--border); font-weight: 620; }
    .matrix tbody td { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; padding: 0.15rem 0; border: 0; text-align: end; }
    .matrix tbody td::before { content: attr(data-label); font-size: var(--text-xs); font-weight: 620; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-muted); text-align: start; flex: none; }
    .matrix tbody tr.detail-row { padding: 0; border: 0; background: transparent; }
    .matrix tbody tr.detail-row td { display: block; padding: 0; text-align: start; }
    .matrix tbody tr.detail-row td::before { display: none; }
    .pr-actions { flex-wrap: wrap; justify-content: flex-end; }
  }
  @container workspace (max-width: 38rem) {
    .stage-bar-row { grid-template-columns: minmax(0, 1fr) auto; }
    .stage-bar-track { grid-column: 1 / -1; }
  }
  @container workspace (max-width: 24rem) {
    .bento-grid, .totals, .cards-grid-6 { grid-template-columns: minmax(0, 1fr); }
  }

  /* Coarse Pointer / Mobile 44px Minimum Targets */
  @media (pointer: coarse), (max-width: 40rem) {
    :root { --control-h: 2.75rem; }
    .rail-link, .tab-btn, .chip, .btn-sm, .filters a, .live-pill, .cmd-trigger, .customize-trigger { min-height: 2.75rem; }
  }
}
`;
