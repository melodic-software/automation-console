/**
 * Scoped standalone /report and offline static export styles.
 * Scopes header cell formatting strictly to `.report-doc thead th` so
 * body `<th scope="row">` cells preserve natural casing and weight.
 */

export const REPORT_LAYER_CSS = `
@layer report {
  .report-doc {
    max-width: 84rem;
    margin-inline: auto;
    padding: clamp(var(--space-4), 2.5vw, var(--space-8));
    display: grid;
    gap: var(--gap);
  }
  .report-doc header.hero {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--space-4);
    padding-block-end: var(--space-4);
    border-block-end: var(--border-w) solid var(--border);
  }
  .report-doc .report-toc {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    padding: var(--space-3);
    border-radius: var(--radius-md);
    background: var(--surface);
    border: var(--border-w) solid var(--border);
    box-shadow: var(--highlight-inset);
  }
  .report-doc .report-toc a {
    display: inline-flex;
    align-items: center;
    min-height: 2rem;
    padding: var(--space-1) var(--space-3);
    border-radius: var(--radius-sm);
    font-size: var(--text-xs);
    background: var(--surface-elevated);
    border: var(--border-w) solid var(--edge);
    color: var(--text-primary);
  }
  .report-doc .report-toc a:hover {
    border-color: var(--accent);
    color: var(--accent);
    text-decoration: none;
  }
  .report-doc .table-wrap {
    overflow-x: auto;
    background: var(--surface);
    border: var(--border-w) solid var(--border);
    border-radius: var(--radius-md);
  }
  .report-doc table {
    width: 100%;
    border-collapse: separate;
    border-spacing: 0;
  }
  .report-doc th, .report-doc td {
    padding: var(--row-py) var(--space-3);
    text-align: start;
    border-block-end: var(--border-w) solid var(--border-hairline);
    font-size: var(--text-sm);
    vertical-align: top;
    overflow-wrap: break-word;
    min-width: 0;
  }
  .report-doc thead th {
    background: var(--table-head-bg);
    color: var(--text-muted);
    font-size: var(--text-xs);
    font-weight: var(--fw-semibold);
    text-transform: uppercase;
    letter-spacing: 0.03em;
    border-block-end: var(--border-w) solid var(--border);
  }
  .report-doc tbody th[scope="row"] {
    font-weight: var(--fw-semibold);
    color: var(--text-primary);
  }
  .report-doc tr:last-child th,
  .report-doc tr:last-child td {
    border-block-end: 0;
  }
  @container workspace (max-width: 44rem) {
    .report-doc .table-wrap { overflow-x: visible; }
    .report-doc tbody th[scope="row"],
    .report-doc tr:last-child th[scope="row"] {
      padding: 0 0 var(--space-2);
      border-block-end: var(--border-w) solid var(--border);
    }
    .report-doc tbody td { padding: var(--space-1) 0; border: 0; text-align: end; }
    .report-doc tbody td[colspan] { text-align: start; }
  }
  .report-doc footer {
    padding-block-start: var(--space-3);
    border-block-start: var(--border-w) solid var(--border);
    font-size: var(--text-sm);
    color: var(--text-muted);
  }
}
`;
