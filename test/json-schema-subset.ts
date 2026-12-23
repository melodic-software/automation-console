import { isDeepStrictEqual } from "node:util";

type Json = Readonly<Record<string, unknown>>;
type Keyword = (expected: never, value: unknown, at: Location) => readonly string[];

interface Location {
  readonly root: Json;
  readonly schema: Json;
  readonly path: string;
}

const ANNOTATIONS = new Set(["$schema", "$id", "$defs", "title", "description", "then"]);
const RFC3339_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/u;
const FORMATS: Readonly<Record<string, (value: string) => boolean>> = {
  "date-time": (value) => RFC3339_RE.test(value) && !Number.isNaN(Date.parse(value)),
  uri: (value) => URL.canParse(value),
};

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function hasType(value: unknown, type: string): boolean {
  if (type === "null") return value === null;
  if (type === "array") return Array.isArray(value);
  if (type === "object") return isObject(value);
  if (type === "integer") return Number.isInteger(value);
  return typeof value === type;
}

const failWhen = (failed: boolean, { path }: Location, rule: string): readonly string[] =>
  failed ? [`${path}: ${rule}`] : [];

function resolveRef(root: Json, ref: string): Json {
  const target = ref
    .replace(/^#\//u, "")
    .split("/")
    .reduce<unknown>((node, key) => (isObject(node) ? node[key] : undefined), root);
  if (!isObject(target)) throw new Error(`unresolved schema reference ${ref}`);
  return target;
}

const KEYWORDS: Readonly<Record<string, Keyword>> = {
  $ref: (ref: string, value, at) => validate(value, resolveRef(at.root, ref), at),
  type: (type: string | readonly string[], value, at) =>
    failWhen(![type].flat().some((name) => hasType(value, name)), at, `type ${String(type)}`),
  const: (expected: unknown, value, at) =>
    failWhen(!isDeepStrictEqual(value, expected), at, `const ${String(expected)}`),
  enum: (allowed: readonly unknown[], value, at) =>
    failWhen(!allowed.includes(value), at, `enum ${allowed.join("|")}`),
  pattern: (pattern: string, value, at) =>
    failWhen(
      typeof value === "string" && !new RegExp(pattern, "u").test(value),
      at,
      `pattern ${pattern}`,
    ),
  format: (format: string, value, at) => {
    const matches = FORMATS[format];
    if (!matches) throw new Error(`unsupported schema format ${format}`);
    return failWhen(typeof value === "string" && !matches(value), at, `format ${format}`);
  },
  minLength: (min: number, value, at) =>
    failWhen(typeof value === "string" && value.length < min, at, `minLength ${min}`),
  maxLength: (max: number, value, at) =>
    failWhen(typeof value === "string" && value.length > max, at, `maxLength ${max}`),
  minimum: (min: number, value, at) =>
    failWhen(typeof value === "number" && value < min, at, `minimum ${min}`),
  maximum: (max: number, value, at) =>
    failWhen(typeof value === "number" && value > max, at, `maximum ${max}`),
  maxItems: (max: number, value, at) =>
    failWhen(Array.isArray(value) && value.length > max, at, `maxItems ${max}`),
  items: (schema: Json, value, at) =>
    Array.isArray(value)
      ? value.flatMap((item, index) =>
          validate(item, schema, { ...at, path: `${at.path}[${index}]` }),
        )
      : [],
  required: (names: readonly string[], value, at) =>
    isObject(value)
      ? names.flatMap((name) => failWhen(!Object.hasOwn(value, name), at, `required ${name}`))
      : [],
  properties: (schemas: Readonly<Record<string, Json>>, value, at) =>
    isObject(value)
      ? Object.entries(schemas).flatMap(([name, schema]) =>
          Object.hasOwn(value, name)
            ? validate(value[name], schema, { ...at, path: `${at.path}.${name}` })
            : [],
        )
      : [],
  additionalProperties: (allowed: boolean, value, at) => {
    if (typeof allowed !== "boolean") throw new Error("additionalProperties must be a boolean");
    const known = isObject(at.schema.properties) ? at.schema.properties : {};
    return allowed || !isObject(value)
      ? []
      : Object.keys(value).flatMap((name) =>
          failWhen(!Object.hasOwn(known, name), at, `additional property ${name}`),
        );
  },
  not: (schema: Json, value, at) => failWhen(validate(value, schema, at).length === 0, at, "not"),
  if: (schema: Json, value, at) =>
    validate(value, schema, at).length === 0 && isObject(at.schema.then)
      ? validate(value, at.schema.then, at)
      : [],
};

function validate(value: unknown, schema: Json, at: Location): readonly string[] {
  return Object.entries(schema).flatMap(([name, expected]) => {
    if (ANNOTATIONS.has(name)) return [];
    const keyword = KEYWORDS[name];
    if (!keyword) throw new Error(`unsupported schema keyword ${name}`);
    return keyword(expected as never, value, { ...at, schema });
  });
}

export function findSchemaViolations(value: unknown, schema: Json): readonly string[] {
  return validate(value, schema, { root: schema, schema, path: "$" });
}
