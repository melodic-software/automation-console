import { readFile } from "node:fs/promises";

import { describeUnreadableFile, isPlainObject, tryParseJson } from "../../shared/guards.ts";

export function parseJsonlRecords(
  file: string,
  content: string,
): readonly Record<string, unknown>[] {
  return content.split(/\r?\n/u).flatMap((line, index) => {
    const text = line.trim();
    if (!text) return [];
    const record = tryParseJson(text);
    if (record.ok && isPlainObject(record.value)) return [record.value];
    const problem = record.ok ? "has no JSON object" : "is not valid JSON";
    throw new Error(
      `${file} ${problem} at line ${index + 1}. Fix: write one complete JSON record on that line, or delete the line if it was cut off while it was written. Not a fix: deleting the file`,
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

export async function readJsonlRecords(
  filePath: string,
): Promise<readonly Record<string, unknown>[]> {
  return parseJsonlRecords(`telemetry file ${filePath}`, await readTelemetryFile(filePath));
}
