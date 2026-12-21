/**
 * Pure parsers for optional `automation.schema.json` extensions:
 * `checks.mutation`, `checks.customChecks`, `checks.statefulVerification`,
 * `execution.mcpServers`, and specialized stage fields (`mutation-testing`, `architecture-scanning`).
 * Zero Node builtins, zero I/O.
 */

import {
  type CustomCheckConfig,
  isPlainObject,
  type McpServerConfig,
  type MutationCheckConfig,
  type MutationPartitionRule,
  type Rejection,
  readOptBool,
  readOptEnum,
  readOptInt,
  readOptStr,
  readOptStrArr,
  type StageExecutionConfig,
  type StatefulVerificationConfig,
} from "./automation-config-types.ts";

const KEBAB_CASE_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const ENV_SECRET_REF_RE = /^[A-Z][A-Z0-9_]*$/u;
const CUSTOM_CHECK_MODES = ["advisory", "enforcing"] as const;
const STATEFUL_MODES = ["tui", "web", "api"] as const;
const MCP_TRANSPORTS = ["stdio", "http", "sse"] as const;

function pushMissing(rejections: Rejection[], path: string, field: string): void {
  rejections.push({ path, message: `Missing required "${field}"`, code: "missing-required-field" });
}

function readBoundedInt(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  pathPrefix: string,
  rejections: Rejection[],
  bounds: { readonly min: number; readonly max: number },
): number | undefined {
  const val = readOptInt(obj, key, pathPrefix, rejections, bounds.min);
  if (val !== undefined && val > bounds.max) {
    rejections.push({
      path: `${pathPrefix}.${key}`,
      message: `Expected integer <= ${bounds.max}`,
      code: "invalid-integer",
    });
    return undefined;
  }
  return val;
}

function readRequiredStr(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  pathPrefix: string,
  rejections: Rejection[],
  pattern?: RegExp,
): string | undefined {
  if (!(key in obj) || obj[key] === undefined) {
    pushMissing(rejections, `${pathPrefix}.${key}`, key);
    return undefined;
  }
  const val = readOptStr(obj, key, pathPrefix, rejections);
  if (val === undefined) return undefined;
  if (pattern && !pattern.test(val)) {
    rejections.push({
      path: `${pathPrefix}.${key}`,
      message: `Invalid ${key} "${val}"`,
      code: "invalid-pattern",
    });
  }
  return val;
}

function readRawStringArray(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  pathPrefix: string,
  rejections: Rejection[],
): readonly string[] | undefined {
  if (!(key in obj) || obj[key] === undefined) return undefined;
  const val = obj[key];
  if (!Array.isArray(val) || val.some((item) => typeof item !== "string")) {
    rejections.push({
      path: `${pathPrefix}.${key}`,
      message: "Expected array of strings",
      code: "invalid-string-array",
    });
    return undefined;
  }
  return Object.freeze([...val]);
}

function parseMutationPartitionRule(
  raw: unknown,
  pathPrefix: string,
  rejections: Rejection[],
): MutationPartitionRule | null {
  if (!isPlainObject(raw)) {
    rejections.push({ path: pathPrefix, message: "Expected object", code: "invalid-object" });
    return null;
  }
  if (!("paths" in raw) || raw.paths === undefined) {
    pushMissing(rejections, `${pathPrefix}.paths`, "paths");
    return null;
  }
  const paths = readOptStrArr(raw, "paths", pathPrefix, rejections);
  if (!paths) return null;
  if (paths.length === 0) {
    pushMissing(rejections, `${pathPrefix}.paths`, "paths");
    return null;
  }
  const name = readOptStr(raw, "name", pathPrefix, rejections);
  const excludePaths = readOptStrArr(raw, "excludePaths", pathPrefix, rejections);
  const setupCommand = readOptStr(raw, "setupCommand", pathPrefix, rejections);
  const coveringTestCommand = readOptStr(raw, "coveringTestCommand", pathPrefix, rejections);
  const maxMutants = readBoundedInt(raw, "maxMutants", pathPrefix, rejections, {
    min: 1,
    max: 500,
  });
  return Object.freeze({
    ...(name === undefined ? {} : { name }),
    paths: Object.freeze([...paths]),
    ...(excludePaths === undefined ? {} : { excludePaths: Object.freeze([...excludePaths]) }),
    ...(setupCommand === undefined ? {} : { setupCommand }),
    ...(coveringTestCommand === undefined ? {} : { coveringTestCommand }),
    ...(maxMutants === undefined ? {} : { maxMutants }),
  });
}

function parseArrayItems<T>(
  raw: unknown,
  pathPrefix: string,
  rejections: Rejection[],
  parseItem: (item: unknown, itemPath: string) => T | null,
): readonly T[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    rejections.push({ path: pathPrefix, message: "Expected array", code: "invalid-array" });
    return undefined;
  }
  const items: T[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const parsed = parseItem(raw[i], `${pathPrefix}[${i}]`);
    if (parsed !== null) items.push(parsed);
  }
  return Object.freeze(items);
}

/** Parse `checks.mutation` / `checks.mutationTesting` or shared mutation stage fields. */
export function parseMutationCheckConfig(
  raw: unknown,
  pathPrefix: string,
  rejections: Rejection[],
): MutationCheckConfig | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    rejections.push({ path: pathPrefix, message: "Expected object", code: "invalid-object" });
    return undefined;
  }
  const setupCommand = readOptStr(raw, "setupCommand", pathPrefix, rejections);
  const coveringTestCommand = readOptStr(raw, "coveringTestCommand", pathPrefix, rejections);
  const mutateGlobs = readOptStrArr(raw, "mutateGlobs", pathPrefix, rejections);
  const excludePaths = readOptStrArr(raw, "excludePaths", pathPrefix, rejections);
  const partitionRules = parseArrayItems(
    raw.partitionRules,
    `${pathPrefix}.partitionRules`,
    rejections,
    (item, p) => parseMutationPartitionRule(item, p, rejections),
  );
  const maxMutants = readBoundedInt(raw, "maxMutants", pathPrefix, rejections, {
    min: 1,
    max: 500,
  });
  const maxMutantsPerPartition = readBoundedInt(
    raw,
    "maxMutantsPerPartition",
    pathPrefix,
    rejections,
    { min: 1, max: 100 },
  );
  const timeoutMs = readBoundedInt(raw, "timeoutMs", pathPrefix, rejections, {
    min: 1000,
    max: 1_800_000,
  });
  return Object.freeze({
    ...(setupCommand === undefined ? {} : { setupCommand }),
    ...(coveringTestCommand === undefined ? {} : { coveringTestCommand }),
    ...(mutateGlobs === undefined ? {} : { mutateGlobs: Object.freeze([...mutateGlobs]) }),
    ...(excludePaths === undefined ? {} : { excludePaths: Object.freeze([...excludePaths]) }),
    ...(partitionRules === undefined ? {} : { partitionRules }),
    ...(maxMutants === undefined ? {} : { maxMutants }),
    ...(maxMutantsPerPartition === undefined ? {} : { maxMutantsPerPartition }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

function parseSingleCustomCheck(
  raw: unknown,
  pathPrefix: string,
  rejections: Rejection[],
): CustomCheckConfig | null {
  if (!isPlainObject(raw)) {
    rejections.push({ path: pathPrefix, message: "Expected object", code: "invalid-object" });
    return null;
  }
  const id = readRequiredStr(raw, "id", pathPrefix, rejections, KEBAB_CASE_RE);
  const command = readRequiredStr(raw, "command", pathPrefix, rejections);
  const mode = readOptEnum(
    readOptStr(raw, "mode", pathPrefix, rejections),
    CUSTOM_CHECK_MODES,
    `${pathPrefix}.mode`,
    rejections,
  );
  const paths = readOptStrArr(raw, "paths", pathPrefix, rejections);
  if (id === undefined || command === undefined) return null;
  return Object.freeze({
    id,
    command,
    ...(mode === undefined ? {} : { mode }),
    ...(paths === undefined ? {} : { paths: Object.freeze([...paths]) }),
  });
}

/** Parse `checks.customChecks` array matching `automation.schema.json`. */
export function parseCustomChecks(
  raw: unknown,
  rejections: Rejection[],
): readonly CustomCheckConfig[] | undefined {
  return parseArrayItems(raw, "checks.customChecks", rejections, (item, p) =>
    parseSingleCustomCheck(item, p, rejections),
  );
}

/** Parse `checks.statefulVerification` matching `automation.schema.json`. */
export function parseStatefulVerification(
  raw: unknown,
  rejections: Rejection[],
): StatefulVerificationConfig | undefined {
  if (raw === undefined) return undefined;
  const p = "checks.statefulVerification";
  if (!isPlainObject(raw)) {
    rejections.push({ path: p, message: "Expected object", code: "invalid-object" });
    return undefined;
  }
  const command = readRequiredStr(raw, "command", p, rejections);
  const mode = readOptEnum(
    readRequiredStr(raw, "mode", p, rejections),
    STATEFUL_MODES,
    `${p}.mode`,
    rejections,
  );
  const seedFlag = readOptStr(raw, "seedFlag", p, rejections);
  if (command === undefined || mode === undefined) return undefined;
  return Object.freeze({ command, mode, ...(seedFlag === undefined ? {} : { seedFlag }) });
}

function parseSingleMcpServer(
  raw: unknown,
  pathPrefix: string,
  rejections: Rejection[],
): McpServerConfig | null {
  if (!isPlainObject(raw)) {
    rejections.push({ path: pathPrefix, message: "Expected object", code: "invalid-object" });
    return null;
  }
  const name = readRequiredStr(raw, "name", pathPrefix, rejections, KEBAB_CASE_RE);
  const transport = readOptEnum(
    readRequiredStr(raw, "transport", pathPrefix, rejections),
    MCP_TRANSPORTS,
    `${pathPrefix}.transport`,
    rejections,
  );
  const command = readOptStr(raw, "command", pathPrefix, rejections);
  const args = readRawStringArray(raw, "args", pathPrefix, rejections);
  const url = readOptStr(raw, "url", pathPrefix, rejections);
  const envSecretRefs = readOptStrArr(raw, "envSecretRefs", pathPrefix, rejections);
  for (const ref of envSecretRefs ?? []) {
    if (!ENV_SECRET_REF_RE.test(ref)) {
      rejections.push({
        path: `${pathPrefix}.envSecretRefs`,
        message: `Invalid env secret ref "${ref}"`,
        code: "invalid-pattern",
      });
    }
  }
  const allowedStages = readOptStrArr(raw, "allowedStages", pathPrefix, rejections);
  if (name === undefined || transport === undefined) return null;
  return Object.freeze({
    name,
    transport,
    ...(command === undefined ? {} : { command }),
    ...(args === undefined ? {} : { args }),
    ...(url === undefined ? {} : { url }),
    ...(envSecretRefs === undefined ? {} : { envSecretRefs: Object.freeze([...envSecretRefs]) }),
    ...(allowedStages === undefined ? {} : { allowedStages: Object.freeze([...allowedStages]) }),
  });
}

/** Parse `execution.mcpServers` array matching `automation.schema.json`. */
export function parseMcpServers(
  raw: unknown,
  rejections: Rejection[],
): readonly McpServerConfig[] | undefined {
  return parseArrayItems(raw, "execution.mcpServers", rejections, (item, p) =>
    parseSingleMcpServer(item, p, rejections),
  );
}

function mergeDefined<T extends object>(
  base: T,
  patch: Partial<T>,
  keys: readonly (keyof T)[],
): Partial<T> {
  const out: Partial<T> = {};
  for (const k of keys) {
    const val = patch[k] ?? base[k];
    if (val !== undefined) out[k] = val;
  }
  return out;
}

const MUTATION_STAGE_KEYS = [
  "setupCommand",
  "coveringTestCommand",
  "mutateGlobs",
  "excludePaths",
  "partitionRules",
  "maxMutants",
  "maxMutantsPerPartition",
  "timeoutMs",
] as const;

/** Parse specialized fields for `mutation-testing` and `architecture-scanning` stages. */
export function parseSpecializedStageFields(
  canonicalStageId: string,
  rawStage: Readonly<Record<string, unknown>>,
  base: StageExecutionConfig,
  pathPrefix: string,
  rejections: Rejection[],
): Partial<StageExecutionConfig> {
  if (canonicalStageId === "mutation-testing") {
    const parsed = parseMutationCheckConfig(rawStage, pathPrefix, rejections) ?? {};
    return mergeDefined(base, parsed, MUTATION_STAGE_KEYS);
  }
  if (canonicalStageId === "architecture-scanning") {
    const labels = readOptStrArr(rawStage, "labels", pathPrefix, rejections);
    const patch: Partial<StageExecutionConfig> = {
      maxOpenIssues: readBoundedInt(rawStage, "maxOpenIssues", pathPrefix, rejections, {
        min: 1,
        max: 100,
      }),
      maxProposalsPerRun: readBoundedInt(rawStage, "maxProposalsPerRun", pathPrefix, rejections, {
        min: 1,
        max: 50,
      }),
      cadenceDays: readBoundedInt(rawStage, "cadenceDays", pathPrefix, rejections, {
        min: 1,
        max: 365,
      }),
      labels: labels === undefined ? undefined : Object.freeze([...labels]),
      telemetrySummaryEnabled: readOptBool(
        rawStage,
        "telemetrySummaryEnabled",
        pathPrefix,
        rejections,
      ),
      telemetrySummaryPath: readOptStr(rawStage, "telemetrySummaryPath", pathPrefix, rejections),
      sealPublicKey: readOptStr(rawStage, "sealPublicKey", pathPrefix, rejections),
    };
    return mergeDefined(base, patch, [
      "maxOpenIssues",
      "maxProposalsPerRun",
      "cadenceDays",
      "labels",
      "telemetrySummaryEnabled",
      "telemetrySummaryPath",
      "sealPublicKey",
    ]);
  }
  return {};
}
