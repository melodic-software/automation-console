import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { findDrift, readTextFiles, replaceFiles } from "../scripts/sync-schemas.ts";

test("findDrift names changed, missing and extra files, and replaceFiles clears all three", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "sync-schemas-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  replaceFiles(
    dir,
    new Map([
      ["same.json", "1"],
      ["changed.json", "1"],
    ]),
  );
  writeFileSync(path.join(dir, "extra.json"), "1");

  const upstream = new Map([
    ["same.json", "1"],
    ["changed.json", "2"],
    ["nested/missing.js", "3"],
  ]);
  assert.deepEqual(findDrift(dir, upstream), ["changed.json", "extra.json", "nested/missing.js"]);

  replaceFiles(dir, upstream);
  assert.deepEqual(findDrift(dir, upstream), []);
  assert.deepEqual(readTextFiles(dir), upstream);
});
