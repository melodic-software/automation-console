/**
 * Auxiliary AI eval and scheduled maintenance workflow classification for `slices/dashboard`.
 * Delegates to `src/shared/taxonomy-resolver.ts` while keeping auxiliary categories separate
 * from the 7 core automation lifecycle stages.
 */

import { resolveSpendCategory } from "../../shared/taxonomy-resolver.ts";

/**
 * Resolve an auxiliary AI eval or scheduled maintenance workflow's category without
 * perturbing the 7 core automation lifecycle stages.
 */
export function resolveAiWorkflowCategory(
  stage: string,
  lane: string,
): "evals" | "maintenance" | null {
  const category = resolveSpendCategory({ lane, stage });
  return category === "automation" ? null : category;
}
