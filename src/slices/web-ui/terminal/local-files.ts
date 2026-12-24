import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { isPlainObject } from "../terminal-shared.ts";

const IGNORED_WIN_USERS = new Set([
  "public",
  "default",
  "default user",
  "all users",
  "desktop.ini",
]);

/** List real user profile directories under a mounted Windows `Users` folder. */
export function listWindowsUserDirs(usersRoot: string): readonly string[] {
  if (!existsSync(usersRoot)) return [];
  try {
    return readdirSync(usersRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !IGNORED_WIN_USERS.has(d.name.toLowerCase()))
      .map((d) => path.join(usersRoot, d.name));
  } catch {
    return [];
  }
}

/** Read a JSON object file, returning an empty record when it is missing, corrupt, or not an object. */
export function readJsonRecord(
  filePath: string | null,
  preprocess: (text: string) => string = (text) => text,
): Record<string, unknown> {
  if (!filePath || !existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(preprocess(readFileSync(filePath, "utf8"))) as unknown;
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Expand a leading `~` or `~/` against a home directory, leaving other paths unchanged. */
export function expandHomePath(rawPath: string, homeDir: string): string {
  if (rawPath === "~") return homeDir;
  return rawPath.startsWith("~/") ? path.join(homeDir, rawPath.slice(2)) : rawPath;
}
