import { readFile } from "node:fs/promises";

export function parseJsonlRecords<T = unknown>(content: string): readonly T[] {
  return content
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as T);
}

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
