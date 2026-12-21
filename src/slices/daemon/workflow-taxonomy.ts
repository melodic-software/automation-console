/**
 * Workflow taxonomy adapter over `src/shared/taxonomy-resolver.ts`.
 */

import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import {
  type ResolvedWorkflowClassification,
  resolveWorkflowClassification,
} from "../../shared/taxonomy-resolver.ts";
import type { OrgRegistrySnapshot } from "../../shared/types.ts";

/** Classify any workflow path or stem against explicit rules and the live org vocabulary. */
export function classifyWorkflowStem(
  stem: string,
  registry: OrgRegistrySnapshot = DEFAULT_ORG_REGISTRY,
): ResolvedWorkflowClassification | null {
  return resolveWorkflowClassification({ stem }, registry);
}
