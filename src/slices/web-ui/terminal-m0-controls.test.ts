import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createCapacityPolicy } from "../../shared/capacity-policy.ts";
import { matchRepoLocationPath } from "./client/terminal-fs-picker.js";
import { createTerminalStageManager } from "./client/terminal-stage.js";
import { buildTmuxAttachCommand } from "./client/terminal-workspace-helpers.js";
import { createClientAssetRouter } from "./client-assets.ts";
import { createHarnessRegistry } from "./terminal/harnesses.ts";
import { createTmuxSessionStore } from "./terminal/tmux-session-store.ts";

interface FakeEl {
  tagName: string;
  className: string;
  textContent: string;
  parentNode: FakeEl | null;
  children: FakeEl[];
  isConnected: boolean;
  attrs: Map<string, string>;
  appendChild(child: FakeEl): FakeEl;
  replaceChildren(...nodes: FakeEl[]): void;
  remove(): void;
  setAttribute(k: string, v: string): void;
}

function makeFakeEl(tag: string, connected = true): FakeEl {
  const el: FakeEl = {
    tagName: tag.toUpperCase(),
    className: "",
    textContent: "",
    parentNode: null,
    children: [],
    isConnected: connected,
    attrs: new Map(),
    appendChild(child) {
      if (child.parentNode) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = el;
      child.isConnected = el.isConnected;
      el.children.push(child);
      return child;
    },
    replaceChildren(...nodes) {
      for (const c of el.children) c.parentNode = null;
      el.children = [];
      for (const n of nodes) el.appendChild(n);
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
      el.isConnected = false;
    },
    setAttribute(k, v) {
      el.attrs.set(k, v);
    },
  };
  return el;
}

test("pty-bridge.py attaches tmux without -d exclusive client kick and client-assets serves new M0 modules", () => {
  const bridgePath = path.resolve(
    import.meta.dirname,
    "..",
    "..",
    "..",
    "assets",
    "terminal",
    "pty-bridge.py",
  );
  const py = readFileSync(bridgePath, "utf8");
  assert.match(py, /"attach-session"/u);
  assert.equal(py.includes('"-d"'), false);

  const router = createClientAssetRouter();
  for (const mod of [
    "/app/terminal-stage.js",
    "/app/terminal-fs-picker.js",
    "/app/terminal-toolbar.js",
  ]) {
    const res = router.resolveAsset(mod);
    assert.equal(res?.status, 200, `expected 200 for ${mod}`);
    assert.match(res?.contentType ?? "", /javascript/u);
  }
  assert.equal(
    buildTmuxAttachCommand("ac-console", "ac-sess-1"),
    "tmux -u -L ac-console attach-session -t ac-sess-1",
  );
});

test("interactive-shell bypasses maxConcurrentLocalAgents while autonomous-agent enforces it", () => {
  const policy = createCapacityPolicy({ maxConcurrentLocalAgents: 3 });
  const fullHost = {
    observedAt: "2026-12-24T00:00:00Z",
    cpuCount: 8,
    loadAvg1m: 1.0,
    cpuUtilizationRatio: 0.2,
    memTotalBytes: 32 * 1024 ** 3,
    memAvailableBytes: 16 * 1024 ** 3,
    memAvailableRatio: 0.5,
    worktreesPath: "/tmp",
    worktreesFreeBytes: 50 * 1024 ** 3,
    tmpFreeBytes: 20 * 1024 ** 3,
    activeLocalAgents: 3,
    source: "injected" as const,
  };

  const shellEval = policy.evaluateSingle(fullHost, {
    itemId: "tab-4",
    repository: "local",
    repoVisibility: "private",
    preferredLane: "local",
    sessionCategory: "interactive-shell",
  });
  assert.equal(shellEval.ok, true);
  if (shellEval.ok) assert.equal(shellEval.value.decision, "allow-local");

  const agentEval = policy.evaluateSingle(fullHost, {
    itemId: "agent-4",
    repository: "local",
    repoVisibility: "private",
    preferredLane: "local",
    sessionCategory: "autonomous-agent",
  });
  assert.equal(agentEval.ok, true);
  if (agentEval.ok) assert.equal(agentEval.value.decision, "block-capacity");
});

test("tmux session store spawns 4+ interactive shells without 429 and excludes shells from activeLocalAgents count", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ac-shell-cap-"));
  const liveTmux = new Set<string>();
  const seenAgentCounts: number[] = [];
  try {
    const store = createTmuxSessionStore({
      socketName: `ac-m0-${process.pid}`,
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

test("terminal stage manager persists live xterm and WebSocket across parkAll navigation and reload cycles", () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const body = makeFakeEl("body", true);
  Object.assign(globalThis, {
    document: { body, createElement: (tag: string) => makeFakeEl(tag, false) },
    window: {
      location: { protocol: "http:", host: "127.0.0.1:8775" },
      requestAnimationFrame: (fn: () => void) => fn(),
    },
  });
  let xtermCreates = 0;
  let wsCreates = 0;
  let wsCloses = 0;
  let xtermDisposes = 0;
  const sent: string[] = [];

  try {
    const mgr = createTerminalStageManager({
      parkingParent: body as unknown as HTMLElement,
      createXterm: () => {
        xtermCreates += 1;
        return {
          xterm: {
            cols: 120,
            rows: 36,
            options: { fontSize: 16 },
            write: () => void 0,
            onData: () => void 0,
            attachCustomKeyEventHandler: () => void 0,
            dispose: () => {
              xtermDisposes += 1;
            },
          },
          fit: { fit: () => void 0 },
        };
      },
      createWebSocket: () => {
        wsCreates += 1;
        return {
          readyState: 1,
          onmessage: null,
          onclose: null,
          send: (d: string) => sent.push(d),
          close: () => {
            wsCloses += 1;
          },
        };
      },
      createResizeObserver: () => ({ observe: () => void 0, disconnect: () => void 0 }),
    });

    const stage1 = makeFakeEl("div", true);
    const opts = {
      fontSize: 16,
      profile: null,
      csrf: "tok",
      onZoom: () => void 0,
      onFrame: () => void 0,
      onClose: () => void 0,
    };
    const first = mgr.attachOrReveal(stage1 as unknown as HTMLElement, "sess-1", opts);
    assert.equal(first.reused, false);
    assert.equal(xtermCreates, 1);
    assert.equal(wsCreates, 1);

    mgr.parkAll();
    assert.equal(wsCloses, 0);
    assert.equal(xtermDisposes, 0);
    assert.equal(mgr.isMounted("sess-1"), true);

    const stage2 = makeFakeEl("div", true);
    const second = mgr.attachOrReveal(stage2 as unknown as HTMLElement, "sess-1", opts);
    assert.equal(second.reused, true);
    assert.equal(xtermCreates, 1);
    assert.equal(wsCreates, 1);
    assert.equal(stage2.children.length, 1);
    assert.ok(sent.some((frame) => frame.includes('"type":"resize"')));

    mgr.pruneToRunning(new Set(["sess-1"]));
    assert.equal(wsCloses, 0);
    mgr.pruneToRunning(new Set());
    assert.equal(wsCloses, 1);
    assert.equal(xtermDisposes, 1);
    assert.equal(mgr.size(), 0);
  } finally {
    Object.assign(globalThis, { document: prevDoc, window: prevWin });
  }
});

test("matchRepoLocationPath prefers exact org/repo match and rejects ambiguous basename fallback", () => {
  const locs = {
    repos: [
      { name: "automation-console", path: "/workspace/other/automation-console" },
      { name: "automation-console", path: "/workspace/acme/automation-console" },
      { name: "standards", path: "/workspace/acme/standards" },
    ],
    common: [{ label: "Workspace", path: "/workspace" }],
    recent: [],
  };
  assert.equal(
    matchRepoLocationPath(locs, "acme/automation-console"),
    "/workspace/acme/automation-console",
  );
  assert.equal(matchRepoLocationPath(locs, "automation-console"), "");
  assert.equal(matchRepoLocationPath(locs, "standards"), "/workspace/acme/standards");
  assert.equal(matchRepoLocationPath(locs, "unknown/repo"), "");
});

test("openNewSessionModal filters available environments, renders harness options and initialPrompt, and submits them", async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  const prevInput = globalThis.HTMLInputElement;
  const created: Array<Record<string, unknown>> = [];
  const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
  const makeNode = (tag: string): Record<string, unknown> => {
    const listeners = new Map<string, Array<(ev: unknown) => void>>();
    const node: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      type: "",
      value: "",
      checked: false,
      disabled: false,
      hidden: false,
      className: "",
      textContent: "",
      isConnected: true,
      children: [] as Record<string, unknown>[],
      dataset: {} as Record<string, string>,
      style: {},
      appendChild(child: Record<string, unknown>) {
        (node.children as Record<string, unknown>[]).push(child);
        return child;
      },
      append(...kids: Record<string, unknown>[]) {
        for (const k of kids) (node.children as Record<string, unknown>[]).push(k);
      },
      replaceChildren(...kids: Record<string, unknown>[]) {
        node.children = [...kids];
      },
      remove: () => void 0,
      contains: () => true,
      prepend: () => void 0,
      setAttribute: () => void 0,
      removeAttribute: () => void 0,
      querySelector: () => null,
      focus: () => void 0,
      addEventListener(evt: string, fn: (ev: unknown) => void) {
        const list = listeners.get(evt) ?? [];
        list.push(fn);
        listeners.set(evt, list);
      },
    };
    created.push(node);
    return node;
  };
  Object.assign(globalThis, {
    document: {
      body: makeNode("body"),
      createElement: makeNode,
      querySelector: () => null,
      addEventListener: () => void 0,
      removeEventListener: () => void 0,
    },
    window: { dispatchEvent: () => true },
    HTMLInputElement: class {},
    fetch: async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "POST") {
        posted.push({ url, body: JSON.parse(String(init.body ?? "{}")) });
        return { ok: true, status: 201, json: async () => ({ session: { id: "s-new" } }) };
      }
      return { ok: true, status: 200, json: async () => ({ profiles: [] }) };
    },
  });
  try {
    const { openNewSessionModal } = await import("./client/terminal-session-modal.js");
    openNewSessionModal({
      harnesses: [
        {
          id: "claude",
          label: "Claude Code",
          available: true,
          supportsPluginProfiles: true,
          environments: [
            { id: "wsl", label: "WSL", available: true },
            { id: "windows", label: "Windows", available: false },
          ],
          options: [
            {
              id: "effort",
              type: "select",
              label: "Effort",
              choices: [
                { value: "", label: "Default" },
                { value: "high", label: "High" },
              ],
            },
            { id: "worktree", type: "toggle", label: "Worktree" },
            { id: "model", type: "text", label: "Model", placeholder: "Default" },
          ],
        },
      ],
      pluginProfiles: [{ id: "dev-profile" }],
      locations: {
        defaultWorkspace: "/workspace",
        repos: [{ name: "app", path: "/workspace/acme/app" }],
        common: [],
        recent: [],
      },
      playbooks: [
        {
          id: "triage",
          title: "Triage",
          defaultHarness: "claude",
          promptTemplate: "Triage open PRs",
        },
      ],
      prefill: { repo: "acme/app", itemId: "pr-7", initialPrompt: "Check PR #7" },
      csrf: "tok-1",
      onCreated: () => void 0,
    });

    const selects = created.filter((n) => n.tagName === "SELECT");
    const envSelect = selects[1];
    assert.ok(envSelect);
    const envOptions = (envSelect.children as Array<{ value: string }>).map((o) => o.value);
    assert.deepEqual(envOptions, ["wsl"]);

    const effortSelect = selects.find((s) =>
      (s.children as Array<{ value: string }>).some((o) => o.value === "high"),
    );
    assert.ok(effortSelect);
    effortSelect.value = "high";

    const form = created.find((n) => n.tagName === "FORM");
    assert.ok(form);
    (form.onsubmit as (ev: unknown) => void)({ preventDefault: () => void 0 });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(posted.length, 1);
    assert.equal(posted[0]?.url, "/api/sessions");
    assert.equal(posted[0]?.body.harnessId, "claude");
    assert.equal(posted[0]?.body.environment, "wsl");
    assert.equal(posted[0]?.body.initialPrompt, "Check PR #7");
    assert.deepEqual(posted[0]?.body.options, { effort: "high" });
    assert.equal(posted[0]?.body.repo, "acme/app");
    assert.equal(posted[0]?.body.itemId, "pr-7");
  } finally {
    Object.assign(globalThis, {
      document: prevDoc,
      window: prevWin,
      fetch: prevFetch,
      HTMLInputElement: prevInput,
    });
  }
});
