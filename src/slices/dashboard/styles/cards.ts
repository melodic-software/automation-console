/**
 * Surface hierarchy, concentric card geometry, CSS subgrid alignment across
 * all bento/KPI/spend/stage grids, compact alert lists, and micro-viz strips.
 */

export const CARDS_CSS = `
@layer components {
  .card {
    background: var(--card-bg);
    border: var(--border-w) solid var(--card-border);
    border-radius: var(--card-radius);
    padding: var(--card-pad);
    box-shadow: var(--highlight-inset), var(--card-shadow);
    min-width: 0;
  }

  .bento-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: var(--step);
  }
  .cards-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
    gap: var(--step);
  }
  .cards-grid-6 {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--step);
  }
  .checks-grid, .spend-waste-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 14.5rem), 1fr));
    gap: var(--step);
  }
  .spend-category-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 13.5rem), 1fr));
    gap: var(--step);
  }
  .spend-split-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 24rem), 1fr));
    gap: var(--step);
    align-items: start;
  }
  .stage-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
    gap: var(--step);
  }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
    gap: var(--step);
  }

  .kpi-tile,
  .check-card,
  .stage-card,
  .kpi-card,
  .chart-panel,
  .dod-card {
    background: var(--card-bg);
    border: var(--border-w) solid var(--card-border);
    border-radius: var(--card-radius);
    padding: var(--card-pad);
    box-shadow: var(--highlight-inset), var(--card-shadow);
    min-width: 0;
    display: grid;
    gap: var(--space-2);
    align-content: start;
  }
  .kpi-tile, .dod-card {
    color: var(--text-primary);
    text-decoration: none;
  }
  .kpi-tile:hover, .dod-card:hover {
    background: var(--surface-elevated);
    border-color: var(--accent);
    text-decoration: none;
  }

  .card .dod-card,
  .card .check-card,
  .flat-card {
    background: var(--surface-elevated);
    border-color: var(--border-hairline);
    border-radius: var(--radius-sm);
    box-shadow: none;
  }
  .card .dod-card:hover {
    background: var(--surface-hover);
    border-color: var(--accent);
  }

  @supports (grid-template-rows: subgrid) {
    .bento-grid > .kpi-tile,
    .cards-grid-6 > .dod-card,
    .cards-grid-6 > .check-card,
    .cards-grid > .kpi-card,
    .kpi-grid > .kpi-card,
    .spend-category-grid > .check-card {
      grid-row: span 4;
      grid-template-rows: subgrid;
      row-gap: var(--space-2);
    }
    .spend-waste-grid > .check-card {
      grid-row: span 3;
      grid-template-rows: subgrid;
      row-gap: var(--space-2);
    }
    .stage-grid > .stage-card {
      grid-row: span 6;
      grid-template-rows: subgrid;
      row-gap: var(--space-2);
    }
  }

  .card-head,
  .kpi-tile-top,
  .dod-card-head,
  .check-card > .between,
  .kpi-card > .between,
  .stage-card > .between {
    display: flex;
    flex-wrap: nowrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-2);
    min-width: 0;
  }
  .kpi-tile-top {
    align-items: center;
    font-size: var(--text-xs);
    font-weight: var(--fw-semibold);
    color: var(--text-muted);
  }
  .card-title,
  .dod-card-title,
  .check-card > .between > :first-child,
  .kpi-card > .between > :first-child,
  .stage-card > .between > :first-child {
    min-width: 0;
    flex: 1;
    overflow-wrap: break-word;
  }
  .dod-card-title {
    font-size: var(--text-sm);
    font-weight: var(--fw-medium);
    color: var(--text-primary);
  }
  .dod-card-meta {
    display: grid;
    gap: var(--space-1);
    align-content: start;
    min-width: 0;
  }
  .card-head .badge,
  .card-head .signal,
  .dod-card-head .badge,
  .dod-card-head .signal,
  .check-card > .between .badge,
  .kpi-card > .between .badge {
    flex: none;
  }

  .kpi-tile-val {
    font-size: clamp(1.4rem, 2.1vw, 1.85rem);
    font-weight: var(--fw-bold);
    letter-spacing: -0.025em;
    line-height: 1.25;
    overflow-wrap: break-word;
    min-width: 0;
  }
  .check-value {
    font-size: var(--text-lg);
    font-weight: var(--fw-bold);
    letter-spacing: -0.02em;
    line-height: 1.25;
    color: var(--text-primary);
    overflow-wrap: break-word;
    min-width: 0;
  }
  .kpi-tile-val.ok { color: var(--tone-ok); }
  .kpi-tile-val.warn { color: var(--tone-warn); }
  .kpi-tile-val.danger { color: var(--tone-danger); }
  .kpi-tile-val.info { color: var(--tone-info); }

  .alert-list {
    display: grid;
    border: var(--border-w) solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface);
    box-shadow: var(--highlight-inset), var(--card-shadow);
    overflow: hidden;
  }
  .alert-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    color: var(--text-primary);
    text-decoration: none;
  }
  .alert-row:hover {
    background: var(--surface-elevated);
    border-color: var(--accent);
    text-decoration: none;
  }
  .alert-list .alert-row {
    padding: var(--space-2) var(--space-3);
    border: 0;
    border-radius: 0;
    border-block-end: var(--border-w) solid var(--border-hairline);
    box-shadow: none;
    background: transparent;
  }
  .alert-list .alert-row:last-child { border-block-end: 0; }
  .alert-list .alert-row:hover { background: var(--surface-hover); }
  .alert-row-main {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    min-width: 0;
    flex: 1;
  }
  .alert-row-copy { display: grid; gap: 0.15rem; min-width: 0; }
  .alert-row-title {
    font-weight: var(--fw-semibold);
    color: var(--text-primary);
    overflow-wrap: break-word;
  }
  .alert-row-chevron {
    flex: none;
    color: var(--text-muted);
    font-size: 1.1rem;
    line-height: 1;
  }

  .viz-strip {
    display: grid;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
    border: var(--border-w) solid var(--border);
    border-radius: var(--radius-md);
    background: var(--surface);
    box-shadow: var(--highlight-inset);
    min-width: 0;
  }
  .card .viz-strip,
  .dod-card .viz-strip,
  .kpi-tile .viz-strip,
  .check-card .viz-strip,
  .kpi-card .viz-strip {
    border: 0;
    background: transparent;
    padding: 0;
    box-shadow: none;
  }
  .viz-inline {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }
  td.num .viz-inline { justify-content: flex-end; }
  .viz-legend {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-4);
    font-size: var(--text-xs);
    color: var(--text-muted);
  }
  .viz-legend-item { display: inline-flex; align-items: center; gap: var(--space-1); }
  .viz-swatch {
    width: 8px;
    height: 8px;
    border-radius: 2px;
    flex: none;
    background: var(--tone-neutral);
  }
  .viz-swatch.ok { background: var(--tone-ok); }
  .viz-swatch.warn { background: var(--tone-warn); }
  .viz-swatch.danger { background: var(--tone-danger); }
  .viz-swatch.info { background: var(--tone-info); }

  @container workspace (max-width: 58rem) {
    .cards-grid-6 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .bento-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @container workspace (max-width: 56rem) {
    .spend-category-grid:has(> :nth-child(4)) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @container workspace (max-width: 28rem) {
    .spend-category-grid:has(> :nth-child(4)) { grid-template-columns: minmax(0, 1fr); }
  }
  @container workspace (max-width: 24rem) {
    .bento-grid, .cards-grid-6 { grid-template-columns: minmax(0, 1fr); }
  }
}
`;
