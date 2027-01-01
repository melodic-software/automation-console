import assert from "node:assert/strict";
import test from "node:test";

import {
  clickTarget,
  FakeNode,
  type FakePage,
  jsonResponse,
  load,
  settle,
  withFakePage,
} from "./client-page.fixture.ts";
import { DEFAULT_HIL_LABEL_POLICIES } from "./hil-allowlists.ts";

const ENTITY_API: Record<string, unknown> = {
  "/api/session": {
    csrfToken: "token",
    allowedRepositories: ["acme/api", "acme/web"],
    allowedLabelsByRepo: {
      "acme/web": [
        { name: "review", allowedTargets: ["issue", "pull_request"] },
        { name: "merge", allowedTargets: ["pull_request"] },
        { name: "plan", allowedTargets: ["issue"] },
      ],
    },
  },
  "/api/inventory/acme%2Fweb": {
    labels: [{ name: "review", role: "command", description: "Start a review" }],
    workflows: [{ name: "Manual", fileName: "manual.yml", dispatchable: true, inputs: [] }],
  },
  "/api/entity/pr": { entity: { labels: [{ name: "merge" }, { name: " " }] } },
  "/api/entity/issues": { issues: [{ number: 7, title: "Bug", author: "octocat" }] },
  "/api/hil/issue": { issue: { number: 9, repository: "acme/web" } },
};

async function withEntityPage(
  run: (page: FakePage & { readonly hrefs: string[]; readonly urls: string[] }) => Promise<void>,
): Promise<void> {
  await withFakePage(async (page) => {
    const hrefs: string[] = [];
    const urls: string[] = [];
    page.win.dispatchEvent = (ev: CustomEvent<{ href?: string }>) => {
      if (ev.type === "ac:navigate") hrefs.push(ev.detail.href ?? "");
      return !ev.cancelable;
    };
    globalThis.fetch = (async (url: string) => {
      urls.push(url);
      return jsonResponse(ENTITY_API[url.split("?")[0] ?? ""]);
    }) as never;
    await run({ ...page, hrefs, urls });
  });
}

const byTag = (root: FakeNode, tag: string) => root.descendants.filter((n) => n.tagName === tag);
const labelChips = (root: FakeNode) =>
  root.descendants
    .filter((n) => n.className === "ac-label-chip")
    .map((n) => [n.textContent, n.title, n.getAttribute("aria-pressed")]);

test("the new issue modal offers issue labels only and opens the issue it created", async () => {
  const { openNewIssueModal } = await load("entity-issue-modals.js");
  await withEntityPage(async ({ doc, hrefs }) => {
    const body = doc.body as FakeNode;
    await openNewIssueModal("acme/web");
    await settle();
    assert.equal(byTag(body, "SELECT")[0]?.value, "acme/web");
    assert.deepEqual(
      byTag(body, "OPTION").map((o) => o.value),
      ["acme/api", "acme/web"],
    );
    assert.deepEqual(labelChips(body), [
      ["review", "command: Start a review", "false"],
      ["plan", undefined, "false"],
    ]);
    const form = byTag(body, "FORM")[0];
    assert.ok(form);
    (form.onsubmit as (ev: unknown) => void)({ preventDefault: () => void 0 });
    await settle();
    assert.deepEqual(hrefs, ["/?open=acme%2Fweb%23issue-9"]);
  });
});

test("the issue modals ask for a repository when the preferred one is not enabled", async () => {
  const { openBrowseIssuesModal, openNewIssueModal } = await load("entity-issue-modals.js");
  await withEntityPage(async ({ doc }) => {
    for (const open of [openBrowseIssuesModal, openNewIssueModal]) {
      const body = new FakeNode("body");
      doc.body = body;
      await open("other/repo");
      assert.deepEqual(
        byTag(body, "OPTION")
          .slice(0, 3)
          .map((o) => [o.value, o.textContent]),
        [
          ["", "Select an enabled repository…"],
          ["acme/api", "acme/api"],
          ["acme/web", "acme/web"],
        ],
      );
      assert.equal(byTag(body, "SELECT")[0]?.value, "");
      assert.match(body.allText, /"other\/repo" is not enabled for HIL/u);
    }
  });
});

test("Inspect in the issue browser opens that issue", async () => {
  const { openBrowseIssuesModal } = await load("entity-issue-modals.js");
  await withEntityPage(async ({ doc, hrefs }) => {
    const body = doc.body as FakeNode;
    await openBrowseIssuesModal("acme/web");
    await settle();
    const inspect = byTag(body, "BUTTON").find((b) => b.textContent === "Inspect");
    assert.ok(inspect);
    (inspect.onclick as () => void)();
    assert.deepEqual(hrefs, ["/?open=acme%2Fweb%23issue-7"]);
  });
});

test("the inspector pickers mark applied labels and load the workflow data in parallel", async () => {
  const { initEntityInspector } = await load("entity-inspector.js");
  await withEntityPage(async ({ doc, ids, urls }) => {
    initEntityInspector();
    const open = (name: string) => {
      const panel = Object.assign(new FakeNode(), { hidden: true });
      ids.set(`${name}-picker-panel`, panel);
      const trigger = clickTarget(`#${name}-picker-trigger`);
      trigger.dataset = { itemRepo: "acme/web", itemNumber: "3", itemKind: "pull_request" };
      doc.emit("click", { target: trigger, preventDefault: () => void 0 });
      return panel;
    };
    const workflows = open("workflow");
    assert.deepEqual(urls, ["/api/session", "/api/inventory/acme%2Fweb"]);
    await settle();
    assert.deepEqual(
      byTag(workflows, "OPTION").map((o) => o.textContent),
      ["Manual (manual.yml)"],
    );
    const labels = open("label");
    await settle();
    assert.deepEqual(labelChips(labels), [
      ["review", "command: Start a review", "false"],
      ["merge", undefined, "true"],
    ]);
  });
});

test("the label menus of an issue say that run:implement starts an agent", async () => {
  const { openNewIssueModal } = await load("entity-issue-modals.js");
  const { initEntityInspector } = await load("entity-inspector.js");
  const startsAgent = /run:implement: Start an agent that builds this issue\./u;
  await withEntityPage(async ({ doc, ids }) => {
    globalThis.fetch = (async (url: string) =>
      jsonResponse(
        url === "/api/session"
          ? {
              csrfToken: "token",
              allowedRepositories: ["acme/web"],
              allowedLabelsByRepo: { "acme/web": DEFAULT_HIL_LABEL_POLICIES },
            }
          : ENTITY_API["/api/entity/pr"],
      )) as never;
    const body = doc.body as FakeNode;
    await openNewIssueModal("acme/web");
    await settle();
    assert.match(body.allText, startsAgent);

    initEntityInspector();
    const panel = Object.assign(new FakeNode(), { hidden: true });
    ids.set("label-picker-panel", panel);
    const trigger = clickTarget("#label-picker-trigger");
    trigger.dataset = { itemRepo: "acme/web", itemNumber: "3", itemKind: "issue" };
    doc.emit("click", { target: trigger, preventDefault: () => void 0 });
    await settle();
    assert.match(panel.allText, startsAgent);
  });
});
