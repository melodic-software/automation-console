import {
  normalizeOrgVariablePrefixes,
  type OrgVariablesSummary,
  parseOrgVariablesResponse,
  summarizeOrgVariables,
} from "../../shared/org-variables.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";

const ORG_VARIABLES_PER_PAGE = 100;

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

  async function collect(observedAt: string): Promise<OrgVariablesSummary | null> {
    try {
      const response = await options.client.getJson<unknown>(route);
      const rawVariables = parseOrgVariablesResponse(response.data);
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
        fromCache: response.fromCache,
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
