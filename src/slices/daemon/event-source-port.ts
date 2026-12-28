import { isPlainObject, tryParseJson } from "../../shared/guards.ts";

/** Normalized push event received from an external stream or loopback trigger. */
export interface IncomingDaemonEvent {
  readonly type: string;
  readonly repository?: string | undefined;
  readonly entityUrl?: string | undefined;
  readonly observedAt?: string | undefined;
  readonly source?: string | undefined;
}

/** Callback surface provided by the daemon to an EventSourcePort implementation. */
export interface EventSourceHandlers {
  readonly onEvent: (event: IncomingDaemonEvent) => void;
  readonly onActiveChange?: ((active: boolean) => void) | undefined;
  readonly onError?: ((error: unknown, retrying?: boolean) => void) | undefined;
}

/**
 * Inverted capability seam (Hollywood Principle) for push-based event ingestion.
 * Implementations push incoming events to the daemon instead of relying on fixed polling.
 */
export interface EventSourcePort {
  readonly name: string;
  readonly start: (handlers: EventSourceHandlers) => Promise<void> | void;
  readonly stop: () => Promise<void> | void;
  readonly isActive: () => boolean;
}

const SAFE_REPO_SLUG_RE = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/u;
const SAFE_EVENT_TYPE_RE = /^[A-Za-z0-9._:-]{1,128}$/u;
const DEFAULT_DEBOUNCE_MS = 500;
const MAX_COALESCED_REPOS = 16;

function normalizeRepoSlug(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().replace(/^\/+|\/+$/gu, "");
  if (!SAFE_REPO_SLUG_RE.test(trimmed)) return undefined;
  const [owner, repo] = trimmed.split("/");
  if (!owner || !repo || owner === "." || owner === ".." || repo === "." || repo === "..") {
    return undefined;
  }
  return `${owner}/${repo}`;
}

function extractRepoFromUrl(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== "string" || rawUrl.trim() === "") return undefined;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts[0] === "api") {
    if (parts[1] === "v3" && parts[2] === "repos" && parts.length >= 5) {
      return normalizeRepoSlug(`${parts[3]}/${parts[4]}`);
    }
    return undefined;
  }
  if (parts[0] === "repos" && parts.length >= 3) {
    return normalizeRepoSlug(`${parts[1]}/${parts[2]}`);
  }
  if (parts.length >= 2) {
    return normalizeRepoSlug(`${parts[0]}/${parts[1]}`);
  }
  return undefined;
}

function extractSafeUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
    if (parsed.username !== "" || parsed.password !== "") return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function resolveEventType(raw: Record<string, unknown>): string {
  const candidate =
    typeof raw.type === "string"
      ? raw.type.trim()
      : typeof raw.event === "string"
        ? raw.event.trim()
        : "";
  return candidate !== "" && SAFE_EVENT_TYPE_RE.test(candidate) ? candidate : "external.event";
}

function resolveEventRepository(
  raw: Record<string, unknown>,
  data: Record<string, unknown> | null,
): string | undefined {
  return (
    normalizeRepoSlug(raw.repository) ??
    normalizeRepoSlug(raw.repo) ??
    normalizeRepoSlug(data?.repository) ??
    normalizeRepoSlug(data?.repo) ??
    extractRepoFromUrl(data?.api_url) ??
    extractRepoFromUrl(data?.html_url) ??
    extractRepoFromUrl(raw.subject) ??
    extractRepoFromUrl(raw.resource) ??
    extractRepoFromUrl(raw.entityUrl)
  );
}

function resolveEventObservedAt(parsed: Record<string, unknown>): string | undefined {
  for (const key of ["observedAt", "time", "timestamp"] as const) {
    const raw = parsed[key];
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.length > 64) continue;
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return undefined;
}

function resolveEventSource(
  parsed: Record<string, unknown>,
  defaultSource: string | undefined,
): string | undefined {
  if (typeof parsed.source === "string" && parsed.source.trim() !== "") {
    return parsed.source.trim().slice(0, 120);
  }
  return defaultSource;
}

/**
 * Parse a single NDJSON line (such as a `gh event listen` CloudEvent or custom push JSON)
 * into a sanitized `IncomingDaemonEvent`, returning `null` for blank or malformed lines.
 */
export function parseIncomingEventLine(
  rawLine: string,
  defaultSource?: string,
): IncomingDaemonEvent | null {
  const result = tryParseJson(rawLine);
  if (!result.ok || !isPlainObject(result.value)) return null;
  return normalizeIncomingEvent(result.value, defaultSource);
}

/**
 * Contract for an event producer (`--event-cmd`). It writes one JSON object per stdout line, at
 * most `MAX_EVENT_BYTES` each, such as `{"type":"refresh","repository":"owner/name"}` or a
 * CloudEvent.
 * - Ready: `{"type":"event-source:ready"}`. A plain CloudEvent producer that never sends it becomes
 *   ready on its first valid event.
 * - Lost: `{"type":"event-source:disconnected"}` or process exit restores normal polling at once,
 *   and the daemon restarts the producer with capped exponential backoff. With
 *   `"reconnecting": true` the producer retries itself and the daemon restarts it only if it does
 *   not become ready in time. Events sent while disconnected are ignored until it is ready again.
 * - WebSocket feeds: use the `event-bridge` command, which retries its socket with jitter and
 *   requires `wss://` for an authenticated connection outside loopback. It forwards only events
 *   that name a repository, or whose type is `refresh`. Keep credentials out of the URL and
 *   command; pass the token in `AUTOMATION_CONSOLE_EVENT_TOKEN`.
 * - Health: `eventSource` in `/healthz`, and `collector.eventSource` in the snapshot, report
 *   `state`, `lastEventAt`, `reconnectCount` and `lastError`.
 */
export const STREAM_READY = "event-source:ready";
export const STREAM_DISCONNECTED = "event-source:disconnected";
export const MAX_EVENT_BYTES = 64 * 1024;
export const EVENT_TOKEN_ENV = "AUTOMATION_CONSOLE_EVENT_TOKEN";

export function parseStreamFrame(line: string, source?: string) {
  const result = tryParseJson(line);
  if (!result.ok || !isPlainObject(result.value)) return null;
  const raw = result.value;
  if (raw.type === STREAM_READY) return { kind: "ready" } as const;
  if (raw.type === STREAM_DISCONNECTED) {
    const reconnecting = typeof raw.reconnecting === "boolean" && raw.reconnecting;
    return { kind: "disconnected", reconnecting } as const;
  }
  const type = raw.type ?? raw.event;
  if (
    typeof type !== "string" ||
    !SAFE_EVENT_TYPE_RE.test(type) ||
    type.startsWith("event-source:")
  ) {
    return null;
  }
  const event = normalizeIncomingEvent(raw, source);
  const data = isPlainObject(raw.data) ? raw.data : {};
  if (!event.repository && [raw, data].some((obj) => "repo" in obj || "repository" in obj))
    return null;
  return { kind: "event", event } as const;
}

function normalizeIncomingEvent(
  parsed: Record<string, unknown>,
  defaultSource?: string,
): IncomingDaemonEvent {
  const data = isPlainObject(parsed.data) ? parsed.data : null;
  const repository = resolveEventRepository(parsed, data);
  const entityUrl =
    extractSafeUrl(parsed.entityUrl) ??
    extractSafeUrl(data?.html_url) ??
    extractSafeUrl(data?.api_url) ??
    extractSafeUrl(parsed.subject);
  const rawTime = resolveEventObservedAt(parsed);
  const rawSource = resolveEventSource(parsed, defaultSource);
  return Object.freeze({
    type: resolveEventType(parsed),
    ...(repository ? { repository } : {}),
    ...(entityUrl ? { entityUrl } : {}),
    ...(rawTime ? { observedAt: rawTime } : {}),
    ...(rawSource ? { source: rawSource } : {}),
  });
}

/** Options for the debounced event-to-refresh coordinator. */
export interface EventRefreshCoordinatorOptions {
  readonly debounceMs?: number | undefined;
  readonly maxWaitMs?: number | undefined;
  readonly shouldIncludeRepo?: ((repository: string) => boolean) | undefined;
  readonly onTargetedRefresh: (repositories: readonly string[], reason: string) => void;
  readonly onFullRefresh: (reason: string) => void;
  readonly onEventAccepted?: ((event: IncomingDaemonEvent) => void) | undefined;
}

/** Handle returned by `createEventRefreshCoordinator`. */
export interface EventRefreshCoordinator {
  readonly push: (event: IncomingDaemonEvent) => void;
  readonly flush: () => void;
  readonly stop: () => void;
}

/**
 * Debounce burst incoming events with a bounded maximum wait and trigger either
 * a single batched targeted-repo refresh or a full cycle refresh, cleanly releasing timers on stop.
 */
export function createEventRefreshCoordinator(
  options: EventRefreshCoordinatorOptions,
): EventRefreshCoordinator {
  const debounceMs = Math.max(0, Math.trunc(options.debounceMs ?? DEFAULT_DEBOUNCE_MS));
  const maxWaitMs = Math.max(debounceMs, Math.trunc(options.maxWaitMs ?? debounceMs * 5));
  const pendingRepos = new Set<string>();
  let fullRefreshPending = false;
  let lastReason = "event-source";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const clearTimers = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (maxTimer !== null) {
      clearTimeout(maxTimer);
      maxTimer = null;
    }
  };

  const flush = (): void => {
    clearTimers();
    if (stopped) return;
    const doFull = fullRefreshPending || pendingRepos.size > MAX_COALESCED_REPOS;
    const repos = [...pendingRepos];
    pendingRepos.clear();
    fullRefreshPending = false;
    const reason = lastReason;
    if (doFull) {
      options.onFullRefresh(reason);
      return;
    }
    if (repos.length > 0) {
      options.onTargetedRefresh(Object.freeze(repos), reason);
    }
  };

  const push = (event: IncomingDaemonEvent): void => {
    if (stopped) return;
    if (
      event.repository &&
      options.shouldIncludeRepo &&
      !options.shouldIncludeRepo(event.repository)
    ) {
      return;
    }
    options.onEventAccepted?.(event);
    lastReason = `event:${event.type}`;
    if (event.repository) pendingRepos.add(event.repository);
    else fullRefreshPending = true;
    if (debounceMs === 0) {
      flush();
      return;
    }
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
    timer.unref();
    if (maxTimer === null) {
      maxTimer = setTimeout(flush, maxWaitMs);
      maxTimer.unref();
    }
  };

  const stop = (): void => {
    stopped = true;
    clearTimers();
    pendingRepos.clear();
    fullRefreshPending = false;
  };

  return Object.freeze({ push, flush, stop });
}
