import {
  isSensitiveVariableName,
  normalizeOrgVariablePrefixes,
  type OrgActionVariable,
  type OrgVariablesSummary,
  parseOrgVariablesResponse,
  summarizeOrgVariables,
} from "../../shared/org-variables.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";

// GitHub caps per_page at 30 for the organization variables endpoint.
const ORG_VARIABLES_PER_PAGE = 30;
const ORG_VARIABLES_MAX_PAGES = 50;

export interface OrgVariablesFetcherOptions {
  readonly client: GitHubEtagClient;
  readonly org?: string | undefined;
  readonly prefixes?: readonly string[] | undefined;
  readonly runnerRolePrefix?: string | undefined;
  readonly failoverWorkflow?: string | undefined;
  readonly failoverRepository?: string | undefined;
  readonly failoverTargetTiers?: readonly string[] | undefined;
  readonly failoverRollbackTier?: string | undefined;
  readonly onWarning?: ((repository: string, message: string) => void) | undefined;
}

export interface OrgVariablesFetcher {
  readonly collect: (observedAt: string) => Promise<OrgVariablesSummary | null>;
  readonly getLastSummary: () => OrgVariablesSummary | null;
}

export function createOrgVariablesFetcher(
  options: OrgVariablesFetcherOptions,
): OrgVariablesFetcher | null {
  const org = options.org?.trim() ?? "";
  if (org === "" || !options.client.hasToken) return null;

  const prefixes = normalizeOrgVariablePrefixes(options.prefixes);
  const route = `/orgs/${encodeURIComponent(org)}/actions/variables?per_page=${ORG_VARIABLES_PER_PAGE}`;
  let lastSummary: OrgVariablesSummary | null = null;

  // Runs before the ETag client caches the body, so excluded variables never reach disk.
  function projectMatchingVariables(raw: unknown) {
    const variables = parseOrgVariablesResponse(raw).filter(({ name }) => {
      const upper = name.toUpperCase();
      return !isSensitiveVariableName(upper) && prefixes.some((p) => upper.startsWith(p));
    });
    return { variables };
  }

  async function fetchAllPages() {
    const variables: OrgActionVariable[] = [];
    let fromCache = true;
    for (let page = 1; page <= ORG_VARIABLES_MAX_PAGES; page += 1) {
      const response = await options.client.getJson<unknown>(`${route}&page=${page}`, {
        project: projectMatchingVariables,
      });
      variables.push(...parseOrgVariablesResponse(response.data));
      fromCache &&= response.fromCache;
      if (!response.hasNextPage) return { variables, fromCache, incomplete: false };
    }
    options.onWarning?.(
      `org:${org}`,
      `org actions variables truncated after ${ORG_VARIABLES_MAX_PAGES} pages`,
    );
    return { variables, fromCache, incomplete: true };
  }

  async function collect(observedAt: string): Promise<OrgVariablesSummary | null> {
    try {
      const { variables: rawVariables, fromCache, incomplete } = await fetchAllPages();
      lastSummary = summarizeOrgVariables({
        org,
        observedAt,
        rawVariables,
        prefixes,
        ...(options.runnerRolePrefix ? { runnerRolePrefix: options.runnerRolePrefix } : {}),
        ...(options.failoverWorkflow ? { failoverWorkflow: options.failoverWorkflow } : {}),
        ...(options.failoverRepository ? { failoverRepository: options.failoverRepository } : {}),
        ...(options.failoverTargetTiers?.length
          ? { failoverTargetTiers: options.failoverTargetTiers }
          : {}),
        ...(options.failoverRollbackTier
          ? { failoverRollbackTier: options.failoverRollbackTier }
          : {}),
        fromCache,
        incomplete,
      });
      return lastSummary;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      options.onWarning?.(`org:${org}`, `org actions variables fetch failed: ${detail}`);
      return lastSummary;
    }
  }

  return Object.freeze({
    collect,
    getLastSummary: () => lastSummary,
  });
}
