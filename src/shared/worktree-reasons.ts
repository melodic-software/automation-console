import type { WorktreeAuditEntry } from "./types.ts";

export const WORKTREES_NOT_READ = "worktrees not read";

export function isUnreadRepo({ reasons }: WorktreeAuditEntry): boolean {
  return reasons.some((reason) => reason.startsWith(WORKTREES_NOT_READ));
}
