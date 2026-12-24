import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

import { createHarnessRegistry } from "./terminal/harnesses.ts";
import { createTerminalWsBridge } from "./terminal/terminal-ws-bridge.ts";
import { queryLiveTmuxPanes } from "./terminal/tmux-session-panes.ts";
import { createTmuxSessionStore } from "./terminal/tmux-session-store.ts";

const BRIDGE_ATTACHED_UNTIL_DETACH = `read -r _detach; echo '{"type":"exit","code":0}'`;
const BRIDGE_EXITS_AT_ONCE = `echo '{"type":"exit","code":0}'`;
const SETTLE_LIMIT_MS = 10_000;

async function framesAfterPaneDeath(
  t: TestContext,
  scenario: {
    readonly bridgeScript: string;
    readonly status: string;
    readonly queriesWithoutStatus: number;
    readonly exitCodeWaitMs?: number;
  },
): Promise<readonly Record<string, unknown>[]> {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ac-exit-code-"));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
  const ptyBridgePath = path.join(tmpDir, "bridge.sh");
  writeFileSync(ptyBridgePath, scenario.bridgeScript);

  let deadTmuxName = "";
  let deadQueries = 0;
  const sessionStore = createTmuxSessionStore({
    socketName: "ac-exit-code",
    ledgerPath: path.join(tmpDir, "sessions.json"),
    harnessRegistry: createHarnessRegistry({ homeDir: tmpDir }),
    defaultCwd: tmpDir,
    env: { AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED: "true" },
    runTmux: (_socket, args) => {
      if (args[0] === "capture-pane") return "last words\n";
      if (args[0] !== "list-panes" || !deadTmuxName) return "";
      deadQueries += 1;
      const status = deadQueries > scenario.queriesWithoutStatus ? scenario.status : "";
      return `${deadTmuxName}\t1\t${status}\t\t${tmpDir}\t123\t1\n`;
    },
  });
  const session = sessionStore.spawnSession({ harnessId: "shell", cwd: tmpDir });
  deadTmuxName = session.tmuxName;

  const bridge = createTerminalWsBridge({
    sessionStore,
    pythonBin: "sh",
    ptyBridgePath,
    exitCodeWaitMs: scenario.exitCodeWaitMs,
  });
  const frames: Record<string, unknown>[] = [];
  await new Promise<void>((resolve, reject) => {
    const limit = setTimeout(
      () => reject(new Error(`socket still open, frames=${JSON.stringify(frames)}`)),
      SETTLE_LIMIT_MS,
    );
    bridge.attach(
      {
        onMessage: () => undefined,
        onClose: () => undefined,
        sendText: () => true,
        sendJson: (frame) => {
          frames.push(frame as Record<string, unknown>);
          return true;
        },
        close: () => {
          clearTimeout(limit);
          resolve();
        },
      },
      session.id,
      80,
      24,
    );
  });
  return frames.filter((frame) => frame.type !== "ready");
}

for (const [bridgeState, bridgeScript] of [
  ["the bridge is still attached", BRIDGE_ATTACHED_UNTIL_DETACH],
  ["the bridge has exited", BRIDGE_EXITS_AT_ONCE],
] as const) {
  test(`a status that tmux reports late reaches the state frame when ${bridgeState}`, async (t) => {
    const frames = await framesAfterPaneDeath(t, {
      bridgeScript,
      status: "2",
      queriesWithoutStatus: 3,
    });
    assert.equal(frames.length, 1, JSON.stringify(frames));
    assert.equal(frames[0]?.state, "exited");
    assert.equal(frames[0]?.exitCode, 2);
    assert.equal(frames[0]?.lastErrorOutput, "last words");
  });

  test(`a status that never arrives is reported as unknown, not as 0, when ${bridgeState}`, async (t) => {
    const frames = await framesAfterPaneDeath(t, {
      bridgeScript,
      status: "",
      queriesWithoutStatus: 0,
      exitCodeWaitMs: 300,
    });
    assert.equal(frames.length, 1, JSON.stringify(frames));
    assert.equal(frames[0]?.state, "exited");
    assert.equal(frames[0]?.exitCode, null);
    assert.equal(Object.values(frames[0] ?? {}).includes(0), false, JSON.stringify(frames[0]));
  });
}

test("a late status 0 leaves no error output behind", async (t) => {
  const frames = await framesAfterPaneDeath(t, {
    bridgeScript: BRIDGE_ATTACHED_UNTIL_DETACH,
    status: "0",
    queriesWithoutStatus: 3,
  });
  assert.equal(frames[0]?.exitCode, 0);
  assert.equal(frames[0]?.lastErrorOutput, "");
});

for (const [source, answeringCommand, answer] of [
  ["tmux after it has reaped the child", "run-shell", "2\t\n"],
  ["the text tmux printed in the pane", "capture-pane", "Pane is dead (status 2, now)\n"],
] as const) {
  test(`a lost status is recovered from ${source}, for that pane and not for another window`, () => {
    const panes = queryLiveTmuxPanes((_socket, args) => {
      if (args[0] === "list-panes") {
        return "ac_dead\t1\t\t\t/tmp\t123\t0\t%1\nac_dead\t1\t0\t\t/tmp\t124\t0\t%2\n";
      }
      if (args[0] !== answeringCommand) return "";
      return args[args.indexOf("-t") + 1] === "%1" ? answer : answer.replace("2", "0");
    }, "ac-exit-code");
    assert.equal(panes.get("ac_dead")?.exitCode, 2);
  });
}
