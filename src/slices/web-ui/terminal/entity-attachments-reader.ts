import type { HilExecFileImpl } from "../hil-validators.ts";
import { isPlainObject } from "../terminal-shared.ts";
import {
  ENTITY_PAGE_SIZE,
  type EntityTarget,
  isValidEntityTarget,
  readEntityJson,
} from "./entity-read.ts";
import { isTrustedAttachmentActor, type PreviewSource } from "./preview-provenance.ts";

function attachmentPath({ kind, repository, number }: EntityTarget): string {
  const collection = kind === "pull_request" ? "pulls" : "issues";
  const commits = kind === "pull_request" ? "commit_oid=all&" : "";
  return `/repos/${repository}/${collection}/${number}/artifacts?${commits}per_page=${ENTITY_PAGE_SIZE}`;
}

function hasTrustedProvenance(record: Record<string, unknown>): boolean {
  const editors = [record.updated_by_actor, record.updatedByActor].filter(
    (actor) => actor !== undefined,
  );
  return (
    isTrustedAttachmentActor(record.creator) &&
    editors.length > 0 &&
    editors.every((actor) => actor === null || isTrustedAttachmentActor(actor))
  );
}

function normalizeAttachment(record: unknown) {
  if (!isPlainObject(record) || typeof record.body !== "string" || !record.body) return null;
  const creator = isPlainObject(record.creator) ? record.creator : null;
  const createdAt = typeof record.created_at === "string" ? record.created_at : undefined;
  const updatedAt = typeof record.updated_at === "string" ? record.updated_at : createdAt;
  return {
    body: record.body,
    author: typeof creator?.login === "string" ? creator.login : undefined,
    createdAt,
    trusted: hasTrustedProvenance(record),
    updatedAt: updatedAt ?? "",
  };
}

export async function readEntityAttachments(
  target: EntityTarget,
  execImpl: HilExecFileImpl,
): Promise<readonly PreviewSource[]> {
  if (!isValidEntityTarget(target)) return [];
  try {
    const raw = await readEntityJson(execImpl, ["api", attachmentPath(target)]);
    if (!Array.isArray(raw)) return [];
    return raw
      .map(normalizeAttachment)
      .filter((item) => item !== null)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  } catch {
    return [];
  }
}
