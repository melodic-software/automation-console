/**
 * Reads one repository file through the ETag-cached GitHub Contents API.
 */

import { asObj } from "../../shared/telemetry-usage.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimRepoContents } from "./github-payload-slim.ts";

function decodeRepoContents(data: unknown): string | null {
  const rec = asObj(data);
  if (!rec || typeof rec.content !== "string") return null;
  const encoding = typeof rec.encoding === "string" ? rec.encoding.toLowerCase() : "base64";
  return encoding === "base64"
    ? Buffer.from(rec.content.replace(/\s+/gu, ""), "base64").toString("utf8")
    : rec.content;
}

/** Return the file's text, or `null` when the payload has no content. Request errors propagate. */
export async function fetchRepoFileText(
  client: GitHubEtagClient,
  owner: string,
  repo: string,
  filePath: string,
): Promise<string | null> {
  const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
  const route = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`;
  const res = await client.getJson<Record<string, unknown>>(route, { project: slimRepoContents });
  return decodeRepoContents(res.data);
}
