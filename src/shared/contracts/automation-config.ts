import {
  ConfigValidationError,
  DEFAULT_CONFIG_PATH,
  loadConfig,
  type Rejection,
  type ResolvedAutomationConfig,
} from "#automation-config/configuration";
import adHocCapabilitySchema from "#schemas/ad-hoc-capability" with { type: "json" };
import automationSchema from "#schemas/automation" with { type: "json" };
import conventionsSchema from "#schemas/conventions" with { type: "json" };
import gardeningSchema from "#schemas/gardening" with { type: "json" };
import mutationTestingSchema from "#schemas/mutation-testing" with { type: "json" };
import policyCascadeSchema from "#schemas/policy-cascade" with { type: "json" };
import ratchetOverridesSchema from "#schemas/ratchet-overrides" with { type: "json" };
import setupSchema from "#schemas/setup" with { type: "json" };

import { isPlainObject } from "../guards.ts";
import {
  findSchemaViolations,
  formatPath,
  type SchemaPath,
  type SchemaViolation,
} from "./json-schema.ts";

export {
  ConfigValidationError,
  DEFAULT_CONFIG_PATH,
  DEFAULT_STAGE_ROUTING,
  normalizeStageKey,
  type ResolvedAutomationConfig,
} from "#automation-config/configuration";

export const AUTOMATION_SCHEMA_FILES = {
  "./ad-hoc-capability.schema.json": adHocCapabilitySchema,
  "./automation.schema.json": automationSchema,
  "./conventions.schema.json": conventionsSchema,
  "./gardening.schema.json": gardeningSchema,
  "./mutation-testing.schema.json": mutationTestingSchema,
  "./policy-cascade.schema.json": policyCascadeSchema,
  "./ratchet-overrides.schema.json": ratchetOverridesSchema,
  "./setup.schema.json": setupSchema,
};

const isUnknownExclusionKey = ({ kind, path }: SchemaViolation): boolean =>
  kind === "unknown-key" && path.at(-3) === "exclude";

const NEWER_EXCLUSION_KEY_ADVICE =
  "If ci-workflows already accepts this key, keep it. Update the ci-workflows commit in shared-files.json and run node shared-files.mjs";

const isIgnorableNewerKey = (violation: SchemaViolation): boolean =>
  violation.kind === "unknown-key" &&
  violation.path.length > 1 &&
  !isUnknownExclusionKey(violation);

function readOwnValue(node: unknown, key: string | number): unknown {
  return typeof node === "object" && node !== null && Object.hasOwn(node, key)
    ? Reflect.get(node, key)
    : undefined;
}

function omitKeys(raw: unknown, paths: readonly SchemaPath[]): unknown {
  const copy: unknown = structuredClone(raw);
  for (const path of paths) {
    const parent = path.slice(0, -1).reduce(readOwnValue, copy);
    const key = path.at(-1);
    if (isPlainObject(parent) && typeof key === "string") Reflect.deleteProperty(parent, key);
  }
  return copy;
}

const findConfigViolations = (raw: unknown): readonly SchemaViolation[] =>
  findSchemaViolations(raw, automationSchema, AUTOMATION_SCHEMA_FILES);

const statesFix = ({ message }: Rejection): boolean => message.includes("Fix: ");

function findLoaderAdvice(raw: unknown, sourcePath: string): readonly Rejection[] {
  try {
    loadConfig({ raw, sourcePath });
    return [];
  } catch (error) {
    return error instanceof ConfigValidationError ? error.rejections.filter(statesFix) : [];
  }
}

const isWithin = (inner: string, outer: string): boolean =>
  inner === outer || inner.startsWith(`${outer}.`) || inner.startsWith(`${outer}[`);

function toRejection(violation: SchemaViolation, loaderAdvice: readonly Rejection[]): Rejection {
  const { kind, message } = violation;
  const judged = formatPath(
    kind === "broken-combination" ? violation.path.slice(0, -1) : violation.path,
  );
  const advice = loaderAdvice.find(({ path }) => isWithin(path, judged) || isWithin(judged, path));
  const rejection = { ...(advice ?? { path: formatPath(violation.path), message }), code: kind };
  return isUnknownExclusionKey(violation)
    ? { ...rejection, message: `${rejection.message}. ${NEWER_EXCLUSION_KEY_ADVICE}` }
    : rejection;
}

export function loadAutomationConfig(
  raw: unknown,
  sourcePath: string = DEFAULT_CONFIG_PATH,
): ResolvedAutomationConfig {
  const newerKeys = findConfigViolations(raw).filter(isIgnorableNewerKey);
  const known = omitKeys(
    raw,
    newerKeys.map(({ path }) => path),
  );
  const broken = findConfigViolations(known);
  if (broken.length > 0) {
    const loaderAdvice = findLoaderAdvice(known, sourcePath);
    const byText = new Map(
      broken
        .map((violation) => toRejection(violation, loaderAdvice))
        .map((rejection) => [`${rejection.path}: ${rejection.message}`, rejection]),
    );
    throw new ConfigValidationError([...byText.values()]);
  }
  return loadConfig({ raw: known, sourcePath });
}
