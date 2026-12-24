import { isPlainObject } from "../../shared/guards.ts";
import { resolveFailoverRollbackTier } from "../../shared/org-variables.ts";
import type { HilRouteOptions } from "./hil-validators.ts";

const MAX_DISPATCH_INPUTS = 20;
const MAX_INPUT_VALUE_LEN = 1000;

function isScalarValue(val: unknown): boolean {
  return (
    typeof val === "string" ||
    typeof val === "boolean" ||
    (typeof val === "number" && Number.isFinite(val))
  );
}

function validateSingleDispatchInput(
  key: string,
  val: unknown,
  allowedKeys: ReadonlySet<string>,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  if (!allowedKeys.has(key)) return { ok: false, error: `Input key "${key}" is not allowlisted` };
  if (!isScalarValue(val)) return { ok: false, error: `Input "${key}" must be a scalar value` };
  const strVal = String(val);
  if (strVal.length > MAX_INPUT_VALUE_LEN || /[\0\r\n]/u.test(strVal)) {
    return { ok: false, error: `Input "${key}" contains invalid characters or length` };
  }
  if (
    (key === "issue-number" || key === "pr-number") &&
    strVal !== "" &&
    !/^[1-9]\d{0,7}$/u.test(strVal)
  ) {
    return { ok: false, error: `Input "${key}" must be a positive integer` };
  }
  if (key === "head-sha" && strVal !== "" && !/^[0-9a-f]{40}$/u.test(strVal)) {
    return { ok: false, error: 'Input "head-sha" must be a 40-hex commit SHA' };
  }
  return { ok: true, value: strVal };
}

export function validateDispatchInputs(
  raw: unknown,
  allowedKeys: ReadonlySet<string>,
):
  | { readonly ok: true; readonly inputs: Record<string, string> }
  | { readonly ok: false; readonly error: string } {
  if (raw === undefined) return { ok: true, inputs: {} };
  if (!isPlainObject(raw)) return { ok: false, error: "inputs must be a JSON object" };
  const entries = Object.entries(raw);
  if (entries.length > MAX_DISPATCH_INPUTS) return { ok: false, error: "Too many dispatch inputs" };
  const out: Record<string, string> = {};
  for (const [key, val] of entries) {
    const check = validateSingleDispatchInput(key, val, allowedKeys);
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
