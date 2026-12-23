/**
 * JSONL file reader for `slices/daemon`.
 */

import { readFile } from "node:fs/promises";

/** Parse JSONL text, skipping blank lines and throwing on malformed ones. */
export function parseJsonlRecords<T = unknown>(text: string): readonly T[] {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as T);
}

/** Read non-empty JSONL lines from disk, skipping blank lines cleanly. */
export async function readJsonlRecords<T = unknown>(filePath: string): Promise<readonly T[]> {
  try {
    return parseJsonlRecords<T>(await readFile(filePath, "utf8"));
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      (error as { readonly code?: unknown }).code === "ENOENT"
    ) {
      return [];
    }
    throw error;
  }
}
