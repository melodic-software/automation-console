import { compactObject } from "../../shared/guards.ts";
import type { RateLimitBudgetState } from "../../shared/types.ts";
import { createEtagDiskStore, type EtagCacheEntry, etagEntryBytes } from "./etag-disk-cache.ts";
import {
  downloadGitHubBinary,
  isRetryableGitHubResponse,
  resolveGitHubRetryPlan,
  resolveTrustedApiUrl,
} from "./github-binary-download.ts";
import {
  type FetchAttemptOutcome,
  normalizeEtagClientConfig,
  recordNegative404,
  runTimedFetchAttempt,
} from "./github-etag-helpers.ts";
import {
  buildTransportHeaders,
  type CredentialRouter,
  DEFAULT_GITHUB_API_VERSION,
  resolveGraphqlUrl,
} from "./github-transport.ts";
import { createLruCache } from "./lru-cache.ts";
import {
  type BudgetReserveBreach,
  createRateLimitTracker,
  describeReserveBreach,
  type PoolBudget,
  type QuotaPoolName,
  resolveQuotaPool,
} from "./rate-limit-tracker.ts";
import { scrubToken } from "./token-provider.ts";

const WORKFLOW_404_ROUTE_RE = /\/actions\/workflows\//u;

export interface GitHubEtagClientOptions {
  readonly host?: string;
  readonly apiBaseUrl?: string;
  readonly apiVersion?: string;
  readonly token?: string | null;
  readonly credentialRouter?: CredentialRouter;
  readonly fetchImpl?: typeof fetch;
  readonly nowMs?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly maxRetries?: number;
  readonly maxRetryDelayMs?: number;
  readonly maxEtagCacheEntries?: number;
  readonly maxEtagCacheBytes?: number;
  readonly negative404TtlMs?: number;
  readonly requestTimeoutMs?: number;
  readonly binaryTimeoutMs?: number;
  readonly budgetReserve?: number;
  readonly etagCacheFilePath?: string | null;
  readonly etagPersistIntervalMs?: number;
  readonly etagEntryTtlMs?: number;
  readonly onWarning?: (repository: string, message: string) => void;
}

interface GetJsonOptions<T> {
  readonly project?: (raw: unknown) => T;
  readonly apiVersion?: string;
}

interface PostGraphqlOptions {
  readonly apiVersion?: string;
}

export interface GitHubEtagClient {
  readonly hasToken: boolean;
  readonly getJson: <T = unknown>(
    routePath: string,
    options?: GetJsonOptions<T>,
  ) => Promise<{
    readonly data: T;
    readonly hasNextPage?: boolean;
    readonly fromCache: boolean;
    readonly status: number;
  }>;
  readonly postGraphql: <T = unknown>(
    query: string,
    variables: Record<string, unknown>,
    options?: PostGraphqlOptions,
  ) => Promise<T>;
  readonly downloadBinary?: (
    routePath: string,
    options?: { readonly maxBytes?: number },
  ) => Promise<Uint8Array>;
  readonly getBudgetState: () => RateLimitBudgetState;
  readonly getPoolBudgets?: () => readonly PoolBudget[];
  readonly getReserveBreach?: () => BudgetReserveBreach | null;
  readonly persistEtagCache?: (options?: { readonly force?: boolean }) => boolean;
  readonly getEtagCacheSize?: () => number;
  readonly getEtagCacheBytes?: () => number;
}

interface SendRequestInput<T> {
  readonly url: string;
  readonly routeLabel: string;
  readonly method: "GET" | "POST";
  readonly body?: string;
  readonly apiVersion?: string;
  readonly owner?: string;
  readonly useEtagCache: boolean;
  readonly project?: (raw: unknown) => T;
}

function inferOwnerFromRoute(routePath: string): string | undefined {
  const match = /^\/(?:repos|orgs|users)\/([^/?#]+)/u.exec(routePath);
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

interface SendRequestResult<T> {
  readonly data: T;
  readonly hasNextPage?: boolean;
  readonly fromCache: boolean;
  readonly status: number;
}

export function createGitHubEtagClient(options: GitHubEtagClientOptions = {}): GitHubEtagClient {
  const cfg = normalizeEtagClientConfig(options);
  const etagCache = createLruCache<string, EtagCacheEntry>(
    cfg.maxEtagCacheEntries,
    cfg.maxEtagCacheBytes,
  );
  const negative404Cache = new Map<string, number>();
  const etagStore = createEtagDiskStore(options.etagCacheFilePath?.trim() || null, {
    onWarning: options.onWarning,
    nowMs: cfg.nowMs,
    persistIntervalMs: options.etagPersistIntervalMs,
    entryTtlMs: options.etagEntryTtlMs,
  });
  etagStore.hydrate(etagCache);
  const quotaTracker = createRateLimitTracker();
  const findBreach = (pool: QuotaPoolName) =>
    quotaTracker.findReserveBreach(pool, cfg.nowMs(), cfg.budgetReserve);
  let requestsSent = 0;
  let notModifiedHits = 0;
  let blockedUntilMs = 0;
  const hostName = options.host?.trim() || "github.com";

  async function resolveTokenForOwner(owner: string | undefined): Promise<string | null> {
    if (!options.credentialRouter) return cfg.token;
    const resolved = await options.credentialRouter.resolveFor({ host: hostName, owner });
    return resolved.token;
  }

  function checkNegative404Cache(url: string, routeLabel: string): void {
    const expiresAt = negative404Cache.get(url);
    if (expiresAt === undefined) return;
    if (expiresAt > cfg.nowMs()) {
      throw new Error(scrubToken(`GitHub API HTTP 404 on ${routeLabel}`, cfg.token));
    }
    negative404Cache.delete(url);
  }

  async function waitForBackoffIfBlocked(): Promise<void> {
    const now = cfg.nowMs();
    if (blockedUntilMs <= now) return;
    const waitMs = blockedUntilMs - now;
    if (waitMs > cfg.maxRetryDelayMs) {
      throw new Error(
        `GitHub rate-limit backoff (${waitMs}ms) exceeds maxRetryDelayMs (${cfg.maxRetryDelayMs}ms)`,
      );
    }
    await cfg.sleep(waitMs);
  }

  function finalizeSuccessOutcome<T>(
    req: SendRequestInput<T>,
    outcome: Exclude<FetchAttemptOutcome<T>, { readonly kind: "err" }>,
  ): SendRequestResult<T> {
    if (outcome.kind === "304") {
      notModifiedHits += 1;
      const refreshed: EtagCacheEntry = { ...outcome.cached, savedAtMs: cfg.nowMs() };
      etagCache.set(req.url, refreshed, refreshed.bytes);
      etagStore.markDirty();
      return {
        data: outcome.cached.body as T,
        hasNextPage: outcome.cached.hasNextPage,
        fromCache: true,
        status: 304,
      };
    }
    const hasNextPage = /\brel="next"/iu.test(outcome.hdrs.link ?? "");
    if (req.useEtagCache && outcome.hdrs.etag) {
      const bytes = etagEntryBytes(req.url, outcome.hdrs.etag, outcome.body);
      etagCache.set(
        req.url,
        {
          etag: outcome.hdrs.etag,
          body: outcome.body,
          bytes,
          hasNextPage,
          savedAtMs: cfg.nowMs(),
        },
        bytes,
      );
      etagStore.markDirty();
    }
    return { data: outcome.body, hasNextPage, fromCache: false, status: outcome.status };
  }

  async function handleErrorOutcome<T>(
    req: SendRequestInput<T>,
    outcome: Extract<FetchAttemptOutcome<T>, { readonly kind: "err" }>,
    attempt: number,
    isNegativeCacheable: boolean,
  ): Promise<void> {
    if (isRetryableGitHubResponse(outcome.status, outcome.hdrs) && attempt <= cfg.maxRetries) {
      const plan = resolveGitHubRetryPlan(outcome.hdrs, attempt, cfg.nowMs(), cfg.maxRetryDelayMs);
      blockedUntilMs = cfg.nowMs() + plan.delayMs;
      if (plan.exceedsBudget) {
        throw new Error(
          `GitHub API throttled (${outcome.status}, ${plan.source}); wait ${plan.delayMs}ms exceeds budget`,
        );
      }
      await cfg.sleep(plan.delayMs);
      return;
    }
    if (outcome.status === 404 && isNegativeCacheable) {
      recordNegative404(negative404Cache, req.url, cfg.nowMs() + cfg.negative404TtlMs);
    }
    const failure = outcome.rateLimited ? "throttled" : "HTTP";
    throw new Error(
      scrubToken(`GitHub API ${failure} ${outcome.status} on ${req.routeLabel}`, cfg.token),
    );
  }

  async function executeAttemptWithRetry<T>(
    req: SendRequestInput<T>,
    cached: EtagCacheEntry | undefined,
    attempt: number,
  ): Promise<FetchAttemptOutcome<T> | null> {
    const reqToken = await resolveTokenForOwner(req.owner);
    const headers = buildTransportHeaders(DEFAULT_GITHUB_API_VERSION, {
      token: reqToken,
      body: req.body,
      etag: cached?.etag,
      apiVersion: req.apiVersion ?? cfg.apiVersion,
    });
    try {
      return await runTimedFetchAttempt<T>({
        url: req.url,
        routeLabel: req.routeLabel,
        method: req.method,
        headers,
        ...compactObject({ body: req.body, cached, project: req.project }),
        timeoutMs: cfg.requestTimeoutMs,
        fetchImpl: cfg.fetchImpl,
        quotaTracker,
        nowMs: cfg.nowMs,
        onRequestSent: () => {
          requestsSent += 1;
        },
      });
    } catch (error) {
      if (attempt > cfg.maxRetries) {
        throw new Error(
          scrubToken(error instanceof Error ? error.message : String(error), reqToken),
        );
      }
      await cfg.sleep(Math.min(cfg.maxRetryDelayMs, 1000 * 2 ** (attempt - 1)));
      return null;
    }
  }

  async function trySendAttempt<T>(
    req: SendRequestInput<T>,
    cached: EtagCacheEntry | undefined,
    attempt: number,
    isNegativeCacheable: boolean,
  ): Promise<SendRequestResult<T> | null> {
    await waitForBackoffIfBlocked();
    const breach = findBreach(resolveQuotaPool(req.routeLabel, req.url, {}));
    if (breach) throw new Error(describeReserveBreach(breach));
    const outcome = await executeAttemptWithRetry(req, cached, attempt);
    if (outcome === null) return null;
    if (outcome.kind !== "err") return finalizeSuccessOutcome(req, outcome);
    await handleErrorOutcome(req, outcome, attempt, isNegativeCacheable);
    return null;
  }

  async function sendRequest<T>(req: SendRequestInput<T>): Promise<SendRequestResult<T>> {
    const cached = req.useEtagCache ? etagCache.get(req.url) : undefined;
    const isNegativeCacheable =
      req.method === "GET" &&
      cfg.negative404TtlMs > 0 &&
      WORKFLOW_404_ROUTE_RE.test(req.routeLabel);
    if (isNegativeCacheable) checkNegative404Cache(req.url, req.routeLabel);

    for (let attempt = 1; attempt <= cfg.maxRetries + 1; attempt += 1) {
      const result = await trySendAttempt(req, cached, attempt, isNegativeCacheable);
      if (result !== null) return result;
    }

    throw new Error(`GitHub API request exhausted retries on ${req.routeLabel}`);
  }

  async function getJson<T = unknown>(routePath: string, getOpts?: GetJsonOptions<T>) {
    const url = resolveTrustedApiUrl(cfg.apiBaseUrl, routePath, "API request");
    const owner = inferOwnerFromRoute(routePath);
    return sendRequest<T>({
      url,
      routeLabel: routePath,
      method: "GET",
      useEtagCache: true,
      ...(owner ? { owner } : {}),
      ...(getOpts?.apiVersion ? { apiVersion: getOpts.apiVersion } : {}),
      ...(getOpts?.project ? { project: getOpts.project } : {}),
    });
  }

  async function postGraphql<T = unknown>(
    query: string,
    variables: Record<string, unknown>,
    gqlOpts?: PostGraphqlOptions,
  ): Promise<T> {
    const owner = typeof variables.owner === "string" ? variables.owner : undefined;
    const graphqlUrl = resolveGraphqlUrl(cfg.apiBaseUrl);
    const res = await sendRequest<{ data?: T; errors?: { message?: string }[] }>({
      url: graphqlUrl,
      routeLabel: "/graphql",
      method: "POST",
      body: JSON.stringify({ query, variables }),
      useEtagCache: false,
      ...(owner ? { owner } : {}),
      ...(gqlOpts?.apiVersion ? { apiVersion: gqlOpts.apiVersion } : {}),
    });
    const payload = res.data;
    if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
      const errToken = await resolveTokenForOwner(owner);
      throw new Error(
        scrubToken(
          `GitHub GraphQL error: ${payload.errors.map((e) => e.message ?? "unknown").join("; ")}`,
          errToken,
        ),
      );
    }
    return (payload?.data ?? (res.data as unknown)) as T;
  }

  async function downloadBinary(
    routePath: string,
    binaryOpts?: { readonly maxBytes?: number },
  ): Promise<Uint8Array> {
    const breach = findBreach("rest");
    if (breach) throw new Error(describeReserveBreach(breach));
    const reqToken = await resolveTokenForOwner(inferOwnerFromRoute(routePath));
    return downloadGitHubBinary({
      apiBaseUrl: cfg.apiBaseUrl,
      apiVersion: cfg.apiVersion,
      routePath,
      token: reqToken,
      fetchImpl: cfg.fetchImpl,
      quotaTracker,
      nowMs: cfg.nowMs,
      timeoutMs: cfg.binaryTimeoutMs,
      ...(binaryOpts?.maxBytes === undefined ? {} : { maxBytes: binaryOpts.maxBytes }),
      onRequestSent: () => {
        requestsSent += 1;
      },
    });
  }

  return Object.freeze({
    hasToken: Boolean(cfg.token || options.credentialRouter),
    getJson,
    postGraphql,
    downloadBinary,
    getBudgetState: () => quotaTracker.getBudgetState(cfg.nowMs(), requestsSent, notModifiedHits),
    getPoolBudgets: () =>
      Object.freeze([
        quotaTracker.getPoolBudget("rest", cfg.nowMs()),
        quotaTracker.getPoolBudget("graphql", cfg.nowMs()),
      ]),
    getReserveBreach: () => findBreach("rest") ?? findBreach("graphql"),
    persistEtagCache: (persistOpts?: { readonly force?: boolean }) =>
      etagStore.persist(etagCache, persistOpts),
    getEtagCacheSize: () => etagCache.size(),
    getEtagCacheBytes: () => etagCache.bytes(),
  });
}
