import { isPlainObject } from "../guards.ts";

type SchemaObject = Readonly<Record<string, unknown>>;
type Schema = SchemaObject | boolean;
type Keyword = (expected: never, value: unknown, at: Location) => readonly SchemaViolation[];

export type SchemaFiles = Readonly<Record<string, SchemaObject>>;
export type SchemaPath = readonly (string | number)[];

export interface SchemaViolation {
  readonly path: SchemaPath;
  readonly kind: "broken-rule" | "unlisted-value" | "unknown-key";
  readonly message: string;
}

interface Location {
  readonly files: SchemaFiles;
  readonly root: SchemaObject;
  readonly schema: SchemaObject;
  readonly path: SchemaPath;
}

const ANNOTATIONS = new Set(["$schema", "$id", "$defs", "title", "description", "default", "then"]);
const RFC3339_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/u;
const FORMATS: Readonly<Record<string, (value: string) => boolean>> = {
  "date-time": (value) => RFC3339_RE.test(value) && !Number.isNaN(Date.parse(value)),
  uri: (value) => URL.canParse(value),
};

function hasType(value: unknown, type: string): boolean {
  if (type === "null") return value === null;
  if (type === "array") return Array.isArray(value);
  if (type === "object") return isPlainObject(value);
  if (type === "integer") return Number.isInteger(value);
  return typeof value === type;
}

function failWhen(
  failed: boolean,
  { path }: Pick<Location, "path">,
  message: string,
  kind: SchemaViolation["kind"] = "broken-rule",
): readonly SchemaViolation[] {
  return failed ? [{ path, kind, message }] : [];
}

function validateRef(value: unknown, ref: string, at: Location): readonly SchemaViolation[] {
  const file = at.files[ref];
  if (file) return validate(value, file, { ...at, root: file });
  const target = ref
    .replace(/^#\//u, "")
    .split("/")
    .reduce<unknown>((node, key) => (isPlainObject(node) ? node[key] : undefined), at.root);
  if (!isPlainObject(target)) throw new Error(`unresolved schema reference ${ref}`);
  return validate(value, target, at);
}

function isDeclaredKey({ properties, patternProperties }: SchemaObject, name: string): boolean {
  return (
    (isPlainObject(properties) && Object.hasOwn(properties, name)) ||
    (isPlainObject(patternProperties) &&
      Object.keys(patternProperties).some((pattern) => new RegExp(pattern, "u").test(name)))
  );
}

const descend = (at: Location, key: string | number): Location => ({
  ...at,
  path: [...at.path, key],
});

const asUnknownKey = ({ path }: SchemaViolation): SchemaViolation => ({
  path,
  kind: "unknown-key",
  message: "is not a known key",
});

const KEYWORDS: Readonly<Record<string, Keyword>> = {
  $ref: (ref: string, value, at) => validateRef(value, ref, at),
  type: (type: string | readonly string[], value, at) => {
    const types = [type].flat();
    return failWhen(
      !types.some((name) => hasType(value, name)),
      at,
      `must be of type ${types.join(" or ")}`,
    );
  },
  const: (expected: unknown, value, at) =>
    failWhen(value !== expected, at, `must be ${JSON.stringify(expected)}`),
  enum: (allowed: readonly unknown[], value, at) =>
    failWhen(
      !allowed.includes(value),
      at,
      `must be one of ${allowed.join(", ")}`,
      "unlisted-value",
    ),
  pattern: (pattern: string, value, at) =>
    failWhen(
      typeof value === "string" && !new RegExp(pattern, "u").test(value),
      at,
      `must match ${pattern}`,
    ),
  format: (format: string, value, at) => {
    const matches = FORMATS[format];
    if (!matches) throw new Error(`unsupported schema format ${format}`);
    return failWhen(typeof value === "string" && !matches(value), at, `must be a valid ${format}`);
  },
  minLength: (min: number, value, at) =>
    failWhen(
      typeof value === "string" && value.length < min,
      at,
      `must have at least ${min} characters`,
    ),
  maxLength: (max: number, value, at) =>
    failWhen(
      typeof value === "string" && value.length > max,
      at,
      `must have at most ${max} characters`,
    ),
  minimum: (min: number, value, at) =>
    failWhen(typeof value === "number" && value < min, at, `must be at least ${min}`),
  exclusiveMinimum: (min: number, value, at) =>
    failWhen(typeof value === "number" && value <= min, at, `must be greater than ${min}`),
  maximum: (max: number, value, at) =>
    failWhen(typeof value === "number" && value > max, at, `must be at most ${max}`),
  minItems: (min: number, value, at) =>
    failWhen(Array.isArray(value) && value.length < min, at, `must have at least ${min} items`),
  maxItems: (max: number, value, at) =>
    failWhen(Array.isArray(value) && value.length > max, at, `must have at most ${max} items`),
  uniqueItems: (unique: boolean, value, at) =>
    failWhen(
      unique &&
        Array.isArray(value) &&
        new Set(value.map((item) => JSON.stringify(item))).size < value.length,
      at,
      "must not repeat an item",
    ),
  items: (schema: Schema, value, at) =>
    Array.isArray(value)
      ? value.flatMap((item, index) => validate(item, schema, descend(at, index)))
      : [],
  required: (names: readonly string[], value, at) =>
    isPlainObject(value)
      ? names.flatMap((name) =>
          failWhen(!Object.hasOwn(value, name), descend(at, name), "is required"),
        )
      : [],
  minProperties: (min: number, value, at) =>
    failWhen(
      isPlainObject(value) && Object.keys(value).length < min,
      at,
      `must have at least ${min} keys`,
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
  additionalProperties: (schema: Schema, value, at) =>
    isPlainObject(value)
      ? Object.keys(value)
          .filter((name) => !isDeclaredKey(at.schema, name))
          .flatMap((name) => {
            const violations = validate(value[name], schema, descend(at, name));
            return typeof schema === "boolean" ? violations.map(asUnknownKey) : violations;
          })
      : [],
  oneOf: (schemas: readonly Schema[], value, at) =>
    failWhen(
      schemas.filter((schema) => validate(value, schema, at).length === 0).length !== 1,
      at,
      "must match exactly one of the forms that the schema allows",
    ),
  not: (schema: Schema, value, at) =>
    failWhen(validate(value, schema, at).length === 0, at, "has a form the schema forbids"),
  if: (schema: Schema, value, at) =>
    validate(value, schema, at).length === 0 && isPlainObject(at.schema.then)
      ? validate(value, at.schema.then, at)
      : [],
};

function validate(
  value: unknown,
  schema: Schema,
  at: Omit<Location, "schema">,
): readonly SchemaViolation[] {
  if (typeof schema === "boolean") {
    return failWhen(!schema, at, "is not allowed here");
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
