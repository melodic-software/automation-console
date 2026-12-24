import { existsSync, readFileSync } from "node:fs";

import { parseGitHubPrSnapshot } from "./shared/contracts/index.ts";
import {
  describeUnreadableFile,
  errorMessage,
  isPlainObject,
  parseJsonFileText,
} from "./shared/guards.ts";
import type { RepoSnapshotInput } from "./shared/types.ts";
import { normalizePrSnapshots } from "./slices/watch-pr/index.ts";

export function readFileOption(option: string, label: string, filePath: string): string {
  if (!existsSync(filePath)) {
    throw new Error(
      `${label} not found: ${filePath}. Fix: pass ${option} the path of an existing file; a relative path starts at the current folder. Not a fix: an empty file at that path`,
    );
  }
  try {
    return readFileSync(filePath, "utf8");
  } catch (error) {
    throw new Error(describeUnreadableFile(`${label} ${filePath}`, option, error));
  }
}

function isRepoSnapshot(entry: unknown): entry is RepoSnapshotInput {
  return (
    isPlainObject(entry) &&
    typeof entry.owner === "string" &&
    typeof entry.repo === "string" &&
    Array.isArray(entry.prs)
  );
}

function normalizeSnapshotPrs(
  file: string,
  snapshot: RepoSnapshotInput,
  index: number,
): RepoSnapshotInput {
  const prs = snapshot.prs.flatMap((pr, prIndex) => {
    try {
      return normalizePrSnapshots([pr]).map(parseGitHubPrSnapshot);
    } catch (error) {
      throw new Error(
        `${file} has an unusable pull request at [${index}].prs[${prIndex}]: ${errorMessage(error)}. Fix: correct that entry; fixtures/demo-snapshot.json shows complete ones. Not a fix: placeholder values, or leaving the pull request out`,
      );
    }
  });
  return { ...snapshot, prs };
}

export function requireRepoSnapshots(
  file: string,
  entries: readonly unknown[],
): RepoSnapshotInput[] {
  const broken = entries.findIndex((entry) => !isRepoSnapshot(entry));
  if (broken !== -1) {
    throw new Error(
      `${file} has no repository snapshot at [${broken}]. Fix: write that entry as an object with the texts "owner" and "repo" and the list "prs", as fixtures/demo-snapshot.json does. Not a fix: placeholder values`,
    );
  }
  return entries
    .filter(isRepoSnapshot)
    .map((snapshot, index) => normalizeSnapshotPrs(file, snapshot, index));
}

export function loadSnapshotFile(snapshotPath: string | undefined): RepoSnapshotInput[] {
  if (!snapshotPath) return [];
  const file = `snapshot file ${snapshotPath}`;
  const parsed = parseJsonFileText(
    file,
    readFileOption("--snapshot", "snapshot file", snapshotPath),
  );
  const entries = isPlainObject(parsed) ? parsed.repositories : parsed;
  if (Array.isArray(entries)) return requireRepoSnapshots(file, entries);
  throw new Error(
    `${file} has no list of repository snapshots. Fix: write the list as the whole file or under "repositories", as fixtures/demo-snapshot.json does. Not a fix: an empty list`,
  );
}
