import {
  extractRawCommentEntries,
  toPreviewSource,
  validateAllowlistedPreviewUrl,
} from "./github-preview-markers.ts";
import type { EntityActivityItem } from "./hil-issue-actions.ts";
import { isTrustedPreviewAuthor, type PreviewSource } from "./preview-provenance.ts";

/** Server-normalized fallback preview URLs extracted from entity text (empty keys omitted). */
export interface PreviewUrls {
  readonly hosted?: string | undefined;
  readonly hostedTrusted?: boolean | undefined;
  readonly tunnel?: string | undefined;
  readonly tunnelTrusted?: boolean | undefined;
  readonly local?: string | undefined;
  readonly localTrusted?: boolean | undefined;
}

const MAX_ENTITY_SCAN_CHARS = 131_072;
const MAX_URL_TOKEN_LEN = 2048;
const URL_DELIMITERS = new Set([" ", "\t", "\n", "\r", ")", ">", "<", '"', "'", "`"]);

interface FallbackSlots {
  hosted: string;
  hostedTrusted: boolean;
  tunnel: string;
  tunnelTrusted: boolean;
  local: string;
  localTrusted: boolean;
}

function validateLocalPreviewUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || parsed.port === "") {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "") return null;
  return parsed.toString();
}

function resolveSchemeStart(text: string, sepIdx: number): number {
  if (sepIdx >= 5 && text.slice(sepIdx - 5, sepIdx).toLowerCase() === "https") return sepIdx - 5;
  if (sepIdx >= 4 && text.slice(sepIdx - 4, sepIdx).toLowerCase() === "http") return sepIdx - 4;
  return -1;
}

function readTokenEnd(text: string, start: number): number {
  const limit = Math.min(text.length, start + MAX_URL_TOKEN_LEN);
  let end = start;
  while (end < limit && !URL_DELIMITERS.has(text.charAt(end))) {
    end += 1;
  }
  return end;
}

function applyFallbackCandidate(candidate: string, trusted: boolean, slots: FallbackSlots): void {
  const remote = validateAllowlistedPreviewUrl(candidate, true);
  if (remote) {
    if (remote.mode === "tunnel" && !slots.tunnel) {
      slots.tunnel = remote.url;
      slots.tunnelTrusted = trusted;
    } else if (remote.mode === "hosted" && !slots.hosted) {
      slots.hosted = remote.url;
      slots.hostedTrusted = trusted;
    }
    return;
  }
  if (!slots.local) {
    const safeLocal = validateLocalPreviewUrl(candidate);
    if (safeLocal) {
      slots.local = safeLocal;
      slots.localTrusted = trusted;
    }
  }
}

function allSlotsFilled(slots: FallbackSlots): boolean {
  return slots.hosted !== "" && slots.tunnel !== "" && slots.local !== "";
}

function scanTextLinear(text: string, trusted: boolean, slots: FallbackSlots): void {
  let pos = 0;
  while (pos < text.length && !allSlotsFilled(slots)) {
    const sepIdx = text.indexOf("://", pos);
    if (sepIdx < 0) break;
    const start = resolveSchemeStart(text, sepIdx);
    if (start < pos) {
      pos = sepIdx + 3;
      continue;
    }
    const end = readTokenEnd(text, start);
    pos = Math.max(end, sepIdx + 3);
    if (end <= sepIdx + 3) continue;
    applyFallbackCandidate(text.slice(start, end), trusted, slots);
  }
}

function buildRankedFallbackTexts(
  raw: Record<string, unknown>,
  fallbackActivity: readonly EntityActivityItem[],
): PreviewSource[] {
  const entries = extractRawCommentEntries(raw);
  const comments =
    entries.length > 0
      ? entries.reverse()
      : fallbackActivity
          .map((item) => ({ ...item, trusted: isTrustedPreviewAuthor(item) }))
          .reverse();
  const trustedComments = comments.filter((c) => c.trusted);
  const untrustedComments = comments.filter((c) => !c.trusted);
  const body = toPreviewSource(raw);
  return body
    ? [...trustedComments, body, ...untrustedComments]
    : [...trustedComments, ...untrustedComments];
}

/** Extract allowlisted fallback preview URLs linearly with trust ranking and total entity scan cap. */
export function extractFallbackPreviewUrls(
  raw: Record<string, unknown>,
  fallbackActivity: readonly EntityActivityItem[],
): PreviewUrls | undefined {
  const slots: FallbackSlots = {
    hosted: "",
    hostedTrusted: false,
    tunnel: "",
    tunnelTrusted: false,
    local: "",
    localTrusted: false,
  };
  let remaining = MAX_ENTITY_SCAN_CHARS;
  for (const item of buildRankedFallbackTexts(raw, fallbackActivity)) {
    if (remaining <= 0 || allSlotsFilled(slots)) break;
    const slice = item.body.length > remaining ? item.body.slice(0, remaining) : item.body;
    remaining -= slice.length;
    scanTextLinear(slice, item.trusted, slots);
  }
  if (!slots.hosted && !slots.tunnel && !slots.local) return undefined;
  return Object.freeze({
    ...(slots.hosted ? { hosted: slots.hosted, hostedTrusted: slots.hostedTrusted } : {}),
    ...(slots.tunnel ? { tunnel: slots.tunnel, tunnelTrusted: slots.tunnelTrusted } : {}),
    ...(slots.local ? { local: slots.local, localTrusted: slots.localTrusted } : {}),
  });
}
