import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { loadConfig } from "#automation-config/configuration";

import { isPlainObject } from "../guards.ts";
import {
  AUTOMATION_SCHEMA_FILES,
  ConfigValidationError,
  DEFAULT_CONFIG_PATH,
  loadAutomationConfig,
} from "./automation-config.ts";
import { findSchemaViolations, isSupportedKeyword } from "./json-schema.ts";

const PKG_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "dependentSchemas", "$defs"]);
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
  assert.equal(resolved.stages["merge-risk"]?.semanticClassifier?.enabled, true);
  assert.equal(resolved.stages["merge-risk"]?.semanticClassifier?.mode, "enforcing");
  assert.equal(resolved.stages["spec-verify"]?.enabled, true);
  assert.equal(resolved.stages["spec-verify"]?.mode, "advisory");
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

function readRejections(run: () => unknown): string[] {
  try {
    run();
    return [];
  } catch (error) {
    assert.ok(error instanceof ConfigValidationError);
    return error.rejections.map(({ path: at, message }) => `${at}: ${message}`);
  }
}

test("loadAutomationConfig reports a broken setting in the words of the shared loader", () => {
  const knip = (value: unknown) => ({ checks: { staticAnalysis: { tools: { knip: value } } } });
  for (const [at, config] of [
    ["checks", { checks: null }],
    ["checks.codeql.minRateLimitRemaining", { checks: { codeql: { minRateLimitRemaining: "5" } } }],
    ["checks.affectedTestCommand", { checks: { affectedTestCommand: " " } }],
    ["compute.agentRunner", { compute: { agentRunner: "A B" } }],
    ["pipeline.stageOrder[1]", { pipeline: { stageOrder: ["checks", "checks"] } }],
    ["checks.runChecks.typos.reason", { checks: { runChecks: { typos: OFF_WITHOUT_LINK } } }],
    ["checks.staticAnalysis.tools.knip.reason", knip({ ...OFF, enabled: true })],
    ["checks.staticAnalysis.tools.knip.exclude", knip({ exclude: [{ glob: " ", reason: "a" }] })],
  ] as const) {
    const raw = { schemaVersion: 1, ...config };
    const reported = readRejections(() => loadAutomationConfig(raw));
    assert.deepEqual(
      reported,
      readRejections(() => loadConfig({ raw, sourcePath: DEFAULT_CONFIG_PATH })),
    );
    assert.deepEqual(
      reported.map((line) => line.split(": ", 1)[0]),
      [at],
    );
  }
});

test("loadAutomationConfig states a fix where the shared loader names none", () => {
  const rewrite = (at: string, expected: string, found: string): string =>
    `${at}: Expected ${expected}, found ${found}. Fix: write it in that form. Not a fix: deleting it, or loosening the schema`;
  const server = { name: "a", transport: "stdio", envSecretRefs: ["pasted-value", "A", "A"] };
  for (const [config, expected] of [
    [
      { reviewers: { trustedBots: ["my_bot", "A", "A"] } },
      [
        'reviewers.trustedBots[2]: "A" is already in the list. Fix: delete one of the two. Not a fix: another spelling of the same item',
        rewrite(
          "reviewers.trustedBots[0]",
          "the login of a bot, such as renovate or renovate[bot]",
          '"my_bot"',
        ),
      ],
    ],
    [
      { execution: { mcpServers: [server] } },
      [
        "execution.mcpServers[0].envSecretRefs[2]: a value that is hidden because it may be a secret is already in the list. Fix: delete one of the two. Not a fix: another spelling of the same item",
        rewrite(
          "execution.mcpServers[0].envSecretRefs[0]",
          "the name of a secret in capital letters, such as API_TOKEN",
          "a value that is hidden because it may be a secret",
        ),
      ],
    ],
  ] as const) {
    assert.deepEqual(
      readRejections(() => loadAutomationConfig({ schemaVersion: 1, ...config })),
      expected,
    );
  }
});

test("loadAutomationConfig never repeats a value that was put where a secret name belongs", () => {
  const pasted = "pasted-value";
  for (const envSecretRefs of [pasted, [pasted], [pasted, pasted]]) {
    for (const server of [{ name: "a", transport: "stdio" }, { transport: "http" }, {}]) {
      const execution = { mcpServers: [{ ...server, envSecretRefs }] };
      const reported = readRejections(() => loadAutomationConfig({ schemaVersion: 1, execution }));
      assert.notDeepEqual(reported, []);
      assert.doesNotMatch(reported.join(), new RegExp(pasted, "u"));
    }
  }
});

test("loadAutomationConfig never repeats a value from a place that may hold a secret", () => {
  const pasted = "pasted-value";
  const hidden = "found a value that is hidden because it may be a secret. Fix: ";
  const inServer = (setting: object) => ({ execution: { mcpServers: [setting] } });
  for (const [at, config] of [
    ["secrets", { secrets: pasted }],
    ["secrets.provider", { secrets: { provider: pasted } }],
    ["secrets.credentialModes", { secrets: { credentialModes: pasted } }],
    ["secrets.credentialModes.openai", { secrets: { credentialModes: { openai: pasted } } }],
    ["secrets.command", { secrets: { command: pasted } }],
    ["secrets.envMapping", { secrets: { envMapping: pasted } }],
    ["execution.mcpServers[0].url", inServer({ name: "a", transport: "http", url: pasted })],
    ["execution.mcpServers[0].url", inServer({ transport: "http", url: pasted })],
    ["execution.mcpServers[0].args", inServer({ name: "a", transport: "pipe", args: pasted })],
  ] as const) {
    const reported = readRejections(() => loadAutomationConfig({ schemaVersion: 1, ...config }));
    const line = reported.find((text) => text.startsWith(`${at}: `));
    assert.ok(line?.includes(hidden), `${at}: ${reported.join()}`);
    assert.doesNotMatch(reported.join(), new RegExp(pasted, "u"));
  }
});

test("loadAutomationConfig words the ratchet rules that the shared loader does not judge", () => {
  const ratchets = { maxParams: 0, maxWorkflowInputsByFile: { "a.yml": 3 } };
  assert.deepEqual(
    readRejections(() => loadAutomationConfig({ schemaVersion: 1, checks: { ratchets } })),
    [
      "checks.ratchets.maxParams: Expected a number of 1 or more, found 0. Fix: write it in that form. Not a fix: deleting it, or loosening the schema",
      'checks.ratchets.maxWorkflowInputsByFile.a.yml: Expected the path of a workflow file, such as .github/workflows/release.yml, found "a.yml". Fix: write it in that form. Not a fix: deleting it, or loosening the schema',
    ],
  );
});

const LINK = "https://example.invalid/evidence";
const OFF = { enabled: false, reason: `outside-limit: another step runs it: ${LINK}` };
const OFF_WITHOUT_LINK = { ...OFF, reason: "outside-limit: no link" };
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
      OFF_WITHOUT_LINK,
    ].flatMap((value) => [asCheck(value), asTool(value)]),
  ]) {
    assert.throws(
      () => loadAutomationConfig(config),
      ConfigValidationError,
      JSON.stringify(config),
    );
  }
});

test("loadAutomationConfig reads an exclusion of one rule and the exclusions of psscriptanalyzer", () => {
  const tools = {
    ruff: {
      exclude: [
        { glob: "tests/**", rule: "S101", reason: `false-positive: pytest needs assert: ${LINK}` },
      ],
    },
    psscriptanalyzer: { exclude: [{ glob: "vendor/**", reason: "copied from another owner" }] },
  };
  const loaded = loadAutomationConfig({ schemaVersion: 1, checks: { staticAnalysis: { tools } } });
  assert.deepEqual(loaded.checks.staticAnalysis?.tools, tools);
});

const excludeFromRuff = (entry: object) => ({
  schemaVersion: 1,
  checks: { staticAnalysis: { tools: { ruff: { exclude: [entry] } } } },
});

test("loadAutomationConfig refuses an unknown key in an exclusion instead of leaving out every rule", () => {
  const reason = `false-positive: pytest needs assert: ${LINK}`;
  const raw = excludeFromRuff({ glob: "tests/**", rul: "S101", reason });
  const shared = readRejections(() => loadConfig({ raw, sourcePath: DEFAULT_CONFIG_PATH }));
  assert.match(shared.join(), /exclude\[0\]\.rul: Unknown exclude key "rul"\. Fix: /u);
  assert.deepEqual(
    readRejections(() => loadAutomationConfig(raw)),
    shared.map(
      (rejection) =>
        `${rejection}. If ci-workflows already accepts this key, keep it. Update the ci-workflows commit in shared-files.json and run node shared-files.mjs`,
    ),
  );
});

test("loadAutomationConfig asks for a category and a link only when an exclusion names a rule", () => {
  const entry = { glob: "tests/**", reason: "generated" };
  loadAutomationConfig(excludeFromRuff(entry));
  const raw = excludeFromRuff({ ...entry, rule: "S101" });
  const reported = readRejections(() => loadAutomationConfig(raw));
  assert.deepEqual(
    reported,
    readRejections(() => loadConfig({ raw, sourcePath: DEFAULT_CONFIG_PATH })),
  );
  assert.match(reported.join(), /exclude\[0\]\.reason: Expected "<category>: <why>: <link/u);
});

test("the validator can judge every rule and reference in the shared automation schemas", () => {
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
    [{ dependentSchemas: { a: { required: ["b"] } } }, { c: 1 }, { a: 1 }],
    [{ patternProperties: { "^x-": {} }, additionalProperties: false }, { "x-a": 1 }, { y: 1 }],
  ] as const) {
    const label = JSON.stringify(schema);
    assert.deepEqual(findSchemaViolations(valid, schema), [], label);
    assert.equal(findSchemaViolations(invalid, schema).length, 1, label);
  }
});
