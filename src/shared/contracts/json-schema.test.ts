import assert from "node:assert/strict";
import { test } from "node:test";

import { findSchemaViolations, type SchemaViolation } from "./json-schema.ts";

test("each keyword accepts a valid value and reports an invalid one once, with a fix", () => {
  const cases: readonly (readonly [
    schema: Readonly<Record<string, unknown>>,
    valid: unknown,
    invalid: unknown,
    kind?: SchemaViolation["kind"],
  ])[] = [
    [{ type: "integer" }, 3, "3"],
    [{ type: ["string", "null"] }, null, [1]],
    [{ const: 1 }, 1, 2],
    [{ enum: ["auto", "off"] }, "auto", "loud", "unlisted-value"],
    [{ pattern: "^b" }, "b", "a"],
    [{ format: "date-time" }, "2026-01-31T09:30:00Z", "today"],
    [{ format: "uri" }, "https://example.com", "home"],
    [{ minLength: 2 }, "ab", "a"],
    [{ maxLength: 2 }, "ab", "abc"],
    [{ minimum: 1 }, 1, 0],
    [{ exclusiveMinimum: 0 }, 1, 0],
    [{ maximum: 50 }, 50, 99],
    [{ minItems: 1 }, ["a"], []],
    [{ maxItems: 1 }, [1], [1, 2]],
    [{ uniqueItems: true }, ["a", "b"], ["a", "a"]],
    [{ required: ["a"] }, { a: 1 }, {}],
    [{ minProperties: 1 }, { a: 1 }, {}],
    [{ properties: { gone: false } }, {}, { gone: 1 }],
    [{ propertyNames: { pattern: "^a" } }, { ab: 1 }, { b: 1 }],
    [{ additionalProperties: false }, {}, { a: 1 }, "unknown-key"],
    [{ additionalProperties: { type: "boolean" } }, { any: true }, { any: 1 }],
    [
      { patternProperties: { "^x-": {} }, additionalProperties: false },
      { "x-a": 1 },
      { y: 1 },
      "unknown-key",
    ],
    [{ dependentSchemas: { a: { required: ["b"] } } }, { c: 1 }, { a: 1 }],
    [{ oneOf: [{ type: "string" }, { type: "integer" }] }, 1, true],
    [{ oneOf: [{ type: "number" }, { type: "integer" }] }, 1.5, 1],
    [{ not: { type: "string" } }, 1, "a"],
  ];
  for (const [schema, valid, invalid, kind = "broken-rule"] of cases) {
    const label = JSON.stringify(schema);
    assert.deepEqual(findSchemaViolations(valid, schema), [], label);
    const violations = findSchemaViolations(invalid, schema);
    assert.deepEqual(
      violations.map((violation) => violation.kind),
      [kind],
      label,
    );
    assert.match(violations[0]?.message ?? "", /\. Fix: .+\. Not a fix: /u, label);
  }
});

test("a broken pattern is explained by known words, then the description, then the pattern", () => {
  for (const [schema, value, expected] of [
    [
      { pattern: "\\S", description: "Why it is so." },
      " ",
      "text with at least one character that is not a space",
    ],
    [{ pattern: "^b", description: "The word b.c." }, "a", "the word b.c"],
    [{ pattern: "^b" }, "a", "text that the schema pattern ^b accepts"],
  ] as const) {
    const [violation] = findSchemaViolations(
      { setting: value },
      { properties: { setting: schema } },
    );
    assert.ok(violation?.message.startsWith(`Expected ${expected}, found "${value}".`));
  }
});

test("a value that stands in place of the whole file is hidden, because it may be a secret", () => {
  const [violation, ...others] = findSchemaViolations("pasted-value", { type: "object" });
  assert.deepEqual(others, []);
  assert.match(violation?.message ?? "", /a value that is hidden because it may be a secret/u);
  assert.doesNotMatch(violation?.message ?? "", /pasted-value/u);
});

for (const keyword of ["$comment", "deprecated", "examples", "readOnly", "writeOnly"]) {
  test(`the standard annotation ${keyword} describes a value and never refuses it`, () => {
    assert.deepEqual(findSchemaViolations("x", { type: "string", [keyword]: true }), []);
  });
}
