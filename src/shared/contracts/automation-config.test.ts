import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { isPlainObject } from "../guards.ts";
import {
  AUTOMATION_SCHEMA_FILES,
  ConfigValidationError,
  DEFAULT_CONFIG_PATH,
  loadAutomationConfig,
} from "./automation-config.ts";
import { findSchemaViolations, isSupportedKeyword } from "./json-schema.ts";

const PKG_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "$defs"]);
const LITERALS = new Set(["const", "default", "enum", "required"]);

function listRules(schema: unknown): (readonly [keyword: string, expected: unknown])[] {
  if (Array.isArray(schema)) return schema.flatMap(listRules);
  if (!isPlainObject(schema)) return [];
  return Object.entries(schema).flatMap(([keyword, expected]) => {
    if (LITERALS.has(keyword)) return [[keyword, expected] as const];
    const nested =
      SCHEMA_MAPS.has(keyword) && isPlainObject(expected) ? Object.values(expected) : expected;
    return [[keyword, expected] as const, ...listRules(nested)];
  });
}

test("loadAutomationConfig resolves this repository's automation.json", () => {
  const raw = JSON.parse(readFileSync(path.join(PKG_ROOT, DEFAULT_CONFIG_PATH), "utf8")) as {
    readonly checks: { readonly languages: readonly string[] };
  };
  const resolved = loadAutomationConfig(raw);
  assert.equal(resolved.stages["code-review"]?.enabled, true);
  assert.deepEqual(resolved.checks.languages, raw.checks.languages);
  assert.equal(resolved.policy.path, "automation.json");
});

test("loadAutomationConfig names every broken schema rule and leaves its input unchanged", () => {
  assert.throws(
    () =>
      loadAutomationConfig({ checks: { ratchets: { maxParams: 0, futureRatchet: 1 } }, new: 1 }),
    (error) => {
      assert.ok(error instanceof ConfigValidationError);
      assert.deepEqual(
        error.rejections.map(({ path: at, code }) => [at, code]),
        [
          ["new", "unknown-key"],
          ["schemaVersion", "broken-rule"],
          ["checks.ratchets.maxParams", "broken-rule"],
        ],
      );
      return true;
    },
  );

  const newer = { schemaVersion: 1, checks: { ratchets: { futureRatchet: "error" } } };
  loadAutomationConfig(newer);
  assert.deepEqual(newer.checks.ratchets, { futureRatchet: "error" });
});

test("loadAutomationConfig leaves the built-in prototype alone when a config names __proto__", () => {
  const builtIns = Object.getOwnPropertyNames(Object.prototype);
  const hostile = '{"__proto__":{"toLocaleString":1,"isPrototypeOf":{"valueOf":1}}}';
  for (const config of [`"stages":${hostile}`, `"execution":{"stages":${hostile}}`]) {
    const raw = JSON.parse(`{"schemaVersion":1,${config}}`) as unknown;
    assert.equal(loadAutomationConfig(raw).schemaVersion, 1);
    assert.deepEqual(Object.getOwnPropertyNames(Object.prototype), builtIns);
  }
});

test("loadAutomationConfig reads checks.tools as a list and rejects a map of booleans", () => {
  const listed = loadAutomationConfig({ schemaVersion: 1, checks: { tools: ["biome"] } });
  assert.deepEqual(listed.checks.tools, ["biome"]);

  assert.throws(
    () => loadAutomationConfig({ schemaVersion: 1, checks: { tools: { biome: true } } }),
    (error) => {
      assert.ok(error instanceof ConfigValidationError);
      assert.deepEqual(
        error.rejections.map(({ path: at, code }) => [at, code]),
        [["checks.tools", "broken-rule"]],
      );
      return true;
    },
  );
});

const LINK = "https://example.invalid/evidence";
const OFF = { enabled: false, reason: `outside-limit: another step runs it: ${LINK}` };
const asCheck = (value: unknown) => ({
  schemaVersion: 1,
  checks: { runChecks: { typos: value } },
});
const asTool = (value: unknown) => ({
  schemaVersion: 1,
  checks: { staticAnalysis: { tools: { knip: value } } },
});

test("loadAutomationConfig reads a check that is off with and without a reason", () => {
  for (const value of [false, OFF]) {
    assert.equal(loadAutomationConfig(asCheck(value)).checks.runChecks?.typos, false);
  }
  for (const value of [{ enabled: false }, OFF]) {
    assert.deepEqual(loadAutomationConfig(asTool(value)).checks.staticAnalysis?.tools?.knip, value);
  }
});

test("loadAutomationConfig rejects a check that is off in any other form", () => {
  for (const config of [
    asCheck("false"),
    asCheck({ enabled: false }),
    ...[
      { ...OFF, enabled: true },
      { reason: OFF.reason },
      { ...OFF, reason: `too-slow: it takes long: ${LINK}` },
      { ...OFF, reason: "outside-limit: no link" },
    ].flatMap((value) => [asCheck(value), asTool(value)]),
  ]) {
    assert.throws(
      () => loadAutomationConfig(config),
      ConfigValidationError,
      JSON.stringify(config),
    );
  }
});

test("the validator can judge every rule and reference in the vendored automation schemas", () => {
  const rules = Object.values(AUTOMATION_SCHEMA_FILES).flatMap(listRules);
  const files = new Set<unknown>(Object.keys(AUTOMATION_SCHEMA_FILES));
  const beyondReach = rules.filter(
    ([keyword, expected]) =>
      !isSupportedKeyword(keyword) ||
      (keyword === "$ref" && !String(expected).startsWith("#/") && !files.has(expected)),
  );
  assert.deepEqual(beyondReach, []);
});

test("findSchemaViolations judges each keyword by its own rule", () => {
  for (const [schema, valid, invalid] of [
    [{ oneOf: [{ type: "string" }, { type: "integer" }] }, 1, true],
    [{ oneOf: [{ type: "number" }, { type: "integer" }] }, 1.5, 1],
    [{ uniqueItems: true }, ["a", "b"], ["a", "a"]],
    [{ minItems: 1 }, ["a"], []],
    [{ exclusiveMinimum: 0 }, 1, 0],
    [{ properties: { gone: false } }, {}, { gone: 1 }],
    [{ additionalProperties: { type: "boolean" } }, { any: true }, { any: 1 }],
    [{ propertyNames: { pattern: "^a" } }, { ab: 1 }, { b: 1 }],
    [{ minProperties: 1 }, { a: 1 }, {}],
    [{ patternProperties: { "^x-": {} }, additionalProperties: false }, { "x-a": 1 }, { y: 1 }],
  ] as const) {
    const label = JSON.stringify(schema);
    assert.deepEqual(findSchemaViolations(valid, schema), [], label);
    assert.equal(findSchemaViolations(invalid, schema).length, 1, label);
  }
});
