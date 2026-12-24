import assert from "node:assert/strict";
import { test } from "node:test";

import { findSchemaViolations } from "./json-schema.ts";

const NOT_A_FIX = "Not a fix: deleting it, or loosening the schema";
const rewrite = (expected: string, found: string): string =>
  `Expected ${expected}, found ${found}. Fix: write it in that form. ${NOT_A_FIX}`;

for (const [schema, value, message] of [
  [{ type: "integer" }, "3", rewrite("a whole number", '"3"')],
  [{ type: ["string", "null"] }, [1], rewrite("text or null", "a list with 1 item(s)")],
  [{ const: 1 }, 2, rewrite("1", "2")],
  [{ enum: ["auto", "off"] }, "loud", rewrite("one of auto, off", '"loud"')],
  [{ pattern: "\\S" }, " ", rewrite("text with at least one character that is not a space", '" "')],
  [
    { pattern: "\\S", description: "Why it is so." },
    " ",
    rewrite("text with at least one character that is not a space", '" "'),
  ],
  [{ pattern: "^b" }, "a", rewrite("text that the schema pattern ^b accepts", '"a"')],
  [{ pattern: "^b", description: "a word with b" }, "a", rewrite("a word with b", '"a"')],
  [{ pattern: "^b", description: "The word b.c." }, "a", rewrite("the word b.c", '"a"')],
  [
    { format: "date-time" },
    "today",
    rewrite("a date and time with its zone, such as 2026-01-31T09:30:00Z", '"today"'),
  ],
  [{ format: "uri" }, "home", rewrite("a full address, such as https://example.com", '"home"')],
  [{ minLength: 2 }, "a", rewrite("text of 2 or more characters", '"a"')],
  [{ maxLength: 2 }, "abc", rewrite("text of at most 2 characters", '"abc"')],
  [{ minimum: 1 }, 0, rewrite("a number of 1 or more", "0")],
  [{ exclusiveMinimum: 0 }, 0, rewrite("a number above 0", "0")],
  [{ maximum: 50 }, 99, rewrite("a number of at most 50", "99")],
  [{ minItems: 1 }, [], rewrite("a list of 1 or more items", "a list with 0 item(s)")],
  [{ maxItems: 1 }, [1, 2], rewrite("a list of at most 1 items", "a list with 2 item(s)")],
  [
    { uniqueItems: true },
    [1, 1],
    rewrite("a list that names each item once", "a list with 2 item(s)"),
  ],
  [{ minProperties: 1 }, {}, rewrite("an object with 1 or more keys", "an object with 0 key(s)")],
  [
    { oneOf: [{ type: "integer" }, { type: "boolean" }] },
    "a",
    rewrite('exactly one of the forms under "oneOf" in the schema', '"a"'),
  ],
  [
    { not: { type: "string" } },
    "a",
    rewrite('a form other than the one under "not" in the schema', '"a"'),
  ],
  [
    { required: ["a"] },
    {},
    "Expected a value, found nothing. Fix: add this key. Not a fix: a placeholder, or loosening the schema",
  ],
  [
    { properties: { a: false } },
    { a: 1 },
    "Expected no such key here, found 1. Fix: delete it. Not a fix: moving it elsewhere, or loosening the schema",
  ],
  [
    { additionalProperties: false },
    { a: 1 },
    "The schema has no such key. Fix: correct its spelling, or delete it. Not a fix: moving it elsewhere, or loosening the schema",
  ],
] as const) {
  test(`a value that breaks ${JSON.stringify(schema)} gets a message with its fix`, () => {
    assert.deepEqual(
      findSchemaViolations({ setting: value }, { properties: { setting: schema } }).map(
        (violation) => violation.message,
      ),
      [message],
    );
  });
}

test("a value that stands in place of the whole file is hidden, because it may be a secret", () => {
  assert.deepEqual(
    findSchemaViolations("pasted-value", { type: "object" }).map(({ message }) => message),
    [rewrite("an object", "a value that is hidden because it may be a secret")],
  );
});
