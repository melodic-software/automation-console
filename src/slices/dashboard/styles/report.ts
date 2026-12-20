/**
 * Scoped standalone /report and offline static export styles.
 * Shares tokens.ts and components.ts with zero cascade collision and reflow-safe grids.
 */

export const REPORT_LAYER_CSS = `
@layer report {
  .report-doc {
    max-width: 84rem;
    margin-inline: auto;
    padding: clamp(1rem, 2.5vw, 2rem);
    display: grid;
    gap: var(--gap);
  }
  .report-doc header.hero {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: flex-start;
    gap: 0.9rem;
    padding-block-end: 1rem;
    border-block-end: 1px solid var(--border);
  }
  .report-doc .report-toc {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
    padding: 0.65rem 0.85rem;
    border-radius: var(--radius-md);
    background: var(--surface);
    border: 1px solid var(--border);
  }
  .report-doc .report-toc a {
    display: inline-flex;
    align-items: center;
    min-height: 2rem;
    padding: 0.2rem 0.6rem;
    border-radius: var(--radius-sm);
    font-size: var(--text-xs);
    background: var(--surface-elevated);
    border: 1px solid var(--edge);
    color: var(--text-primary);
  }
  .report-doc .report-toc a:hover { border-color: var(--accent); color: var(--accent); text-decoration: none; }
  .report-doc .table-wrap {
    overflow-x: auto;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
  }
  .report-doc table { width: 100%; border-collapse: collapse; }
  .report-doc th, .report-doc td {
    padding: var(--row-py) 0.72rem;
    text-align: start;
    border-block-end: 1px solid var(--border);
    font-size: var(--text-sm);
    vertical-align: top;
  }
  .report-doc th {
    background: var(--surface-elevated);
    color: var(--text-muted);
    font-size: var(--text-xs);
    font-weight: 630;
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .report-doc tr:last-child th, .report-doc tr:last-child td { border-block-end: none; }
  .report-doc footer {
    padding-block-start: 0.85rem;
    border-block-start: 1px solid var(--border);
    font-size: var(--text-sm);
    color: var(--text-muted);
  }
}
`;
