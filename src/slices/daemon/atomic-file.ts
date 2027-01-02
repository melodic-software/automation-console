import { mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { errorMessage } from "../../shared/guards.ts";

function removeIfPresent(filePath: string): void {
  if (statSync(filePath, { throwIfNoEntry: false })) rmSync(filePath, { force: true });
}

export function writeFileAtomically(filePath: string, tmpPath: string, body: string): void {
  try {
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(tmpPath, body, { encoding: "utf8", mode: 0o600 });
    renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      removeIfPresent(tmpPath);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `${errorMessage(error)}; its temporary file was not removed: ${errorMessage(cleanupError)}`,
        { cause: error },
      );
    }
    throw error;
  }
}
