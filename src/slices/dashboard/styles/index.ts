/**
 * Composes the unified @layer stylesheets for both the live Mission-Control
 * monitor (/styles.css) and standalone /report exports (/report.css / --out).
 */

import { CARDS_CSS } from "./cards.ts";
import { COMPONENTS_CSS } from "./components.ts";
import { OVERLAYS_CSS } from "./overlays.ts";
import { OVERRIDES_CSS } from "./overrides.ts";
import { REPORT_LAYER_CSS } from "./report.ts";
import { MONITOR_GRAIN_CSS, SHELL_CSS } from "./shell.ts";
import { TABLES_CSS } from "./tables.ts";
import { TOKENS_CSS } from "./tokens.ts";

export {
  ACCENT_IDS,
  ACCENT_TOKENS,
  buildDtcgTokenManifest,
  HIGH_CONTRAST_HEX_PALETTES,
  SIGNAL_HEX_PALETTES,
  SURFACE_ALIAS_PAIRS,
  SURFACE_HEX_PALETTES,
} from "./tokens.ts";

const LAYER_ORDER = "@layer tokens, base, shell, components, overlays, report, overrides;\n";

export const STYLE_LAYERS = Object.freeze({
  tokens: TOKENS_CSS,
  shell: SHELL_CSS,
  monitorGrain: MONITOR_GRAIN_CSS,
  components: COMPONENTS_CSS,
  cards: CARDS_CSS,
  tables: TABLES_CSS,
  overlays: OVERLAYS_CSS,
  report: REPORT_LAYER_CSS,
  overrides: OVERRIDES_CSS,
});

export function buildMonitorStylesheet(): string {
  return [
    LAYER_ORDER,
    TOKENS_CSS,
    SHELL_CSS,
    MONITOR_GRAIN_CSS,
    COMPONENTS_CSS,
    CARDS_CSS,
    TABLES_CSS,
    OVERLAYS_CSS,
    OVERRIDES_CSS,
  ].join("\n");
}

export function buildStandaloneReportStylesheet(): string {
  return [
    LAYER_ORDER,
    TOKENS_CSS,
    SHELL_CSS,
    COMPONENTS_CSS,
    CARDS_CSS,
    TABLES_CSS,
    REPORT_LAYER_CSS,
    OVERRIDES_CSS,
  ].join("\n");
}
