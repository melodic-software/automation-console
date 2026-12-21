/**
 * Backward-compatible workflow taxonomy adapter over `src/shared/taxonomy-resolver.ts`.
 * Derives legacy lookup maps dynamically from the canonical taxonomy resolver so no
 * stage/lane/capability definitions can drift from `src/shared/taxonomy-resolver.ts`.
 */

import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import {
  type ResolvedWorkflowClassification,
  resolveWorkflowClassification,
} from "../../shared/taxonomy-resolver.ts";
import type { OrgRegistrySnapshot } from "../../shared/types.ts";

const AUTOMATION_WORKFLOW_STEMS = [
  "triage-work-item",
  "work-triage",
  "explore",
  "exploration",
  "research",
  "implement-work-item",
  "on-work-implement",
  "work-implementation",
  "review-pull-request",
  "on-pull-request-review",
  "pr-require-checks",
  "run-checks",
  "pull-request-review",
  "unblock-pull-request",
  "on-pull-request-unblock",
  "pull-request-unblocking",
  "merge-pull-request",
  "on-pull-request-merge",
  "pull-request-merging",
  "admit-work-items",
  "work-admission",
  "simplify-code",
  "code-simplification",
] as const;

const AI_WORKFLOW_STEMS = [
  "pr-run-plugin-evals",
  "upstream-apply-changelog",
  "run-mutation-tests",
  "mutation-testing",
  "tidy-code",
  "code-tidying",
  "scan-architecture",
  "architecture-scanning",
  "measure-skill-edit",
  "file-demotion-issues",
  "analyze-telemetry",
] as const;

/** Classify any workflow path or stem against explicit rules and the live org vocabulary. */
export function classifyWorkflowStem(
  stem: string,
  registry: OrgRegistrySnapshot = DEFAULT_ORG_REGISTRY,
): ResolvedWorkflowClassification | null {
  return resolveWorkflowClassification({ stem }, registry);
}

function buildAutomationWorkflowMap() {
  const entries: [
    string,
    { readonly stage: string; readonly lane: string; readonly capability: string },
  ][] = [];
  for (const stem of AUTOMATION_WORKFLOW_STEMS) {
    const cls = classifyWorkflowStem(stem);
    if (!cls?.lifecycleStage) {
      throw new Error(
        `Expected automation workflow stem "${stem}" to classify to a lifecycle stage`,
      );
    }
    entries.push([
      stem,
      Object.freeze({ stage: cls.lifecycleStage, lane: cls.lane, capability: cls.capability }),
    ]);
  }
  return Object.freeze(Object.fromEntries(entries));
}

function buildAiWorkflowMap() {
  const entries: [
    string,
    {
      readonly stage: string;
      readonly lane: string;
      readonly capability?: string;
      readonly category: "evals" | "maintenance";
    },
  ][] = [];
  for (const stem of AI_WORKFLOW_STEMS) {
    const cls = classifyWorkflowStem(stem);
    if (!cls || cls.spendCategory === "automation") {
      throw new Error(`Expected AI workflow stem "${stem}" to classify as evals or maintenance`);
    }
    entries.push([
      stem,
      Object.freeze({
        stage: cls.rawStage,
        lane: cls.lane,
        ...(cls.capability && cls.capability !== cls.lane ? { capability: cls.capability } : {}),
        category: cls.spendCategory,
      }),
    ]);
  }
  return Object.freeze(Object.fromEntries(entries));
}

export const AUTOMATION_WORKFLOW_MAP: Readonly<
  Record<string, { readonly stage: string; readonly lane: string; readonly capability: string }>
> = buildAutomationWorkflowMap();

export const AI_WORKFLOW_MAP: Readonly<
  Record<
    string,
    {
      readonly stage: string;
      readonly lane: string;
      readonly capability?: string;
      readonly category: "evals" | "maintenance";
    }
  >
> = buildAiWorkflowMap();
