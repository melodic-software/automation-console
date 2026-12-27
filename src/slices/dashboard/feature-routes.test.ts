import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";

import { HUB_REGISTRY } from "./index.ts";
import { HUB_SUB_TABS, parseQuery, rawTarget } from "./query.ts";

const manifest = findPackageJSON("./index.ts", import.meta.url);
assert.ok(manifest, "Locate the dashboard package");
const rootDir = dirname(manifest);
const map = readFileSync(join(rootDir, "FEATURES.md"), "utf8");
const registry = readFileSync(join(rootDir, "features/README.md"), "utf8");
const tabs = HUB_SUB_TABS.system.map(({ label }) => label);

function codeSpans(text: string) {
  return Array.from(text.matchAll(/`([^`]+)`/gu), (match) => match[1]);
}

test("FEATURES.md lists the live hubs and System sections on the root route", () => {
  const root = map.split("\n").find((row) => row.startsWith("| `/` |"));
  assert.ok(root, "Restore the / route in FEATURES.md");
  assert.deepEqual(codeSpans(root.split("|")[3] ?? ""), [
    ...HUB_REGISTRY.map(({ label }) => label),
    ...tabs,
  ]);
});

test("features/README.md pairs each hub with its canonical route and lists System tabs", () => {
  const query = parseQuery(new URLSearchParams());
  for (const { id, label } of HUB_REGISTRY) {
    const row = registry.split("\n").find((line) => line.startsWith(`| **${label}** |`));
    assert.ok(row, `Update the ${label} row in features/README.md`);
    assert.equal(codeSpans(row.split("|")[2] ?? "")[0], rawTarget(query, id), label);
    if (id === "system") assert.deepEqual(codeSpans(row.split("|")[3] ?? ""), tabs);
  }
});
