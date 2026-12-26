export const SHELL_CSS = `
@layer base {
  *, *::before, *::after { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; scroll-padding-top: calc(var(--topbar-h) + var(--space-12)); }
  :root:not([data-theme="light"]) { -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; }
  @media (prefers-color-scheme: light) {
    :root[data-theme="auto"] { -webkit-font-smoothing: auto; -moz-osx-font-smoothing: auto; }
  }
  body {
    margin: 0;
    padding: 0;
    font: var(--fw-regular) var(--text-base)/1.5 var(--font-sans);
    font-variant-numeric: tabular-nums lining-nums;
    font-feature-settings: "cv02", "cv03", "cv04", "cv11";
    background-color: var(--bg);
    color: var(--text-primary);
    min-height: 100dvh;
  }
  body::before {
    content: "";
    position: fixed;
    inset: 0;
    z-index: -1;
    pointer-events: none;
    background-image: var(--bg-glow, none);
  }
  h1, h2, h3, h4, p, ul, ol, dl, dd, pre { margin: 0; }
  ul, ol { padding: 0; list-style: none; }
  button, input, select, textarea { font: inherit; color: inherit; }
  a { color: var(--accent); text-decoration: none; font-weight: var(--fw-medium); }
  a:hover { text-decoration: underline; text-underline-offset: 3px; }
  code, .mono {
    font-family: var(--font-mono);
    font-size: 0.82rem;
    font-variant-numeric: slashed-zero tabular-nums;
    font-variant-ligatures: none;
    color: var(--accent);
    overflow-wrap: break-word;
    min-width: 0;
  }
  h1 { font-size: var(--text-2xl); font-weight: var(--fw-bold); letter-spacing: -0.025em; line-height: 1.25; overflow-wrap: break-word; min-width: 0; }
  h2 { font-size: var(--text-lg); font-weight: var(--fw-semibold); letter-spacing: -0.015em; line-height: 1.3; overflow-wrap: break-word; min-width: 0; }
  h3 { font-size: var(--text-base); font-weight: var(--fw-semibold); line-height: 1.35; overflow-wrap: break-word; min-width: 0; }
  h4 { font-size: var(--text-xs); font-weight: var(--fw-semibold); text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-muted); }
  h1, h2, h3, .kpi-tile-val { text-wrap: balance; }
  .prose, .note, .section-note, .empty-state { text-wrap: pretty; }
  small, .muted, .note, .section-note { font-size: var(--text-sm); color: var(--text-muted); }
  ::selection { background: var(--accent); color: var(--ink); }
  ::placeholder { color: var(--text-muted); opacity: 1; }
  * { scrollbar-color: var(--border) transparent; scrollbar-width: thin; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; box-shadow: 0 0 0 2px var(--bg); }
  :target, [tabindex="-1"]:focus { scroll-margin-top: calc(var(--topbar-h) + var(--space-8)); }
  @supports (text-box-trim: trim-both) {
    .badge, .signal, .kbd, .kpi-tile-val, .live-pill { text-box-trim: trim-both; text-box-edge: cap alphabetic; }
  }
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
    inset-inline-start: var(--space-3);
    z-index: var(--z-toast);
    padding: var(--space-2) var(--space-4);
    background: var(--accent);
    color: var(--ink);
    font-weight: var(--fw-semibold);
    border-radius: var(--radius-sm);
    box-shadow: var(--elevation-2);
  }
  .skip:focus { inset-block-start: var(--space-3); text-decoration: none; }
  @view-transition { navigation: auto; }
}

@layer shell {
  .topbar {
    position: sticky;
    inset-block-start: 0;
    z-index: var(--z-topbar);
    min-height: var(--topbar-h);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2) var(--space-3);
    padding-block: var(--space-2);
    padding-inline: calc(var(--space-4) + env(safe-area-inset-left, 0px)) calc(var(--space-5) + env(safe-area-inset-right, 0px));
    background: var(--surface-glass);
    backdrop-filter: blur(16px) saturate(145%);
    -webkit-backdrop-filter: blur(16px) saturate(145%);
    border-block-end: var(--border-w) solid var(--border);
  }
  .topbar-left { display: flex; align-items: center; gap: var(--space-2); min-width: 0; flex: 1 1 auto; }
  .topbar-right { display: flex; align-items: center; gap: var(--space-2); min-width: 0; flex-shrink: 0; }
  @media (min-width: 60.01rem) { .topbar { flex-wrap: nowrap; } }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--text-primary);
    font-weight: var(--fw-semibold);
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
    border: var(--border-w) solid var(--accent-ring);
    color: var(--accent);
    flex: none;
  }
  .crumb-sep { color: var(--text-muted); font-size: var(--text-sm); flex: none; }
  .crumb-hub { font-size: 0.88rem; font-weight: var(--fw-medium); color: var(--text-secondary); min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .scope-pill {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    min-height: 2.1rem;
    padding-inline: var(--space-2) var(--space-1);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid var(--edge);
    background: var(--surface-elevated);
    box-shadow: var(--highlight-inset);
    flex: 0 1 16.5rem;
    max-width: 16.5rem;
    min-width: 0;
  }
  .scope-pill:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; box-shadow: 0 0 0 2px var(--bg); border-color: var(--accent); }
  .scope-pill select {
    font-weight: var(--fw-medium);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
  }
  .scope-pill select:focus-visible { outline: none; box-shadow: none; }
  .scope-pill select option { background: var(--surface); color: var(--text-primary); }
  .scope-clear {
    position: relative;
    width: 1.5rem;
    height: 1.5rem;
    border-radius: var(--radius-xs);
    border: 0;
    background: var(--surface-hover);
    color: var(--text-secondary);
    display: grid;
    place-items: center;
    cursor: pointer;
    flex: none;
  }
  .scope-clear::after { content: ""; position: absolute; inset: -6px; }
  .scope-clear:hover { background: var(--accent); color: var(--ink); text-decoration: none; }

  .menu-toggle, .rail-close, .rail-backdrop, .rail-mobile-head { display: none; }

  .shell { display: grid; grid-template-columns: var(--rail-w) minmax(0, 1fr); min-height: calc(100dvh - var(--topbar-h)); }
  .rail {
    position: sticky;
    inset-block-start: var(--topbar-h);
    height: calc(100dvh - var(--topbar-h));
    z-index: var(--z-rail);
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    padding: var(--space-3) var(--space-2) calc(var(--space-4) + env(safe-area-inset-bottom, 0px));
    background: var(--surface-glass);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border-inline-end: var(--border-w) solid var(--border);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .rail-group-label {
    font-size: var(--text-xs);
    font-weight: var(--fw-semibold);
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-muted);
    padding: var(--space-2) var(--space-2) var(--space-1);
  }
  .rail-list { display: grid; gap: var(--space-1); }
  .rail-link {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 2.35rem;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid transparent;
    color: var(--text-secondary);
    font-size: 0.88rem;
    font-weight: var(--fw-medium);
    text-decoration: none;
  }
  .rail-link svg { flex: none; color: var(--text-muted); }
  .rail-link-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rail-link:hover { background: var(--surface-hover); color: var(--text-primary); text-decoration: none; }
  .rail-link[aria-current="page"] {
    background: var(--accent-soft);
    border-color: var(--accent-ring);
    box-shadow: var(--highlight-inset);
    color: var(--text-primary);
    font-weight: var(--fw-semibold);
  }
  .rail-link[aria-current="page"] svg { color: var(--accent); }
  .nav-count {
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    font-weight: var(--fw-semibold);
    padding: 0.08rem 0.45rem;
    border-radius: var(--radius-pill);
    background: var(--surface-elevated);
    color: var(--text-secondary);
    flex: none;
  }
  .nav-count.warn { background: var(--tone-warn-bg); color: var(--tone-warn); }
  .nav-count.danger { background: var(--tone-danger-bg); color: var(--tone-danger); }
  .nav-count.accent { background: var(--accent-soft); color: var(--accent); }
  .nav-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; display: inline-block; background: var(--tone-neutral); }
  .nav-dot.ok { background: var(--tone-ok); }
  .nav-dot.warn { background: var(--tone-warn); }
  .nav-dot.danger { background: var(--tone-danger); }
  .rail-footer { margin-block-start: var(--space-4); padding-block-start: var(--space-3); border-block-start: var(--border-w) solid var(--border); display: grid; gap: var(--space-1); }
  .footer-btn {
    width: 100%;
    min-height: 2.15rem;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    border: var(--border-w) solid transparent;
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--text-sm);
    font-weight: var(--fw-medium);
    cursor: pointer;
    text-align: start;
    text-decoration: none;
  }
  .footer-btn:hover { background: var(--surface-hover); color: var(--text-primary); border-color: var(--border-hairline); text-decoration: none; }
  .footer-btn-left { display: inline-flex; align-items: center; gap: var(--space-2); min-width: 0; }
  .footer-icon-slot { width: 1rem; height: 1rem; display: inline-grid; place-items: center; flex: none; }
  .rail-summary { display: block; padding: var(--space-1) var(--space-2); font-size: var(--text-xs); color: var(--text-muted); }

  .main-wrap { display: flex; flex-direction: column; min-width: 0; }
  .workspace-split { flex: 1; display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; }
  .workspace-split.inspector-open { grid-template-columns: minmax(0, 1fr) var(--inspector-w); }
  main {
    flex: 1;
    view-transition-name: workspace-main;
    container-type: inline-size;
    container-name: workspace;
    width: 100%;
    max-width: 105rem;
    min-width: 0;
    margin-inline: auto;
    padding: var(--gap) clamp(var(--space-4), 2.6vw, 2.25rem) var(--space-10);
    display: grid;
    gap: var(--gap);
    align-content: start;
  }
  .inspector-sheet {
    position: sticky;
    inset-block-start: var(--topbar-h);
    height: calc(100dvh - var(--topbar-h));
    background: var(--surface);
    border-inline-start: var(--border-w) solid var(--border);
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    min-width: 0;
    overflow: hidden;
  }
  .inspector-sheet-head {
    padding: var(--space-4) var(--space-5);
    border-block-end: var(--border-w) solid var(--border);
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-3);
  }
  .inspector-sheet-title { font-size: var(--text-base); font-weight: var(--fw-semibold); line-height: 1.35; }
  .inspector-sheet-body {
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: var(--space-4) var(--space-5) var(--space-8);
    display: grid;
    gap: var(--space-4);
    align-content: start;
  }
  .insp-section { display: grid; gap: var(--space-2); }
  .insp-card {
    padding: var(--space-3) var(--space-4);
    border-radius: var(--radius-md);
    background: var(--bg);
    border: var(--border-w) solid var(--border);
    display: grid;
    gap: var(--space-2);
  }
  .insp-label { font-size: var(--text-xs); font-weight: var(--fw-semibold); text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-muted); }
  .insp-explain { font-size: var(--text-xs); color: var(--text-muted); line-height: 1.45; }
  .bullet-list { padding-inline-start: var(--space-4); list-style: disc; display: grid; gap: var(--space-1); font-size: var(--text-sm); color: var(--text-secondary); }
  @media (max-width: 96rem) {
    .workspace-split.inspector-open { grid-template-columns: minmax(0, 1fr); }
    .inspector-sheet {
      position: fixed;
      inset-block: 0;
      inset-inline-end: 0;
      height: 100dvh;
      width: min(94vw, var(--inspector-w));
      z-index: var(--z-drawer);
      box-shadow: var(--elevation-2);
    }
  }
  footer.shell-footer {
    border-block-start: var(--border-w) solid var(--border);
    padding-block: var(--space-4) calc(var(--space-4) + env(safe-area-inset-bottom, 0px));
    padding-inline: calc(clamp(var(--space-4), 2.6vw, 2.25rem) + env(safe-area-inset-left, 0px)) calc(clamp(var(--space-4), 2.6vw, 2.25rem) + env(safe-area-inset-right, 0px));
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2) var(--space-5);
    font-size: var(--text-sm);
    color: var(--text-muted);
  }
  .footer-links { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1) var(--space-4); }
  .footer-links > a, .footer-links > button { display: inline-flex; align-items: center; gap: var(--space-1); min-height: 2rem; padding-block: 0; font-size: var(--text-sm); line-height: 1.25; }

  @media (max-width: 60rem) {
    .shell { grid-template-columns: minmax(0, 1fr); }
    .menu-toggle, .rail-close { display: inline-flex; }
    .rail-mobile-head { display: flex; }
    .crumb-sep, .crumb-hub, .cmd-hint-text { display: none; }
    .scope-pill { max-width: 12rem; }
    .rail {
      position: fixed;
      inset-block: 0;
      inset-inline-start: 0;
      height: 100dvh;
      width: min(84vw, 18rem);
      padding-block-start: calc(var(--space-3) + env(safe-area-inset-top, 0px));
      padding-inline-start: calc(var(--space-2) + env(safe-area-inset-left, 0px));
      z-index: var(--z-drawer);
      transform: translateX(-104%);
      box-shadow: var(--elevation-2);
    }
    :dir(rtl) .rail { transform: translateX(104%); }
    .rail.open, .rail[data-open="true"] { transform: translateX(0); }
    .rail-backdrop.open, .rail-backdrop[data-open="true"] { display: block; position: fixed; inset: 0; z-index: var(--z-backdrop); background: var(--scrim-bg); backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px); }
  }
  @media (max-width: 36rem) {
    .topbar { padding-inline: calc(var(--space-2) + env(safe-area-inset-left, 0px)) calc(var(--space-2) + env(safe-area-inset-right, 0px)); gap: var(--space-2); }
    .brand-text, .live-pill-label, .customize-label, .cmd-kbd { display: none; }
    .scope-pill { max-width: 10rem; min-height: 2.75rem; padding-inline: var(--space-2) var(--space-1); }
  }
  @media (max-width: 25rem) {
    .topbar-left { display: contents; }
    .menu-toggle { order: 1; }
    .brand { order: 2; margin-inline-end: auto; }
    .topbar-right { order: 3; }
    .scope-pill { order: 4; flex: 1 0 100%; max-width: 100%; min-height: 2.5rem; }
    .scope-pill select { flex: 1; }
  }
}
`;

export const MONITOR_GRAIN_CSS = `
@layer shell {
  :root:not([data-theme="light"]) body::after {
    content: "";
    position: fixed;
    inset: 0;
    z-index: -1;
    pointer-events: none;
    background-image: url("/noise.svg");
    background-repeat: repeat;
    opacity: 0.025;
  }
  @media (prefers-color-scheme: light) {
    :root[data-theme="auto"] body::after { display: none; }
  }
}
`;
