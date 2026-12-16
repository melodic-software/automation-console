/**
 * Optional top-level policy section parsers (`policy`, `investigation`,
 * `implementation`, `simplification`, `dependabot`) for `automation.json`.
 * Zero Node builtins, zero I/O.
 */

import { DEFAULT_AUTOMATION_CONFIG } from "./automation-config-defaults.ts";
import {
  isPlainObject,
  type Rejection,
  type ResolvedAutomationConfig,
  readOptBool,
  readOptEnum,
  readOptInt,
  readOptStr,
  readOptStrArr,
} from "./automation-config-types.ts";

const BRANCH_PREFIX_RE = /^[a-z0-9][a-z0-9/_-]{0,63}$/u;
const SIMPLIFY_CADENCE_KINDS = [
  "commit-count",
  "merge-count",
  "interval-hours",
] as const;
const SIMPLIFY_TRIGGERS = [
  "pre-review",
  "post-merge-count",
  "post-merge-interval",
] as const;

export function parseExtendedSections(
  root: Readonly<Record<string, unknown>>,
  fallbackPolicyPath: string,
  rejections: Rejection[],
): Pick<
  ResolvedAutomationConfig,
  | "policy"
  | "investigation"
  | "implementation"
  | "simplification"
  | "dependabot"
> {
  let policy: ResolvedAutomationConfig["policy"] = { path: fallbackPolicyPath };
  if (root.policy !== undefined) {
    if (!isPlainObject(root.policy)) {
      rejections.push({
        path: "policy",
        message: "Expected object",
        code: "invalid-object",
      });
    } else {
      const customPath = readOptStr(root.policy, "path", "policy", rejections);
      if (customPath !== undefined) policy = { path: customPath };
    }
  }

  const dInv = DEFAULT_AUTOMATION_CONFIG.investigation;
  let investigation = dInv;
  if (root.investigation !== undefined) {
    if (!isPlainObject(root.investigation)) {
      rejections.push({
        path: "investigation",
        message: "Expected object",
        code: "invalid-object",
      });
    } else {
      const branchPrefix = readOptStr(
        root.investigation,
        "branchPrefix",
        "investigation",
        rejections,
      );
      if (branchPrefix !== undefined && !BRANCH_PREFIX_RE.test(branchPrefix)) {
        rejections.push({
          path: "investigation.branchPrefix",
          message: `Invalid branchPrefix "${branchPrefix}"`,
          code: "invalid-pattern",
        });
      }
      investigation = {
        enabled:
          readOptBool(
            root.investigation,
            "enabled",
            "investigation",
            rejections,
          ) ?? dInv.enabled,
        branchPrefix: branchPrefix ?? dInv.branchPrefix,
      };
    }
  }

  const dImpl = DEFAULT_AUTOMATION_CONFIG.implementation;
  let implementation = dImpl;
  if (root.implementation !== undefined) {
    if (!isPlainObject(root.implementation)) {
      rejections.push({
        path: "implementation",
        message: "Expected object",
        code: "invalid-object",
      });
    } else if (root.implementation.inlineRefine !== undefined) {
      if (!isPlainObject(root.implementation.inlineRefine)) {
        rejections.push({
          path: "implementation.inlineRefine",
          message: "Expected object",
          code: "invalid-object",
        });
      } else {
        implementation = {
          inlineRefine: {
            enabled:
              readOptBool(
                root.implementation.inlineRefine,
                "enabled",
                "implementation.inlineRefine",
                rejections,
              ) ?? dImpl.inlineRefine.enabled,
          },
        };
      }
    }
  }

  const dSimp = DEFAULT_AUTOMATION_CONFIG.simplification;
  let simplification = dSimp;
  if (root.simplification !== undefined) {
    if (!isPlainObject(root.simplification)) {
      rejections.push({
        path: "simplification",
        message: "Expected object",
        code: "invalid-object",
      });
    } else {
      let cadence = dSimp.cadence;
      if (root.simplification.cadence !== undefined) {
        if (!isPlainObject(root.simplification.cadence)) {
          rejections.push({
            path: "simplification.cadence",
            message: "Expected object",
            code: "invalid-object",
          });
        } else {
          cadence = {
            kind:
              readOptEnum(
                readOptStr(
                  root.simplification.cadence,
                  "kind",
                  "simplification.cadence",
                  rejections,
                ),
                SIMPLIFY_CADENCE_KINDS,
                "simplification.cadence.kind",
                rejections,
              ) ?? dSimp.cadence.kind,
            threshold:
              readOptInt(
                root.simplification.cadence,
                "threshold",
                "simplification.cadence",
                rejections,
                1,
              ) ?? dSimp.cadence.threshold,
          };
        }
      }
      simplification = {
        cadence,
        trigger:
          readOptEnum(
            readOptStr(
              root.simplification,
              "trigger",
              "simplification",
              rejections,
            ),
            SIMPLIFY_TRIGGERS,
            "simplification.trigger",
            rejections,
          ) ?? dSimp.trigger,
        everyMerges:
          readOptInt(
            root.simplification,
            "everyMerges",
            "simplification",
            rejections,
            1,
          ) ?? dSimp.everyMerges,
        intervalHours:
          readOptInt(
            root.simplification,
            "intervalHours",
            "simplification",
            rejections,
            1,
          ) ?? dSimp.intervalHours,
      };
    }
  }

  const dDep = DEFAULT_AUTOMATION_CONFIG.dependabot;
  let dependabot = dDep;
  if (root.dependabot !== undefined) {
    if (!isPlainObject(root.dependabot)) {
      rejections.push({
        path: "dependabot",
        message: "Expected object",
        code: "invalid-object",
      });
    } else {
      dependabot = {
        autoTierEnabled:
          readOptBool(
            root.dependabot,
            "autoTierEnabled",
            "dependabot",
            rejections,
          ) ?? dDep.autoTierEnabled,
        reviewOnlyDependencies:
          readOptStrArr(
            root.dependabot,
            "reviewOnlyDependencies",
            "dependabot",
            rejections,
          ) ?? dDep.reviewOnlyDependencies,
        protectedPathPrefixes:
          readOptStrArr(
            root.dependabot,
            "protectedPathPrefixes",
            "dependabot",
            rejections,
          ) ?? dDep.protectedPathPrefixes,
      };
    }
  }

  return { policy, investigation, implementation, simplification, dependabot };
}
