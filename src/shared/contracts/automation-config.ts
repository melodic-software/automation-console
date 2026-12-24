import {
  ConfigValidationError,
  DEFAULT_CONFIG_PATH,
  loadConfig,
  type Rejection,
  type ResolvedAutomationConfig,
} from "#automation-config/configuration";
import automationSchema from "#schemas/automation" with { type: "json" };
import conventionsSchema from "#schemas/conventions" with { type: "json" };
import ratchetOverridesSchema from "#schemas/ratchet-overrides" with { type: "json" };

import { isPlainObject } from "../guards.ts";
import {
  findSchemaViolations,
  mayHoldSecret,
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
  "./automation.schema.json": automationSchema,
  "./conventions.schema.json": conventionsSchema,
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

const isSafeAdvice = ({ path, message }: Rejection): boolean =>
  message.includes("Fix: ") && !mayHoldSecret(path.split(/[.[]/u));

function findLoaderAdvice(raw: unknown, sourcePath: string): readonly Rejection[] {
  try {
    loadConfig({ raw, sourcePath });
    return [];
  } catch (error) {
    return error instanceof ConfigValidationError ? error.rejections.filter(isSafeAdvice) : [];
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
  return { ...(advice ?? { path: formatPath(violation.path), message }), code: kind };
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
