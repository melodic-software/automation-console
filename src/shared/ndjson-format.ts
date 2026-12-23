export interface FormatSchemaJsonOptions {
  readonly ndjson?: boolean;
}

export function formatSchemaJson(
  payload: Record<string, unknown>,
  options: FormatSchemaJsonOptions = {},
): string {
  const stamped = { schemaVersion: 1, ...payload };
  return options.ndjson ? `${JSON.stringify(stamped)}\n` : `${JSON.stringify(stamped, null, 2)}\n`;
}

export function escapeTableCell(value: unknown): string {
  return String(value ?? "")
    .replaceAll("|", "\\|")
    .replaceAll("\r\n", " ")
    .replaceAll("\n", " ");
}
