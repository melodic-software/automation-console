import { resolveSpendCategory } from "../../shared/taxonomy-resolver.ts";

export const AI_AUXILIARY_WORKFLOW_CATEGORIES: Readonly<Record<string, "evals" | "maintenance">> =
  Object.freeze({
    "pr-run-plugin-evals": "evals",
    "upstream-apply-changelog": "maintenance",
    "run-mutation-tests": "maintenance",
    "mutation-testing": "maintenance",
    "tidy-code": "maintenance",
    "code-tidying": "maintenance",
    "scan-architecture": "maintenance",
    "architecture-scanning": "maintenance",
    "on-claude-code-release": "maintenance",
    "file-demotion-issues": "maintenance",
    "analyze-telemetry": "maintenance",
    "telemetry-analysis": "maintenance",
  });

export function resolveAiWorkflowCategory(
  stage: string,
  lane: string,
): "evals" | "maintenance" | null {
  const category = resolveSpendCategory({ lane, stage });
  return category === "automation" ? null : category;
}
