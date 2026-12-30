import type { HilExecFileImpl } from "../hil-validators.ts";
import { isPlainObject } from "../terminal-shared.ts";
import { ENTITY_PAGE_SIZE, type EntityTarget, readEntityNode } from "./entity-read.ts";
import { extractFallbackPreviewUrls, type PreviewUrls } from "./github-preview-fallback.ts";
import {
  type PreviewDeployment,
  parsePreviewMarkersFromRawEntity,
  parsePreviewSource,
} from "./github-preview-markers.ts";
import type { EntityActivityItem } from "./hil-issue-actions.ts";
import type { PreviewSource } from "./preview-provenance.ts";

const PREVIEW_FIELDS = `
  body
  author { __typename login }
  authorAssociation
  comments(last: ${ENTITY_PAGE_SIZE}) {
    nodes { body createdAt authorAssociation author { __typename login } }
  }
`;
const PR_PREVIEW_QUERY = `
query FetchPrPreviewMarkers($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      ${PREVIEW_FIELDS}
      reviews(last: ${ENTITY_PAGE_SIZE}) {
        nodes { body submittedAt authorAssociation author { __typename login } }
      }
    }
  }
}`;
const ISSUE_PREVIEW_QUERY = `
query FetchIssuePreviewMarkers($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) { ${PREVIEW_FIELDS} }
  }
}`;

function extractGraphqlNodes(container: unknown): readonly unknown[] {
  if (!isPlainObject(container) || !Array.isArray(container.nodes)) return [];
  return container.nodes;
}

async function readPreviewHistory(target: EntityTarget, execImpl: HilExecFileImpl) {
  const query = target.kind === "pull_request" ? PR_PREVIEW_QUERY : ISSUE_PREVIEW_QUERY;
  try {
    const node = await readEntityNode(target, query, execImpl);
    if (!node) return null;
    return {
      body: node.body,
      author: node.author,
      authorAssociation: node.authorAssociation,
      comments: extractGraphqlNodes(node.comments),
      reviews: extractGraphqlNodes(node.reviews),
    };
  } catch {
    return null;
  }
}

interface PreviewHistory {
  readonly markers: readonly PreviewDeployment[];
  readonly urls: PreviewUrls | undefined;
}

export async function readHistoricalPreviews(
  target: EntityTarget,
  raw: Record<string, unknown>,
  activity: readonly EntityActivityItem[],
  execImpl: HilExecFileImpl,
): Promise<PreviewHistory> {
  const markers = parsePreviewMarkersFromRawEntity(raw, activity);
  const urls = extractFallbackPreviewUrls(raw, activity);
  if (!markers.length && !urls) return { markers, urls };
  const history = await readPreviewHistory(target, execImpl);
  if (!history) return { markers, urls };
  const verifiedUrls = extractFallbackPreviewUrls(history, activity);
  return {
    markers: [...parsePreviewMarkersFromRawEntity(history, activity), ...markers],
    urls: verifiedUrls ? Object.freeze({ ...urls, ...verifiedUrls }) : urls,
  };
}

function trustedAttachmentPreviews(native: readonly PreviewDeployment[]): PreviewDeployment[] {
  const seenCommits = new Set<string>();
  return native.filter((item) => {
    if (!item.trusted) return false;
    const key = `${item.provider}:${item.url}:${item.sha}`;
    if (seenCommits.has(key)) return false;
    seenCommits.add(key);
    return true;
  });
}

export function discoverEntityPreviews(
  attachments: readonly PreviewSource[],
  { markers, urls }: PreviewHistory,
) {
  const native = attachments.flatMap((source) => parsePreviewSource(source).reverse());
  const previews = trustedAttachmentPreviews(native);
  const seen = new Set(previews.map((item) => item.url));
  for (const item of markers) {
    if (!item.trusted || seen.has(item.url)) continue;
    seen.add(item.url);
    previews.push(item);
  }
  if (urls?.hostedTrusted && urls.hosted) seen.add(urls.hosted);
  if (urls?.tunnelTrusted && urls.tunnel) seen.add(urls.tunnel);
  for (const item of [...native, ...markers]) {
    if (item.trusted || seen.has(item.url)) continue;
    seen.add(item.url);
    previews.push(item);
  }
  return {
    ...(previews.length > 0 ? { previews: Object.freeze(previews) } : {}),
    ...(urls ? { previewUrls: urls } : {}),
  };
}
