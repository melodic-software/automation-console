import { describeFound } from "#automation-config/validators";

import { isPlainObject } from "../guards.ts";

export type SchemaObject = Readonly<Record<string, unknown>>;
type Schema = SchemaObject | boolean;
type Keyword = (expected: never, value: unknown, at: Location) => readonly SchemaViolation[];

export type SchemaFiles = Readonly<Record<string, SchemaObject>>;
export type SchemaPath = readonly (string | number)[];

export interface SchemaViolation {
  readonly path: SchemaPath;
  readonly kind: "broken-combination" | "broken-rule" | "unlisted-value" | "unknown-key";
  readonly message: string;
}

interface Location {
  readonly files: SchemaFiles;
  readonly root: SchemaObject;
  readonly schema: SchemaObject;
  readonly path: SchemaPath;
}

const ANNOTATIONS = new Set([
  "$schema",
  "$id",
  "$defs",
  "$comment",
  "title",
  "description",
  "default",
  "deprecated",
  "examples",
  "readOnly",
  "writeOnly",
  "then",
]);
const RFC3339_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/u;
const FORMATS: Readonly<
  Record<string, { readonly words: string; readonly accepts: (value: string) => boolean }>
> = {
  "date-time": {
    words: "a date and time with its zone, such as 2026-01-31T09:30:00Z",
    accepts: (value) => RFC3339_RE.test(value) && !Number.isNaN(Date.parse(value)),
  },
  uri: { words: "a full address, such as https://example.com", accepts: URL.canParse },
};
const TYPE_WORDS: Readonly<Record<string, string>> = {
  array: "a list",
  boolean: "true or false",
  integer: "a whole number",
  number: "a number",
  object: "an object",
  string: "text",
};
const PATTERN_WORDS: Readonly<Record<string, string>> = {
  "\\S": "text with at least one character that is not a space",
};
const REWRITE = { fix: "write it in that form", notAFix: "deleting it, or loosening the schema" };

function hasType(value: unknown, type: string): boolean {
  if (type === "null") return value === null;
  if (type === "array") return Array.isArray(value);
  if (type === "object") return isPlainObject(value);
  if (type === "integer") return Number.isInteger(value);
  return typeof value === type;
}

export const formatPath = (path: SchemaPath): string =>
  path
    .map((key) => (typeof key === "number" ? `[${key}]` : `.${key}`))
    .join("")
    .replace(/^\./u, "") || "$";

const asPhrase = (sentence: string): string =>
  sentence.replace(/^[A-Z](?=[a-z ])/u, (letter) => letter.toLowerCase()).replace(/\.$/u, "");

function failWhen(
  failed: boolean,
  { path }: Pick<Location, "path">,
  value: unknown,
  expected: string,
  { fix, notAFix }: typeof REWRITE = REWRITE,
): readonly SchemaViolation[] {
  if (!failed) return [];
  const message = `Expected ${expected}, found ${describeFound(value, formatPath(path))}. Fix: ${fix}. Not a fix: ${notAFix}`;
  return [{ path, kind: "broken-rule", message }];
}

function resolveRef(ref: string, at: Location): Pick<Location, "root" | "schema"> {
  const [file = "", pointer = ""] = ref.split("#");
  const root = file === "" ? at.root : at.files[file];
  const schema = pointer
    .split("/")
    .slice(1)
    .reduce<unknown>((node, key) => (isPlainObject(node) ? node[key] : undefined), root);
  if (!root || !isPlainObject(schema)) throw new Error(`unresolved schema reference ${ref}`);
  return { root, schema };
}

function isDeclaredKey({ properties, patternProperties }: SchemaObject, name: string): boolean {
  return (
    (isPlainObject(properties) && Object.hasOwn(properties, name)) ||
    (isPlainObject(patternProperties) &&
      Object.keys(patternProperties).some((pattern) => new RegExp(pattern, "u").test(name)))
  );
}

function isEvaluatedKey(at: Location, name: string): boolean {
  const { $ref: ref } = at.schema;
  return (
    Object.hasOwn(at.schema, "additionalProperties") ||
    isDeclaredKey(at.schema, name) ||
    (typeof ref === "string" && isEvaluatedKey({ ...at, ...resolveRef(ref, at) }, name))
  );
}

const descend = (at: Location, key: string | number): Location => ({
  ...at,
  path: [...at.path, key],
});

const asUnknownKey = ({ path }: SchemaViolation): SchemaViolation => ({
  path,
  kind: "unknown-key",
  message:
    "The schema has no such key. Fix: correct its spelling, or delete it. Not a fix: moving it elsewhere, or loosening the schema",
});

function validateOtherKeys(
  value: unknown,
  schema: Schema,
  at: Location,
  isKnown: (name: string) => boolean,
): readonly SchemaViolation[] {
  if (!isPlainObject(value)) return [];
  return Object.keys(value)
    .filter((name) => !isKnown(name))
    .flatMap((name) => {
      const violations = validate(value[name], schema, descend(at, name));
      return typeof schema === "boolean" ? violations.map(asUnknownKey) : violations;
    });
}

const KEYWORDS: Readonly<Record<string, Keyword>> = {
  $ref: (ref: string, value, at) => {
    const { root, schema } = resolveRef(ref, at);
    return validate(value, schema, { ...at, root });
  },
  type: (type: string | readonly string[], value, at) => {
    const types = [type].flat();
    return failWhen(
      !types.some((name) => hasType(value, name)),
      at,
      value,
      types.map((name) => TYPE_WORDS[name] ?? name).join(" or "),
    );
  },
  const: (expected: unknown, value, at) =>
    failWhen(value !== expected, at, value, JSON.stringify(expected)),
  enum: (allowed: readonly unknown[], value, at) =>
    failWhen(!allowed.includes(value), at, value, `one of ${allowed.join(", ")}`).map(
      (violation) => ({ ...violation, kind: "unlisted-value" }),
    ),
  pattern: (pattern: string, value, at) =>
    failWhen(
      typeof value === "string" && !new RegExp(pattern, "u").test(value),
      at,
      value,
      PATTERN_WORDS[pattern] ??
        (typeof at.schema.description === "string"
          ? asPhrase(at.schema.description)
          : `text that the schema pattern ${pattern} accepts`),
    ),
  format: (name: string, value, at) => {
    const format = FORMATS[name];
    if (!format) throw new Error(`unsupported schema format ${name}`);
    return failWhen(typeof value === "string" && !format.accepts(value), at, value, format.words);
  },
  minLength: (min: number, value, at) =>
    failWhen(
      typeof value === "string" && value.length < min,
      at,
      value,
      `text of ${min} or more characters`,
    ),
  maxLength: (max: number, value, at) =>
    failWhen(
      typeof value === "string" && value.length > max,
      at,
      value,
      `text of at most ${max} characters`,
    ),
  minimum: (min: number, value, at) =>
    failWhen(typeof value === "number" && value < min, at, value, `a number of ${min} or more`),
  exclusiveMinimum: (min: number, value, at) =>
    failWhen(typeof value === "number" && value <= min, at, value, `a number above ${min}`),
  maximum: (max: number, value, at) =>
    failWhen(typeof value === "number" && value > max, at, value, `a number of at most ${max}`),
  minItems: (min: number, value, at) =>
    failWhen(
      Array.isArray(value) && value.length < min,
      at,
      value,
      `a list of ${min} or more items`,
    ),
  maxItems: (max: number, value, at) =>
    failWhen(
      Array.isArray(value) && value.length > max,
      at,
      value,
      `a list of at most ${max} items`,
    ),
  uniqueItems: (unique: boolean, value, at) =>
    failWhen(
      unique &&
        Array.isArray(value) &&
        new Set(value.map((item) => JSON.stringify(item))).size < value.length,
      at,
      value,
      "a list that names each item once",
    ),
  items: (schema: Schema, value, at) =>
    Array.isArray(value)
      ? value.flatMap((item, index) => validate(item, schema, descend(at, index)))
      : [],
  required: (names: readonly string[], value, at) =>
    isPlainObject(value)
      ? names.flatMap((name) =>
          failWhen(!Object.hasOwn(value, name), descend(at, name), undefined, "a value", {
            fix: "add this key",
            notAFix: "a placeholder, or loosening the schema",
          }),
        )
      : [],
  minProperties: (min: number, value, at) =>
    failWhen(
      isPlainObject(value) && Object.keys(value).length < min,
      at,
      value,
      `an object with ${min} or more keys`,
    ),
  propertyNames: (schema: Schema, value, at) =>
    isPlainObject(value)
      ? Object.keys(value)
          .flatMap((name) => validate(name, schema, descend(at, name)))
          .map((violation) =>
            violation.kind === "unlisted-value" ? asUnknownKey(violation) : violation,
          )
      : [],
  properties: (schemas: Readonly<Record<string, Schema>>, value, at) =>
    isPlainObject(value)
      ? Object.entries(schemas).flatMap(([name, schema]) =>
          Object.hasOwn(value, name) ? validate(value[name], schema, descend(at, name)) : [],
        )
      : [],
  patternProperties: (schemas: Readonly<Record<string, Schema>>, value, at) =>
    isPlainObject(value)
      ? Object.entries(schemas).flatMap(([pattern, schema]) =>
          Object.keys(value)
            .filter((name) => new RegExp(pattern, "u").test(name))
            .flatMap((name) => validate(value[name], schema, descend(at, name))),
        )
      : [],
  dependentSchemas: (schemas: Readonly<Record<string, Schema>>, value, at) =>
    isPlainObject(value)
      ? Object.entries(schemas).flatMap(([name, schema]) =>
          Object.hasOwn(value, name) ? validate(value, schema, at) : [],
        )
      : [],
  additionalProperties: (schema: Schema, value, at) =>
    validateOtherKeys(value, schema, at, (name) => isDeclaredKey(at.schema, name)),
  unevaluatedProperties: (schema: Schema, value, at) =>
    validateOtherKeys(value, schema, at, (name) => isEvaluatedKey(at, name)),
  oneOf: (schemas: readonly Schema[], value, at) =>
    failWhen(
      schemas.filter((schema) => validate(value, schema, at).length === 0).length !== 1,
      at,
      value,
      'exactly one of the forms under "oneOf" in the schema',
    ),
  not: (schema: Schema, value, at) =>
    failWhen(
      validate(value, schema, at).length === 0,
      at,
      value,
      'a form other than the one under "not" in the schema',
    ),
  if: (schema: Schema, value, at) =>
    validate(value, schema, at).length === 0 && isPlainObject(at.schema.then)
      ? validate(value, at.schema.then, at).map((violation) => ({
          ...violation,
          kind: "broken-combination",
        }))
      : [],
};

function validate(
  value: unknown,
  schema: Schema,
  at: Omit<Location, "schema">,
): readonly SchemaViolation[] {
  if (typeof schema === "boolean") {
    return failWhen(!schema, at, value, "no such key here", {
      fix: "delete it",
      notAFix: "moving it elsewhere, or loosening the schema",
    });
  }
  return Object.entries(schema).flatMap(([name, expected]) => {
    if (ANNOTATIONS.has(name)) return [];
    const keyword = KEYWORDS[name];
    if (!keyword) throw new Error(`unsupported schema keyword ${name}`);
    return keyword(expected as never, value, { ...at, schema });
  });
}

export function isSupportedKeyword(name: string): boolean {
  return ANNOTATIONS.has(name) || Object.hasOwn(KEYWORDS, name);
}

export function findSchemaViolations(
  value: unknown,
  schema: SchemaObject,
  files: SchemaFiles = {},
): readonly SchemaViolation[] {
  return validate(value, schema, { files, root: schema, path: [] });
}
