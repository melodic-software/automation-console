import { readFile } from "node:fs/promises";

import { describeUnreadableFile, isPlainObject, tryParseJson } from "../../shared/guards.ts";

export function parseJsonlRecords<T = unknown>(file: string, content: string): readonly T[] {
  return content.split(/\r?\n/u).flatMap((line, index) => {
    const text = line.trim();
    if (!text) return [];
    const record = tryParseJson(text);
    if (record.ok) return [record.value as T];
    throw new Error(
      `${file} is not valid JSON at line ${index + 1}. Fix: write one complete JSON record on that line, or delete the line if it was cut off while it was written. Not a fix: deleting the file`,
    );
  });
}

async function readTelemetryFile(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (isPlainObject(error) && error.code === "ENOENT") return "";
    throw new Error(describeUnreadableFile(`telemetry file ${filePath}`, "--telemetry", error));
  }
}

export async function readJsonlRecords<T = unknown>(filePath: string): Promise<readonly T[]> {
  return parseJsonlRecords<T>(`telemetry file ${filePath}`, await readTelemetryFile(filePath));
}
