import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  checkMirrors,
  findDrift,
  main,
  readTextFiles,
  replaceFiles,
} from "../scripts/sync-schemas.ts";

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

test("checkMirrors fails on drift, names the file and the fix, and passes once they match", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "sync-schemas-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const upstream = new Map([["a.json", "1"]]);
  const mirrors = [{ target: "copy", repository: "standards", upstream }];
  const stderr = t.mock.method(process.stderr, "write", () => true);

  assert.equal(checkMirrors(root, mirrors), 1);
  const [message] = stderr.mock.calls[0]?.arguments ?? [];
  assert.match(
    String(message),
    /^copy\/a\.json: differs from the standards checkout\nFix: .*schemas:sync.*--standards.*\nNot a fix: /u,
  );

  replaceFiles(path.join(root, "copy"), upstream);
  assert.equal(checkMirrors(root, mirrors), 0);
});

test("a --standards checkout without the vocabulary fails and names both possible fixes", (t) => {
  const checkout = mkdtempSync(path.join(tmpdir(), "sync-schemas-"));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));
  replaceFiles(
    checkout,
    new Map([
      ["schemas/v1/a.json", "1"],
      ["packages/automation-core/src/a.ts", ""],
    ]),
  );
  const stderr = t.mock.method(process.stderr, "write", () => true);

  assert.equal(main(["--check", "--source", checkout, "--standards", checkout]), 2);
  const [message] = stderr.mock.calls[0]?.arguments ?? [];
  assert.match(
    String(message),
    /has no components\/.*vocabulary\.json\.\nFix: pass --standards .* moved there: .*\nNot a fix: /u,
  );
});

test("a wrong command line fails with the reason and the usage", (t) => {
  const stderr = t.mock.method(process.stderr, "write", () => true);
  for (const [argv, reason] of [
    [["--check"], /--source/u],
    [["--check", "--source", "."], /Pass --source, --standards/u],
    [["--check", "--sync", "--source", ".", "--standards", "."], /either --check or --sync/u],
    [["--check", "--source"], /argument missing/u],
    [["--bogus"], /--bogus/u],
    [["--check", "--source", tmpdir(), "--standards", "."], /has no schemas\/v1/u],
  ] as const) {
    assert.equal(main(argv), 2);
    const [message] = stderr.mock.calls.at(-1)?.arguments ?? [];
    assert.match(String(message), reason);
  }
});
