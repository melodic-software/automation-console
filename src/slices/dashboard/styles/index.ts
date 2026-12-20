/**
 * Composes the unified @layer stylesheets for both the live Mission-Control
 * monitor (/styles.css) and standalone /report static exports.
 */

import { COMPONENTS_CSS } from "./components.ts";
import { OVERLAYS_CSS } from "./overlays.ts";
import { REPORT_LAYER_CSS } from "./report.ts";
import { SHELL_CSS } from "./shell.ts";
import { TOKENS_CSS } from "./tokens.ts";

export { ACCENT_IDS, ACCENT_TOKENS, SIGNAL_HEX_PALETTES, SURFACE_HEX_PALETTES } from "./tokens.ts";

const LAYER_ORDER = "@layer tokens, base, shell, components, overlays, report;\n";

export function buildMonitorStylesheet(): string {
  return [LAYER_ORDER, TOKENS_CSS, SHELL_CSS, COMPONENTS_CSS, OVERLAYS_CSS].join("\n");
}

export function buildStandaloneReportStylesheet(): string {
  return [LAYER_ORDER, TOKENS_CSS, SHELL_CSS, COMPONENTS_CSS, REPORT_LAYER_CSS].join("\n");
}
