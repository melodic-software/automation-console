import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import {
  type ResolvedWorkflowClassification,
  resolveWorkflowClassification,
} from "../../shared/taxonomy-resolver.ts";
import type { OrgRegistrySnapshot } from "../../shared/types.ts";

export function classifyWorkflowStem(
  stem: string,
  registry: OrgRegistrySnapshot = DEFAULT_ORG_REGISTRY,
): ResolvedWorkflowClassification | null {
  return resolveWorkflowClassification({ stem }, registry);
}
