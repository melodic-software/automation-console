import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { writeFileAtomically } from "./atomic-file.ts";

test("a failed write reports only its own error when no temporary file is left", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-atomic-"));
  try {
    const folder = path.join(dir, "folder");
    mkdirSync(folder);
    const tmpPath = path.join(dir, "state.tmp");
    assert.throws(() => writeFileAtomically(folder, tmpPath, "body"), { syscall: "rename" });
    assert.equal(existsSync(tmpPath), false);

    const file = path.join(dir, "file");
    writeFileSync(file, "");
    const child = path.join(file, "state.json");
    assert.throws(() => writeFileAtomically(child, `${child}.tmp`, "body"), { syscall: "mkdir" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed write also names the temporary file that could not be removed", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-atomic-"));
  try {
    const tmpPath = path.join(dir, "state.tmp");
    mkdirSync(tmpPath);
    assert.throws(
      () => writeFileAtomically(path.join(dir, "state.json"), tmpPath, "body"),
      (error) => {
        assert.ok(error instanceof AggregateError);
        assert.equal(error.errors.length, 2);
        assert.match(
          error.message,
          /^EISDIR: .+; its temporary file was not removed: .+state\.tmp/u,
        );
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
