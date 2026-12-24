export const TABLES_CSS = `
@layer components {
  .filter-bar, .filters {
    flex: 1 1 auto;
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: var(--space-2) var(--space-3);
    min-width: 0;
  }
  .filter-bar .search, .filters .search {
    flex: 1 1 18rem;
    min-width: 12rem;
    max-width: 28rem;
  }
  .filter-actions {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    flex: none;
  }
  .filter-bar a, .filters a {
    display: inline-flex;
    align-items: center;
    min-height: var(--control-h);
    padding-inline: var(--space-2);
  }

  .preset-popover-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
  }
  .preset-popover {
    position: absolute;
    inset-block-start: calc(100% + var(--space-2));
    inset-inline-end: 0;
    width: min(92vw, 20rem);
    z-index: var(--z-popover);
    padding: var(--space-3);
    border-radius: var(--radius-md);
    background: var(--surface);
    border: var(--border-w) solid var(--edge);
    box-shadow: var(--highlight-inset), var(--elevation-2);
    display: grid;
    gap: var(--space-3);
  }

  .table-shell {
    position: relative;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    border: var(--border-w) solid var(--table-border);
    border-radius: var(--radius-md);
    background-color: var(--surface);
    background-image:
      linear-gradient(to right, var(--surface), var(--surface)),
      linear-gradient(to right, var(--surface), var(--surface)),
      linear-gradient(to right, var(--scroll-shadow), transparent),
      linear-gradient(to left, var(--scroll-shadow), transparent);
    background-position: left center, right center, left center, right center;
    background-repeat: no-repeat;
    background-size: 20px 100%, 20px 100%, 12px 100%, 12px 100%;
    background-attachment: local, local, scroll, scroll;
    box-shadow: var(--highlight-inset);
  }
  .table-shell:focus-within { border-color: var(--edge); }

  .matrix {
    width: 100%;
    border-collapse: separate;
    border-spacing: 0;
    scroll-margin-top: calc(var(--topbar-h) + var(--space-8));
  }
  .matrix th, .matrix td {
    padding: var(--row-py) var(--space-3);
    text-align: start;
    border-block-end: var(--border-w) solid var(--border-hairline);
    font-size: var(--text-sm);
    vertical-align: middle;
    overflow-wrap: break-word;
    min-width: 0;
  }
  .matrix thead th {
    position: sticky;
    inset-block-start: 0;
    z-index: var(--z-sticky);
    background: var(--table-head-bg);
    color: var(--text-muted);
    font-size: var(--text-xs);
    font-weight: var(--fw-semibold);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    white-space: nowrap;
    border-block-end: var(--border-w) solid var(--border);
  }
  .matrix th.num, .matrix td.num {
    text-align: end;
    white-space: nowrap;
    font-variant-numeric: tabular-nums lining-nums;
  }
  .matrix.counts thead th {
    white-space: normal;
    line-height: 1.25;
    vertical-align: bottom;
  }
  .matrix.counts th, .matrix.counts td {
    padding: var(--row-py) 0.45rem;
  }
  .matrix.counts th:first-child, .matrix.counts td:first-child { padding-inline-start: var(--space-3); }
  .matrix.counts th:last-child, .matrix.counts td:last-child { padding-inline-end: var(--space-3); }
  .matrix.counts .repo-cell a {
    display: inline-block;
    max-width: 13.5rem;
    overflow: hidden;
    text-overflow: ellipsis;
    vertical-align: bottom;
  }
  .matrix.counts td[data-label="Notes"] { min-width: 6.5rem; white-space: normal; }
  @media (max-width: 84rem) {
    .matrix th, .matrix td { padding-inline: var(--space-2); }
    .matrix.counts .repo-cell a { max-width: 10.5rem; }
    .repo-badge { max-width: 11.5rem; overflow: hidden; text-overflow: ellipsis; }
  }
  @media (max-width: 72rem) {
    .matrix.data-grid thead th { white-space: normal; line-height: 1.25; }
    .matrix.data-grid th, .matrix.data-grid td { padding-inline: 0.4rem; }
    .matrix.data-grid .repo-cell { white-space: normal; }
    .matrix.data-grid .repo-cell-inner { flex-wrap: wrap; gap: 0.25rem; }
    .matrix.data-grid .repo-badge { max-width: 7.5rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .matrix.data-grid .age-cell { white-space: normal; max-width: 6.25rem; }
    .matrix.data-grid .col-actions { width: 4.25rem; white-space: nowrap; }
    .matrix.data-grid .icon-action-btn { width: 1.6rem; height: 1.6rem; }
  }
  .repo-cell {
    white-space: nowrap;
    font-weight: var(--fw-medium);
  }
  .repo-cell-inner { display: inline-flex; align-items: center; gap: var(--space-2); }
  .repo-badge {
    display: inline-flex;
    align-items: center;
    padding: 0.1rem var(--space-2);
    border-radius: var(--radius-xs);
    border: var(--border-w) solid var(--border);
    background: var(--bg);
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    font-weight: var(--fw-semibold);
    text-decoration: none;
  }
  .repo-badge:hover { border-color: var(--accent); background: var(--accent-soft); text-decoration: none; }
  .pr-num { font-family: var(--font-mono); font-size: var(--text-xs); color: var(--text-muted); }
  .item-title-link { color: var(--text-primary); font-weight: var(--fw-semibold); }
  .item-meta-line { display: flex; align-items: center; gap: var(--space-1); flex-wrap: wrap; margin-block-start: var(--space-1); }
  .signal-cell-inner { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-1); }
  .signal-reason { font-size: var(--text-xs); color: var(--text-muted); }
  .age-cell { white-space: nowrap; font-family: var(--font-mono); font-size: var(--text-xs); color: var(--text-muted); }
  .sort-th-btn { color: inherit; font-weight: inherit; text-decoration: none; display: inline-flex; align-items: center; gap: var(--space-1); }
  .sort-th-btn:hover { color: var(--text-primary); text-decoration: none; }
  .sort-th-btn.active { color: var(--accent); }
  .row-actions-group { display: inline-flex; align-items: center; justify-content: flex-end; gap: var(--space-1); }
  .icon-action-btn {
    width: 1.85rem;
    height: 1.85rem;
    border-radius: var(--radius-xs);
    border: var(--border-w) solid transparent;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
  }
  .icon-action-btn:hover { background: var(--surface-elevated); border-color: var(--border); color: var(--text-primary); text-decoration: none; }
  .icon-action-btn[aria-expanded="true"] { background: var(--accent-soft); border-color: var(--accent-ring); color: var(--accent); }
  .num-muted { color: var(--text-muted); }
  .wip-over { color: var(--tone-warn); font-weight: var(--fw-bold); }
  .cell-blind-spot {
    display: inline-flex;
    align-items: center;
    padding: 0.08rem var(--space-2);
    border-radius: var(--radius-xs);
    border: var(--border-w) dashed var(--edge);
    background: transparent;
    color: var(--text-muted);
    font-size: var(--text-xs);
    font-weight: var(--fw-medium);
  }
  .cell-group {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1);
    min-width: 0;
  }
  .matrix tbody tr:hover { background: var(--table-row-hover); }
  .matrix tbody tr.chosen { background: var(--chosen-bg); }
  .matrix tbody tr:last-child th,
  .matrix tbody tr:last-child td {
    border-block-end: 0;
  }

  .pr-actions, .action-slot {
    display: inline-flex;
    flex-wrap: nowrap;
    align-items: center;
    justify-content: flex-end;
    gap: var(--space-1);
  }
  .pr-actions .btn-sm,
  .action-slot .btn-sm,
  .action-slot-item {
    min-width: 4.5rem;
    justify-content: center;
  }
  .action-link {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-1);
    min-height: 2rem;
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    font-size: var(--text-xs);
    font-weight: var(--fw-medium);
    color: var(--text-secondary);
    border: var(--border-w) solid var(--border);
    background: transparent;
    white-space: nowrap;
    text-decoration: none;
  }
  .action-link::after { content: ""; position: absolute; inset: -6px; }
  .action-link:hover {
    border-color: var(--edge);
    background: var(--state-hover);
    color: var(--text-primary);
    text-decoration: none;
  }

  .record {
    padding: var(--card-p);
    background: var(--surface-elevated);
    scroll-margin-top: calc(var(--topbar-h) + var(--space-8));
  }
  .record dl {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
    gap: var(--space-2) var(--space-4);
  }
  .record dt { font-size: var(--text-xs); color: var(--text-muted); }
  .record dd {
    font-size: var(--text-sm);
    color: var(--text-primary);
    overflow-wrap: break-word;
    min-width: 0;
  }
  .paging { padding-block: var(--space-1); }

  @media (min-width: 48rem) and (max-width: 64rem) {
    .matrix tbody th[scope="row"],
    .matrix thead th:first-child {
      position: sticky;
      inset-inline-start: 0;
      z-index: var(--z-sticky);
      background: var(--surface);
      border-inline-end: var(--border-w) solid var(--border-hairline);
    }
    .matrix thead th:first-child {
      z-index: calc(var(--z-sticky) + 1);
      background: var(--table-head-bg);
    }
    .matrix tbody tr:hover th[scope="row"] { background: var(--table-row-hover); }
    .matrix tbody tr.chosen th[scope="row"] { background: var(--chosen-bg); }
  }

  @container workspace (max-width: 44rem) {
    .table-shell { overflow-x: clip; background-image: none; }
    .matrix { display: block; width: 100%; }
    .matrix thead {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    .matrix tbody { display: grid; gap: var(--space-3); padding: var(--space-3); }
    .matrix tbody tr {
      display: grid;
      gap: var(--space-2);
      min-width: 0;
      padding: var(--space-3);
      border: var(--border-w) solid var(--border);
      border-radius: var(--radius-sm);
      background: var(--surface-elevated);
    }
    .matrix tbody th[scope="row"] {
      display: block;
      min-width: 0;
      padding: 0 0 var(--space-2);
      border-block-end: var(--border-w) solid var(--border);
      font-weight: var(--fw-semibold);
      white-space: normal;
    }
    .matrix tbody th[scope="row"] .repo-cell-inner {
      flex-wrap: wrap;
      max-width: 100%;
    }
    .matrix tbody td {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-1) var(--space-3);
      min-width: 0;
      padding: var(--space-1) 0;
      border: 0;
      text-align: end;
    }
    .matrix tbody td.item-cell {
      flex-direction: column;
      align-items: flex-start;
      text-align: start;
      gap: var(--space-1);
    }
    .matrix tbody td.item-cell .item-meta-line { max-width: 100%; }
    .matrix tbody td.signal-cell .signal-cell-inner {
      align-items: flex-end;
      text-align: end;
      min-width: 0;
      max-width: 100%;
    }
    .matrix tbody td::before {
      content: attr(data-label);
      font-size: var(--text-xs);
      font-weight: var(--fw-semibold);
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      text-align: start;
      flex: none;
    }
    .matrix tbody tr.detail-row { padding: 0; border: 0; background: transparent; }
    .matrix tbody tr.detail-row td { display: block; padding: 0; text-align: start; }
    .matrix tbody tr.detail-row td::before { display: none; }
    .matrix tbody td[colspan] { display: block; text-align: start; }
    .matrix tbody td[colspan]::before { display: none; }
    .matrix tbody td > .cell-group { justify-content: flex-end; }
    .pr-actions, .action-slot { flex-wrap: wrap; justify-content: flex-end; }
  }
}
`;
