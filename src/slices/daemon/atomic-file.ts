/**
 * Atomic owner-only file writes shared by the daemon disk caches.
 */

import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Write `body` through `tmpPath`, removing the temp file and rethrowing when any step fails. */
export function writeFileAtomically(filePath: string, tmpPath: string, body: string): void {
  try {
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(tmpPath, body, { encoding: "utf8", mode: 0o600 });
    renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {}
    throw error;
  }
}
