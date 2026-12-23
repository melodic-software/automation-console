import { resolveSpendCategory } from "../../shared/taxonomy-resolver.ts";

export function resolveAiWorkflowCategory(
  stage: string,
  lane: string,
): "evals" | "maintenance" | null {
  const category = resolveSpendCategory({ lane, stage });
  return category === "automation" ? null : category;
}
