import assert from "node:assert/strict";
import { test } from "node:test";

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
