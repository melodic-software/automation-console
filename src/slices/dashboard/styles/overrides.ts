export const OVERRIDES_CSS = `
@layer overrides {
  [hidden]:not([data-transitioning]) {
    display: none !important;
  }

  @media (min-width: 60.01rem) {
    .menu-toggle,
    .rail-close,
    .rail-backdrop,
    .rail-mobile-head {
      display: none;
    }
  }

  :root[data-frozen-motion="true"] *,
  :root[data-frozen-motion="true"] *::before,
  :root[data-frozen-motion="true"] *::after {
    animation-duration: 0.001ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important;
    scroll-behavior: auto !important;
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      animation-duration: 0.001ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.001ms !important;
      scroll-behavior: auto !important;
    }
    ::view-transition-group(*),
    ::view-transition-old(*),
    ::view-transition-new(*) {
      animation-duration: 0.001ms !important;
    }
  }

  @media (prefers-reduced-transparency: reduce) {
    :root {
      --surface-glass: var(--surface);
    }
    .drawer-backdrop,
    .ac-term-modal-backdrop,
    .popover {
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
    }
  }

  @media (forced-colors: active) {
    body::before,
    body::after {
      display: none !important;
    }
    :focus-visible {
      outline: 2px solid Highlight;
      outline-offset: 2px;
      box-shadow: none;
    }
    .rail-link[aria-current="page"],
    .chosen {
      outline: 2px solid Highlight;
      outline-offset: -2px;
    }
    .btn-primary {
      forced-color-adjust: none;
      background: ButtonFace;
      color: ButtonText;
      border: 2px solid Highlight;
    }
    .tab-btn[aria-current="page"],
    .tab-btn[aria-selected="true"],
    .review-tab[aria-selected="true"],
    .facet-btn[aria-current="true"],
    .seg-btn[aria-pressed="true"],
    .chip[aria-pressed="true"],
    .cap-chip[aria-pressed="true"] {
      outline: 2px solid Highlight;
      outline-offset: -2px;
    }
    .tree-node,
    .proto-preview-panel {
      border-color: CanvasText;
    }
    [role="switch"] {
      border: 2px solid ButtonText;
      background: Canvas;
    }
    [role="switch"]::before {
      background: ButtonText;
    }
    .switch-input:checked,
    [role="switch"]:not(input)[aria-checked="true"] {
      border-color: Highlight;
      background: Highlight;
    }
    .switch-input:checked::before,
    [role="switch"]:not(input)[aria-checked="true"]::before {
      background: HighlightText;
    }
    .badge:not(.badge-ok)::before,
    .signal:not(.ok)::before {
      background: CanvasText;
    }
    .badge.badge-ok::before,
    .signal.ok::before {
      background: none;
      border-color: CanvasText;
    }
    .pulse-dot {
      background: CanvasText;
    }
    .pulse-dot.paused {
      background: none;
      border-color: CanvasText;
    }
    .pulse-dot.warn {
      background: CanvasText;
    }
    .sparkline polyline,
    .meter-bar rect,
    .stage-chart rect {
      stroke: CanvasText;
    }
  }

  @media print {
    .topbar,
    .rail,
    .rail-backdrop,
    .popover,
    .drawer,
    .drawer-backdrop,
    .toast-stack,
    .hil-panel,
    .filters,
    .filter-bar,
    .preset-popover-wrap,
    .paging,
    body::before,
    body::after {
      display: none !important;
    }
    body {
      background: #ffffff !important;
      color: #0f172a !important;
    }
    .shell {
      display: block;
    }
    main {
      max-width: none;
      padding: 0;
    }
    .collection-banner {
      position: static !important;
    }
    .card,
    .table-shell {
      box-shadow: none !important;
      break-inside: avoid;
    }
  }
}
`;
