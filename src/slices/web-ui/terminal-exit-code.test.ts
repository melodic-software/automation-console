import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

import { describeSessionEnd } from "./client/terminal-workspace-helpers.js";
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
      return `${deadTmuxName}\t1\t${status}\t\t%1\t123\t1\t${tmpDir}\n`;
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
        return "ac_dead\t1\t\t\t%1\t123\t0\t/tmp\nac_dead\t1\t0\t\t%2\t124\t0\t/tmp\n";
      }
      if (args[0] !== answeringCommand) return "";
      return args[args.indexOf("-t") + 1] === "%1" ? answer : answer.replace("2", "0");
    }, "ac-exit-code");
    assert.equal(panes.get("ac_dead")?.exitCode, 2);
  });
}

for (const [character, folder] of [
  ["a line break", "/work/a\nb"],
  ["a tab", "/work/a\tb"],
] as const) {
  test(`a session in a folder with ${character} in its name keeps its pane data`, () => {
    const tmuxValues: Record<string, string> = {
      pane_dead: "0",
      pane_current_path: folder,
      pane_pid: "123",
      session_attached: "1",
      pane_id: "%7",
    };
    const panes = queryLiveTmuxPanes((_socket, args) => {
      const format = args[args.indexOf("-F") + 1] ?? "";
      return ["ac_live", "ac_next"]
        .map((name) => ({ ...tmuxValues, session_name: name }) as Record<string, string>)
        .map((pane) => format.replace(/#\{(\w+)\}/gu, (_match, name) => pane[name] ?? ""))
        .map((record) => `${record}\n`)
        .join("");
    }, "ac-exit-code");
    assert.deepEqual([...panes.keys()], ["ac_live", "ac_next"]);
    assert.equal(panes.get("ac_live")?.currentPath, folder);
    assert.equal(panes.get("ac_next")?.currentPath, folder);
    assert.equal(panes.get("ac_live")?.paneId, "%7");
    assert.equal(panes.get("ac_live")?.panePid, 123);
    assert.equal(panes.get("ac_live")?.attachedClients, 1);
  });
}

async function sessionAfterPaneDeath(t: TestContext, status: string) {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-dead-pane-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let deadTmuxName = "";
  const store = createTmuxSessionStore({
    socketName: "ac-dead-pane",
    ledgerPath: path.join(root, "sessions.json"),
    harnessRegistry: createHarnessRegistry({ homeDir: root }),
    defaultCwd: root,
    env: { AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED: "true" },
    runTmux: (_socket, args) => {
      if (args[0] === "capture-pane") {
        return args[args.indexOf("-t") + 1] === "%1" ? "dead pane\n" : "other window\n";
      }
      if (args[0] !== "list-panes" || !deadTmuxName) return "";
      return `${deadTmuxName}\t1\t${status}\t\t%1\t123\t0\t${root}\n${deadTmuxName}\t0\t\t\t%2\t124\t0\t${root}\n`;
    },
  });
  const session = store.spawnSession({ harnessId: "shell", cwd: root });
  deadTmuxName = session.tmuxName;
  const listed = await store.list();
  assert.ok(listed.ok);
  return { store, managed: store.getSession(session.id), summary: listed.value[0] };
}

test("the output of a dead pane is read from that pane and not from another window", async (t) => {
  const { managed } = await sessionAfterPaneDeath(t, "2");
  assert.equal(managed?.lastSnapshot, "dead pane");
  assert.equal(managed?.lastErrorOutput, "dead pane");
});

test("parking an exited session keeps the output of its dead pane", async (t) => {
  const { store, managed } = await sessionAfterPaneDeath(t, "2");
  assert.equal(store.parkSession(managed?.id ?? "")?.lastSnapshot, "dead pane");
});

for (const [status, exitCode, state] of [
  ["0", 0, "stopped"],
  ["2", 2, "failed"],
  ["", null, "failed"],
] as const) {
  test(`an exited session with exit code ${exitCode} is listed as ${state}`, async (t) => {
    const { summary } = await sessionAfterPaneDeath(t, status);
    assert.equal(summary?.exitCode, exitCode);
    assert.equal(summary?.state, state);
  });
}

test("the banner of an exited session says when the exit code is unknown", () => {
  const exited = { type: "state", state: "exited", lastErrorOutput: "last words" };
  assert.match(
    describeSessionEnd({ ...exited, exitCode: null }),
    /exit code is unknown.+last words/u,
  );
  assert.match(
    describeSessionEnd({ ...exited, exitCode: null, lastErrorOutput: "" }),
    /exit code is unknown/u,
  );
  assert.equal(describeSessionEnd({ ...exited, exitCode: 2 }), "last words");
  assert.equal(describeSessionEnd({ ...exited, exitCode: 0 }), "");
  assert.equal(describeSessionEnd({ type: "state", state: "detached", exitCode: null }), "");
  assert.equal(describeSessionEnd({ type: "error", message: "refused" }), "refused");
});
