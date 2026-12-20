/**
 * Base reset, logical-property layout shell, 56px glass topbar, left glass rail,
 * mobile drawer, container query context, forced-colors, reduced-motion, and print styles.
 */

export const SHELL_CSS = `
@layer base {
  *, *::before, *::after { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0;
    padding: 0;
    font: 400 var(--text-base)/1.5 var(--font-sans);
    font-variant-numeric: tabular-nums;
    background-color: var(--bg);
    background-image: var(--bg-glow, none);
    background-attachment: fixed;
    color: var(--text-primary);
    min-height: 100dvh;
  }
  h1, h2, h3, h4, p, ul, ol, dl, dd, pre { margin: 0; }
  ul, ol { padding: 0; list-style: none; }
  button, input, select, textarea { font: inherit; color: inherit; }
  a { color: var(--accent); text-decoration: none; font-weight: 560; }
  a:hover { text-decoration: underline; text-underline-offset: 3px; }
  code, .mono { font-family: var(--font-mono); font-size: 0.82rem; color: var(--accent); overflow-wrap: anywhere; }
  h1 { font-size: var(--text-2xl); font-weight: 660; letter-spacing: -0.025em; line-height: 1.2; }
  h2 { font-size: var(--text-lg); font-weight: 620; letter-spacing: -0.015em; line-height: 1.3; }
  h3 { font-size: var(--text-base); font-weight: 600; line-height: 1.35; }
  h4 { font-size: var(--text-xs); font-weight: 650; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-muted); }
  small, .muted, .note, .section-note { font-size: var(--text-sm); color: var(--text-muted); }
  ::selection { background: var(--accent); color: var(--ink); }
  ::placeholder { color: var(--text-muted); opacity: 1; }
  * { scrollbar-color: var(--edge) var(--bg); }
  :focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }
  .skip {
    position: fixed;
    inset-block-start: -100px;
    inset-inline-start: 0.75rem;
    z-index: 1000;
    padding: 0.55rem 0.95rem;
    background: var(--accent);
    color: var(--ink);
    font-weight: 620;
    border-radius: var(--radius-sm);
    box-shadow: var(--elevation-2);
  }
  .skip:focus { inset-block-start: 0.75rem; text-decoration: none; }
  @view-transition { navigation: auto; }
}

@layer shell {
  .topbar {
    position: sticky;
    inset-block-start: 0;
    z-index: 40;
    min-height: var(--topbar-h);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.65rem;
    padding-inline: 1rem 1.25rem;
    background: var(--surface-glass);
    backdrop-filter: blur(16px) saturate(145%);
    -webkit-backdrop-filter: blur(16px) saturate(145%);
    border-block-end: 1px solid var(--border);
  }
  .topbar-left, .topbar-right { display: flex; align-items: center; gap: 0.55rem; min-width: 0; }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    color: var(--text-primary);
    font-weight: 650;
    font-size: 0.95rem;
    white-space: nowrap;
  }
  .brand:hover { text-decoration: none; }
  .brand-mark {
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    border-radius: var(--radius-sm);
    background: var(--accent-soft);
    border: 1px solid var(--accent-ring);
    color: var(--accent);
    flex: none;
  }
  .crumb-sep { color: var(--text-muted); font-size: var(--text-sm); }
  .crumb-hub { font-size: 0.88rem; font-weight: 560; color: var(--text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .scope-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    min-height: 2.1rem;
    padding-inline: 0.6rem 0.25rem;
    border-radius: var(--radius-pill);
    border: 1px solid var(--edge);
    background: var(--surface-elevated);
    max-width: 16rem;
    min-width: 0;
    overflow: hidden;
  }
  .scope-pill select {
    border: 0;
    background: transparent;
    color: var(--text-primary);
    font-size: var(--text-sm);
    font-weight: 560;
    min-width: 0;
    max-width: 12.5rem;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
  }
  .scope-pill select option { background: var(--surface); color: var(--text-primary); }
  .scope-clear {
    width: 1.5rem;
    height: 1.5rem;
    border-radius: var(--radius-pill);
    border: 0;
    background: var(--surface-hover);
    color: var(--text-secondary);
    display: grid;
    place-items: center;
    cursor: pointer;
    flex: none;
  }
  .scope-clear:hover { background: var(--accent); color: var(--ink); }
  .scope-clear[hidden] { display: none; }

  .menu-toggle, .rail-close, .rail-backdrop { display: none; }
  .rail-mobile-head { display: none; }
  @media (min-width: 60.01rem) {
    .menu-toggle, .rail-close, .rail-mobile-head { display: none !important; }
  }

  .shell {
    display: grid;
    grid-template-columns: var(--rail-w) minmax(0, 1fr);
    min-height: calc(100dvh - var(--topbar-h));
  }
  .rail {
    position: sticky;
    inset-block-start: var(--topbar-h);
    height: calc(100dvh - var(--topbar-h));
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    padding: 0.85rem 0.65rem;
    background: var(--surface-glass);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border-inline-end: 1px solid var(--border);
    overflow-y: auto;
  }
  .rail-group-label {
    font-size: var(--text-xs);
    font-weight: 650;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-muted);
    padding: 0.45rem 0.6rem 0.25rem;
  }
  .rail-list { display: grid; gap: 0.2rem; }
  .rail-link {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-height: 2.35rem;
    padding: 0.45rem 0.65rem;
    border-radius: var(--radius-sm);
    border: 1px solid transparent;
    color: var(--text-secondary);
    font-size: 0.88rem;
    font-weight: 520;
    text-decoration: none;
  }
  .rail-link:hover { background: var(--surface-hover); color: var(--text-primary); text-decoration: none; }
  .rail-link[aria-current="page"] {
    background: var(--accent-soft);
    border-color: var(--accent-ring);
    border-inline-start: 3px solid var(--accent);
    color: var(--text-primary);
    font-weight: 620;
  }
  .rail-footer {
    margin-block-start: 1rem;
    padding-block-start: 0.85rem;
    border-block-start: 1px solid var(--border);
    display: grid;
    gap: 0.5rem;
  }

  .main-wrap { display: flex; flex-direction: column; min-width: 0; }
  main {
    flex: 1;
    container-type: inline-size;
    container-name: workspace;
    width: 100%;
    max-width: 90rem;
    min-width: 0;
    margin-inline: auto;
    padding: var(--gap) clamp(1rem, 2.6vw, 2.25rem) 2.5rem;
    display: grid;
    gap: var(--gap);
    align-content: start;
  }
  footer.shell-footer {
    border-block-start: 1px solid var(--border);
    padding: 0.9rem clamp(1rem, 2.6vw, 2.25rem);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1.25rem;
    font-size: var(--text-sm);
    color: var(--text-muted);
  }
  .footer-links { display: flex; flex-wrap: wrap; gap: 0.9rem; }

  @media (max-width: 60rem) {
    .shell { grid-template-columns: minmax(0, 1fr); }
    .menu-toggle, .rail-close { display: inline-flex; }
    .rail-mobile-head { display: flex; }
    .crumb-sep, .crumb-hub, .cmd-hint-text { display: none; }
    .scope-pill { max-width: 11.5rem; }
    .scope-pill select { max-width: 8.5rem; }
    .rail {
      position: fixed;
      inset-block: 0;
      inset-inline-start: 0;
      height: 100dvh;
      width: min(84vw, 290px);
      z-index: 80;
      transform: translateX(-104%);
      box-shadow: var(--elevation-2);
    }
    .rail.open, .rail[data-open="true"] { transform: translateX(0); }
    .rail-backdrop.open {
      display: block;
      position: fixed;
      inset: 0;
      z-index: 75;
      background: rgba(0, 0, 0, 0.55);
    }
  }
  @media (max-width: 36rem) {
    .topbar { padding-inline: 0.6rem; gap: 0.4rem; }
    .brand-text, .live-pill-label, .customize-label, .cmd-kbd { display: none; }
    .menu-toggle, .cmd-trigger, .live-pill, .customize-trigger {
      min-width: 2.75rem;
      min-height: 2.75rem;
      height: 2.75rem;
      padding-inline: 0.5rem;
      justify-content: center;
    }
    .scope-pill { max-width: 9.25rem; min-height: 2.75rem; padding-inline: 0.45rem 0.2rem; }
    .scope-pill select { max-width: 6.75rem; font-size: var(--text-xs); }
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      animation-duration: 0.001ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.001ms !important;
      scroll-behavior: auto !important;
    }
  }

  @media (forced-colors: active) {
    .rail-link[aria-current="page"], .chosen { outline: 2px solid Highlight; outline-offset: -2px; }
    :focus-visible { outline-color: Highlight; }
    .badge:not(.badge-ok):not(.ok)::before { background: CanvasText; }
    .badge.badge-ok::before, .badge.ok::before { background: none; border-color: CanvasText; }
  }

  @media print {
    .topbar, .rail, .rail-backdrop, .popover, .drawer, .drawer-backdrop, .toast-stack, .hil-panel, .filters, .paging { display: none !important; }
    body { background: #ffffff !important; color: #0f172a !important; }
    .shell { display: block; }
    main { max-width: none; padding: 0; }
    .collection-banner { position: static !important; }
  }
}
`;
