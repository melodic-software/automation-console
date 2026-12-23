import {
  ConfigValidationError,
  DEFAULT_CONFIG_PATH,
  loadConfig,
  type ResolvedAutomationConfig,
} from "#automation-config/configuration";
import automationSchema from "#schemas/automation" with { type: "json" };
import ratchetOverridesSchema from "#schemas/ratchet-overrides" with { type: "json" };

import { isPlainObject } from "../guards.ts";
import { findSchemaViolations, type SchemaPath, type SchemaViolation } from "./json-schema.ts";

export {
  ConfigValidationError,
  DEFAULT_CONFIG_PATH,
  DEFAULT_STAGE_ROUTING,
  normalizeStageKey,
  type ResolvedAutomationConfig,
} from "#automation-config/configuration";

export const AUTOMATION_SCHEMA_FILES = {
  "./automation.schema.json": automationSchema,
  "./ratchet-overrides.schema.json": ratchetOverridesSchema,
};

const isUnknownNestedKey = ({ kind, path }: SchemaViolation): boolean =>
  kind === "unknown-key" && path.length > 1;

const formatPath = (path: SchemaPath): string =>
  path
    .map((key) => (typeof key === "number" ? `[${key}]` : `.${key}`))
    .join("")
    .replace(/^\./u, "") || "$";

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

function booleanMapToolsPaths(raw: unknown): readonly SchemaPath[] {
  const checks = isPlainObject(raw) ? raw.checks : undefined;
  return isPlainObject(checks) && isPlainObject(checks.tools) ? [["checks", "tools"]] : [];
}

export function loadAutomationConfig(
  raw: unknown,
  sourcePath: string = DEFAULT_CONFIG_PATH,
): ResolvedAutomationConfig {
  const newerKeys = findConfigViolations(raw).filter(isUnknownNestedKey);
  const known = omitKeys(
    raw,
    newerKeys.map(({ path }) => path),
  );
  const broken = findConfigViolations(known);
  if (broken.length > 0) {
    throw new ConfigValidationError(
      broken.map(({ path, kind, message }) => ({ path: formatPath(path), message, code: kind })),
    );
  }
  return loadConfig({ raw: omitKeys(known, booleanMapToolsPaths(known)), sourcePath });
}
