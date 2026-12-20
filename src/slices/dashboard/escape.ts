/**
 * Shared pure HTML-escaping leaf helper for the dashboard slice.
 * Kept import-free so both `copy-vocabulary.ts` and `section-renderers.ts` share one SSOT without cycles.
 */

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
