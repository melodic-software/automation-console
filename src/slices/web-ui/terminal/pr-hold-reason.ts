import { isPlainObject } from "../terminal-shared.ts";
import { isTrustedPreviewAuthor } from "./preview-provenance.ts";

const REVIEW_MARKER = "<!-- automation-review-pull-request -->";
const REVIEW_META = /^<!-- automation-review-pull-request:v1 [^\n]*?\bsha=(\S+)/mu;
const HOLD_REASON = /^- Hold: (.+)$/mu;
const MAX_REASON_CHARS = 240;

function isReviewComment(comment: Record<string, unknown>): boolean {
  if (typeof comment.body !== "string" || !comment.body.startsWith(REVIEW_MARKER)) return false;
  const login = isPlainObject(comment.author) ? comment.author.login : undefined;
  return typeof login === "string" && isTrustedPreviewAuthor({ author: login, authorIsBot: true });
}

/** Display context only. A comment never authorizes a release. */
export function latestHoldReason(comments: unknown, head: unknown): string | undefined {
  if (!Array.isArray(comments) || typeof head !== "string") return undefined;
  let latest = "";
  let body = "";
  for (const comment of comments) {
    if (!isPlainObject(comment) || !isReviewComment(comment)) continue;
    const timestamp = String(comment.updatedAt ?? comment.createdAt ?? "");
    if (timestamp < latest) continue;
    latest = timestamp;
    body = String(comment.body);
  }
  const sha = REVIEW_META.exec(body)?.[1];
  if (sha?.toLowerCase() !== head.toLowerCase()) return undefined;
  return HOLD_REASON.exec(body)?.[1]?.trim().slice(0, MAX_REASON_CHARS);
}
