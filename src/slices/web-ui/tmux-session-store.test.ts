import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createCapacityPolicy } from "../../shared/capacity-policy.ts";
import { createHarnessRegistry } from "./terminal/harnesses.ts";
import { createTmuxSessionStore } from "./terminal/tmux-session-store.ts";

test("tmux session store spawns 4+ interactive shells without 429 and excludes shells from activeLocalAgents count", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ac-shell-cap-"));
  const liveTmux = new Set<string>();
  const seenAgentCounts: number[] = [];
  try {
    const store = createTmuxSessionStore({
      socketName: `ac-shell-cap-${process.pid}`,
      ledgerPath: path.join(tmpDir, "sessions.json"),
      harnessRegistry: createHarnessRegistry({ homeDir: tmpDir, isExecutable: () => true }),
      defaultCwd: tmpDir,
      capacityGuard: createCapacityPolicy({ maxConcurrentLocalAgents: 3 }),
      readCapacitySnapshot: (activeLocalAgents, cwd) => {
        seenAgentCounts.push(activeLocalAgents);
        return {
          observedAt: "2026-12-24T00:00:00Z",
          cpuCount: 8,
          loadAvg1m: 0.5,
          cpuUtilizationRatio: 0.1,
          memTotalBytes: 32 * 1024 ** 3,
          memAvailableBytes: 20 * 1024 ** 3,
          memAvailableRatio: 0.62,
          worktreesPath: cwd,
          worktreesFreeBytes: 50 * 1024 ** 3,
          tmpFreeBytes: 20 * 1024 ** 3,
          activeLocalAgents,
          source: "injected",
        };
      },
      runTmux: (_sock, args) => {
        if (args[0] === "new-session") {
          const idx = args.indexOf("-s");
          const sessName = idx >= 0 ? args[idx + 1] : undefined;
          if (sessName) liveTmux.add(sessName);
          return "";
        }
        if (args[0] === "list-panes") {
          return [...liveTmux].map((name) => `${name}\t0\t0\t\t%1\t100\t0\t${tmpDir}`).join("\n");
        }
        return "";
      },
    });

    for (let i = 1; i <= 4; i += 1) {
      const s = store.spawnSession({ harnessId: "shell", cwd: tmpDir, title: `Shell ${i}` });
      assert.equal(s.harnessId, "shell");
    }
    const agent = store.spawnSession({ harnessId: "claude", cwd: tmpDir, title: "Agent 1" });
    assert.equal(agent.harnessId, "claude");
    assert.equal(seenAgentCounts.at(-1), 0);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
