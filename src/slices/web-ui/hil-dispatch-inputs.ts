import { isPlainObject } from "../../shared/guards.ts";
import { resolveFailoverRollbackTier } from "../../shared/org-variables.ts";
import type { HilRouteOptions } from "./hil-validators.ts";

const MAX_DISPATCH_INPUTS = 20;
const MAX_INPUT_VALUE_LEN = 1000;
const MAX_AD_HOC_PROMPT_LEN = 8000;
const AD_HOC_WORKFLOW_RE = /^(?:on-)?ad-hoc-agent\.ya?ml$/iu;
const AD_HOC_CONTEXT_KEYS = new Set(["context_repos", "context_repo_ids", "prefetch_urls"]);
const COMMA_POS_INTS_RE = /^[1-9]\d*(?:,[1-9]\d*)*$/u;

function isAdHocAgentWorkflow(workflow: string | undefined): boolean {
  return typeof workflow === "string" && AD_HOC_WORKFLOW_RE.test(workflow.trim());
}

function validateAdHocMultilinePrompt(
  val: unknown,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  if (typeof val !== "string") {
    return { ok: false, error: 'Input "task_instructions" must be a string' };
  }
  const cleaned = val.replaceAll("\0", "").replace(/\r\n?/gu, "\n");
  if (cleaned.length > MAX_AD_HOC_PROMPT_LEN) {
    return {
      ok: false,
      error: `Input "task_instructions" exceeds maximum length (${MAX_AD_HOC_PROMPT_LEN} chars)`,
    };
  }
  return { ok: true, value: cleaned };
}

function isScalarValue(val: unknown): boolean {
  return (
    typeof val === "string" ||
    typeof val === "boolean" ||
    (typeof val === "number" && Number.isFinite(val))
  );
}

function validateTypedScalarInput(key: string, strVal: string): string | null {
  if (strVal.length > MAX_INPUT_VALUE_LEN || /[\0\r\n]/u.test(strVal)) {
    return `Input "${key}" contains invalid characters or length`;
  }
  if (key === "context_repo_ids" && strVal !== "" && !COMMA_POS_INTS_RE.test(strVal)) {
    return 'Input "context_repo_ids" must be comma-separated positive integers';
  }
  if (
    (key === "issue-number" || key === "pr-number") &&
    strVal !== "" &&
    !/^[1-9]\d{0,7}$/u.test(strVal)
  ) {
    return `Input "${key}" must be a positive integer`;
  }
  if (key === "head-sha" && strVal !== "" && !/^[0-9a-f]{40}$/u.test(strVal)) {
    return 'Input "head-sha" must be a 40-hex commit SHA';
  }
  return null;
}

function validateAdHocPrefetchInput(
  val: unknown,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  if (typeof val !== "string") {
    return { ok: false, error: 'Input "prefetch_urls" must be a string' };
  }
  if (val.includes("\0")) {
    return { ok: false, error: 'Input "prefetch_urls" contains invalid characters or length' };
  }
  const normalized = val.replace(/\r\n?/gu, "\n");
  if (normalized.length > MAX_INPUT_VALUE_LEN) {
    return { ok: false, error: 'Input "prefetch_urls" contains invalid characters or length' };
  }
  return { ok: true, value: normalized };
}

function validateSingleDispatchInput(
  key: string,
  val: unknown,
  allowedKeys: ReadonlySet<string>,
  workflow?: string,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  if (!allowedKeys.has(key)) return { ok: false, error: `Input key "${key}" is not allowlisted` };
  if (key === "task_instructions") {
    return isAdHocAgentWorkflow(workflow)
      ? validateAdHocMultilinePrompt(val)
      : { ok: false, error: 'Input "task_instructions" is only accepted by ad-hoc-agent' };
  }
  if (AD_HOC_CONTEXT_KEYS.has(key) && !isAdHocAgentWorkflow(workflow)) {
    return { ok: false, error: `Input "${key}" is only accepted by ad-hoc-agent` };
  }
  if (key === "prefetch_urls") return validateAdHocPrefetchInput(val);
  if (!isScalarValue(val)) return { ok: false, error: `Input "${key}" must be a scalar value` };
  const strVal = String(val);
  const err = validateTypedScalarInput(key, strVal);
  return err ? { ok: false, error: err } : { ok: true, value: strVal };
}

export function validateDispatchInputs(
  raw: unknown,
  allowedKeys: ReadonlySet<string>,
  workflow?: string,
):
  | { readonly ok: true; readonly inputs: Record<string, string> }
  | { readonly ok: false; readonly error: string } {
  if (raw === undefined) return { ok: true, inputs: {} };
  if (!isPlainObject(raw)) return { ok: false, error: "inputs must be a JSON object" };
  const entries = Object.entries(raw);
  if (entries.length > MAX_DISPATCH_INPUTS) return { ok: false, error: "Too many dispatch inputs" };
  const out: Record<string, string> = {};
  for (const [key, val] of entries) {
    const check = validateSingleDispatchInput(key, val, allowedKeys, workflow);
    if (!check.ok) return check;
    out[key] = check.value;
  }
  return { ok: true, inputs: out };
}

const FAILOVER_ONLY_INPUT_KEYS = Object.freeze(["simulated-spend"] as const);

/** Returns an error when inputs fall outside the configured failover policy. */
export function checkFailoverInputPolicy(
  workflow: string,
  inputs: Readonly<Record<string, string>>,
  hil: HilRouteOptions | undefined,
): string | null {
  const stray = FAILOVER_ONLY_INPUT_KEYS.find((key) => key in inputs);
  if (stray && workflow !== hil?.failoverWorkflow) {
    return `Input "${stray}" is only accepted by the configured failover workflow`;
  }
  const tier = inputs["target-tier"];
  if (tier === undefined || !hil?.failoverTargetTiers?.length) return null;
  const rollbackTier = resolveFailoverRollbackTier(hil.failoverRollbackTier);
  return tier === rollbackTier || hil.failoverTargetTiers.includes(tier)
    ? null
    : 'Input "target-tier" is not a configured failover tier';
}
