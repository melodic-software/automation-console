import { errorMessage } from "../../shared/guards.ts";
import { asObj } from "../../shared/telemetry-usage.ts";
import { PACKAGE_VERSION } from "../../shared/version.ts";
import { resolveTrustedApiUrl } from "./github-binary-download.ts";
import { cancelResponseBody, withManagedTimeout } from "./lru-cache.ts";
import { type ResolvedGitHubToken, resolveGitHubToken, scrubToken } from "./token-provider.ts";

export const DEFAULT_GITHUB_HOST = "github.com";
export const DEFAULT_GITHUB_API_VERSION = "2022-11-28";
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/u;

export interface GitHubHostConfig {
  readonly host: string;
  readonly apiBaseUrl: string;
  readonly graphqlUrl: string;
  readonly webBaseUrl: string;
  readonly apiVersion: string;
}

export interface GitHubHostConfigInput {
  readonly host?: string | undefined;
  readonly apiBaseUrl?: string | undefined;
  readonly webBaseUrl?: string | undefined;
  readonly apiVersion?: string | undefined;
}

export interface CredentialScope {
  readonly host: string;
  readonly owner?: string | undefined;
}

export interface CredentialRouter {
  readonly resolveFor: (scope: CredentialScope) => Promise<ResolvedGitHubToken>;
}

export interface CredentialRouterOptions {
  readonly defaultToken?: ResolvedGitHubToken | undefined;
  readonly tokensByOwner?: Readonly<Record<string, string>> | undefined;
  readonly tokensByHost?: Readonly<Record<string, string>> | undefined;
  readonly resolveFallback?:
    | ((scope: CredentialScope) => ResolvedGitHubToken | Promise<ResolvedGitHubToken>)
    | undefined;
}

export interface GitHubTransportRequestParams {
  readonly routePath: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly owner?: string | undefined;
  readonly body?: unknown;
  readonly apiVersion?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface GitHubInstanceTransport {
  readonly config: GitHubHostConfig;
  readonly credentials: CredentialRouter;
  readonly buildHeaders: (params?: {
    readonly token?: string | null | undefined;
    readonly body?: string | undefined;
    readonly etag?: string | undefined;
    readonly apiVersion?: string | undefined;
  }) => Record<string, string>;
  readonly resolveApiUrl: (routePath: string, label?: string) => string;
  readonly buildWebUrl: (repoPath: string) => string;
  readonly requestJson: (
    params: GitHubTransportRequestParams,
  ) => Promise<{ readonly status: number; readonly data: unknown }>;
  readonly postGraphql: (
    query: string,
    variables: Record<string, unknown>,
    options?: {
      readonly owner?: string | undefined;
      readonly apiVersion?: string | undefined;
      readonly timeoutMs?: number | undefined;
    },
  ) => Promise<Record<string, unknown>>;
}

export interface GitHubInstanceTransportOptions extends GitHubHostConfigInput {
  readonly credentials?: CredentialRouter | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly defaultTimeoutMs?: number | undefined;
}

function stripTrailingSlashes(raw: string): string {
  let out = raw.trim();
  while (out.endsWith("/")) out = out.slice(0, -1);
  return out;
}

function normalizeGitHubHost(rawHost: string | undefined): string {
  if (rawHost === undefined || rawHost.trim() === "") return DEFAULT_GITHUB_HOST;
  const trimmed = rawHost.trim().toLowerCase();
  if (!HOSTNAME_RE.test(trimmed)) {
    throw new RangeError(`Invalid GitHub host "${rawHost}"`);
  }
  return trimmed;
}

function deriveApiBaseUrl(host: string): string {
  if (host === DEFAULT_GITHUB_HOST) return "https://api.github.com";
  if (host.endsWith(".ghe.com")) return `https://api.${host}`;
  return `https://${host}/api/v3`;
}

function normalizeBaseUrl(raw: string | undefined, fallback: string, label: string): string {
  if (raw === undefined || raw.trim() === "") return fallback;
  const cleaned = stripTrailingSlashes(raw);
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new RangeError(`Invalid ${label} "${raw}"`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new RangeError(`Unsupported protocol in ${label} "${raw}"`);
  }
  return cleaned;
}

export function resolveGraphqlUrl(apiBaseUrl: string): string {
  const base = stripTrailingSlashes(apiBaseUrl);
  const candidate = /\/api\/v3$/iu.test(base)
    ? `${base.slice(0, -"/api/v3".length)}/api/graphql`
    : `${base}/graphql`;
  return resolveTrustedApiUrl(base, candidate, "GraphQL request");
}

export function resolveGitHubHostConfig(input: GitHubHostConfigInput = {}): GitHubHostConfig {
  const host = normalizeGitHubHost(input.host);
  const apiBaseUrl = normalizeBaseUrl(input.apiBaseUrl, deriveApiBaseUrl(host), "apiBaseUrl");
  const graphqlUrl = resolveGraphqlUrl(apiBaseUrl);
  const webBaseUrl = normalizeBaseUrl(input.webBaseUrl, `https://${host}`, "webBaseUrl");
  const apiVersion = input.apiVersion?.trim() || DEFAULT_GITHUB_API_VERSION;
  return Object.freeze({ host, apiBaseUrl, graphqlUrl, webBaseUrl, apiVersion });
}

function normalizeTokenLookup(
  raw: Readonly<Record<string, string>> | undefined,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  if (!raw) return out;
  for (const [key, value] of Object.entries(raw)) {
    const cleanKey = key.trim().toLowerCase();
    const cleanVal = value.trim();
    if (cleanKey && cleanVal) out.set(cleanKey, cleanVal);
  }
  return out;
}

export function createCredentialRouter(options: CredentialRouterOptions = {}): CredentialRouter {
  const byOwner = normalizeTokenLookup(options.tokensByOwner);
  const byHost = normalizeTokenLookup(options.tokensByHost);

  return Object.freeze({
    async resolveFor(scope: CredentialScope): Promise<ResolvedGitHubToken> {
      const ownerKey = scope.owner?.trim().toLowerCase() ?? "";
      if (ownerKey) {
        const ownerToken = byOwner.get(ownerKey);
        if (ownerToken) return Object.freeze({ token: ownerToken, source: "owner-token" });
      }
      const hostKey = scope.host.trim().toLowerCase();
      if (hostKey) {
        const hostToken = byHost.get(hostKey);
        if (hostToken) return Object.freeze({ token: hostToken, source: "host-token" });
      }
      if (options.defaultToken !== undefined) return options.defaultToken;
      if (options.resolveFallback) return options.resolveFallback(scope);
      return resolveGitHubToken({ host: scope.host });
    },
  });
}

export function buildTransportHeaders(
  defaultApiVersion: string,
  params: {
    readonly token?: string | null | undefined;
    readonly body?: string | undefined;
    readonly etag?: string | undefined;
    readonly apiVersion?: string | undefined;
  } = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": `automation-console/${PACKAGE_VERSION}`,
    "x-github-api-version": params.apiVersion?.trim() || defaultApiVersion,
  };
  if (params.body !== undefined) headers["content-type"] = "application/json";
  if (params.token) headers.authorization = `Bearer ${params.token}`;
  if (params.etag) headers["if-none-match"] = params.etag;
  return headers;
}

export function invalidGitHubJsonError(routeLabel: string): Error {
  return new Error(
    `GitHub API response on ${routeLabel} is not valid JSON. Fix: set githubHost (--github-host) to a GitHub server and remove any proxy or sign-in page that answers in its place. Not a fix: sending the same request again`,
  );
}

export function readGraphqlData(answer: unknown): Record<string, unknown> {
  const envelope = asObj(answer);
  if (Array.isArray(envelope?.errors) && envelope.errors.length > 0) {
    const messages = envelope.errors.map((entry) => {
      const message = asObj(entry)?.message;
      return typeof message === "string" ? message : "unknown";
    });
    throw new Error(`GitHub GraphQL error: ${messages.join("; ")}`);
  }
  const data = asObj(envelope?.data);
  if (!data) {
    throw new Error(
      "GitHub GraphQL answer has no data object. Fix: set githubHost (--github-host) to a GitHub server and remove any proxy that answers in its place. Not a fix: sending the same request again",
    );
  }
  return data;
}

async function parseJsonResponseBody(response: Response, routePath: string): Promise<unknown> {
  if (response.status === 204) {
    cancelResponseBody(response);
    return undefined;
  }
  const text = await response.text();
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw invalidGitHubJsonError(routePath);
  }
}

export function createGitHubInstanceTransport(
  options: GitHubInstanceTransportOptions = {},
): GitHubInstanceTransport {
  const config = resolveGitHubHostConfig(options);
  const credentials = options.credentials ?? createCredentialRouter();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const defaultTimeoutMs = Math.max(1000, options.defaultTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);

  const buildHeaders: GitHubInstanceTransport["buildHeaders"] = (params) =>
    buildTransportHeaders(config.apiVersion, params);

  const resolveApiUrl: GitHubInstanceTransport["resolveApiUrl"] = (routePath, label) =>
    resolveTrustedApiUrl(config.apiBaseUrl, routePath, label);

  const buildWebUrl: GitHubInstanceTransport["buildWebUrl"] = (repoPath) => {
    const clean = repoPath.replace(/^\/+/u, "");
    return clean ? `${config.webBaseUrl}/${clean}` : config.webBaseUrl;
  };

  async function requestJson(
    params: GitHubTransportRequestParams,
  ): Promise<{ readonly status: number; readonly data: unknown }> {
    const resolved = await credentials.resolveFor({ host: config.host, owner: params.owner });
    const url = resolveApiUrl(params.routePath, "API request");
    const serialized = params.body === undefined ? undefined : JSON.stringify(params.body);
    const headers = buildHeaders({
      token: resolved.token,
      body: serialized,
      apiVersion: params.apiVersion,
    });
    const timeoutMs = Math.max(1000, params.timeoutMs ?? defaultTimeoutMs);
    try {
      return await withManagedTimeout(timeoutMs, async (signal) => {
        const response = await fetchImpl(url, {
          method: params.method,
          headers,
          ...(serialized === undefined ? {} : { body: serialized }),
          signal,
        });
        if (!response.ok) {
          cancelResponseBody(response);
          throw new Error(
            scrubToken(`GitHub API HTTP ${response.status} on ${params.routePath}`, resolved.token),
          );
        }
        const data = await parseJsonResponseBody(response, params.routePath);
        return { status: response.status, data };
      });
    } catch (error) {
      throw new Error(
        scrubToken(error instanceof Error ? error.message : String(error), resolved.token),
      );
    }
  }

  async function postGraphql(
    query: string,
    variables: Record<string, unknown>,
    opts: {
      readonly owner?: string | undefined;
      readonly apiVersion?: string | undefined;
      readonly timeoutMs?: number | undefined;
    } = {},
  ): Promise<Record<string, unknown>> {
    const res = await requestJson({
      routePath: config.graphqlUrl,
      method: "POST",
      owner: opts.owner,
      body: { query, variables },
      apiVersion: opts.apiVersion,
      timeoutMs: opts.timeoutMs,
    });
    try {
      return readGraphqlData(res.data);
    } catch (error) {
      const { token } = await credentials.resolveFor({ host: config.host, owner: opts.owner });
      throw new Error(scrubToken(errorMessage(error), token));
    }
  }

  return Object.freeze({
    config,
    credentials,
    buildHeaders,
    resolveApiUrl,
    buildWebUrl,
    requestJson,
    postGraphql,
  });
}
