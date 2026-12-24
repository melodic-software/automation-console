import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createBuildProvenanceReader } from "./build-info.ts";
import { scrubSecrets } from "./secret-scrub.ts";

test("scrubSecrets preserves spendByCredential label maps while still redacting token secrets", () => {
  const scrubbed = scrubSecrets({
    spendByCredential: {
      CLAUDE_CODE_OAUTH_TOKEN: { costUsd: 420.5, runs: 1000, handoffs: 0 },
      FALLBACK_CLAUDE_CODE_OAUTH_TOKEN: { costUsd: 11.17, runs: 12, handoffs: 12 },
    },
    oauthToken: "ghp_superSecret1234567890",
    nested: { CLAUDE_CODE_OAUTH_TOKEN: "raw-secret-outside-spend-map" },
  });
  assert.deepEqual(scrubbed.spendByCredential.CLAUDE_CODE_OAUTH_TOKEN, {
    costUsd: 420.5,
    runs: 1000,
    handoffs: 0,
  });
  assert.deepEqual(scrubbed.spendByCredential.FALLBACK_CLAUDE_CODE_OAUTH_TOKEN, {
    costUsd: 11.17,
    runs: 12,
    handoffs: 12,
  });
  assert.equal(scrubbed.oauthToken, "[REDACTED]");
  assert.equal(scrubbed.nested.CLAUDE_CODE_OAUTH_TOKEN, "[REDACTED]");
});

test("createBuildProvenanceReader reports bootedCommit and flips stale when HEAD advances", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-build-info-"));
  try {
    mkdirSync(path.join(dir, ".git", "refs", "heads"), { recursive: true });
    writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(
      path.join(dir, ".git", "refs", "heads", "main"),
      "1111111222222233333334444444555555566666\n",
    );
    let now = 1_700_000_000_000;
    const readBuild = createBuildProvenanceReader(dir, () => now);
    const initial = readBuild();
    assert.equal(initial.bootedCommit, "1111111");
    assert.equal(initial.headCommit, "1111111");
    assert.equal(initial.stale, false);

    writeFileSync(
      path.join(dir, ".git", "refs", "heads", "main"),
      "aaaaaaa222222233333334444444555555566666\n",
    );
    now += 6_000;
    const updated = readBuild();
    assert.equal(updated.bootedCommit, "1111111");
    assert.equal(updated.headCommit, "aaaaaaa");
    assert.equal(updated.stale, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createBuildProvenanceReader resolves a linked worktree's branch from the common git dir", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-build-info-wt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const commonDir = path.join(dir, "main", ".git");
  const worktreeGitDir = path.join(commonDir, "worktrees", "wt");
  const worktree = path.join(dir, "wt");
  mkdirSync(worktreeGitDir, { recursive: true });
  mkdirSync(path.join(commonDir, "refs", "heads"), { recursive: true });
  mkdirSync(worktree);
  writeFileSync(path.join(worktree, ".git"), `gitdir: ${worktreeGitDir}\n`);
  writeFileSync(path.join(worktreeGitDir, "HEAD"), "ref: refs/heads/topic\n");
  writeFileSync(path.join(worktreeGitDir, "commondir"), "../..\n");
  writeFileSync(path.join(commonDir, "packed-refs"), `${"1".repeat(40)} refs/heads/topic\n`);
  let now = 1_700_000_000_000;
  const readBuild = createBuildProvenanceReader(worktree, () => now);
  assert.equal(readBuild().bootedCommit, "1111111");
  writeFileSync(path.join(commonDir, "refs", "heads", "topic"), `${"a".repeat(40)}\n`);
  now += 6_000;
  assert.equal(readBuild().headCommit, "aaaaaaa");
  assert.equal(readBuild().stale, true);
});
