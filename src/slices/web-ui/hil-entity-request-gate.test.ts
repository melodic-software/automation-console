import assert from "node:assert/strict";
import { test } from "node:test";

import type { HilExecFileImpl } from "./hil-github-client.ts";
import { startDashboardServer } from "./index.ts";
import { emptySnapshot, makeRepoSnapshot } from "./test-server.ts";

const DISPATCH_YAML = [
  "'on':",
  "  workflow_dispatch: # manual",
  "    inputs:",
  "      mode:",
  "        type: choice",
  "        options: [\"a\", 'b']",
  "      note:",
  "        description: >-",
  "          Two",
  "          lines",
  "        required: true",
].join("\n");

const WORKFLOWS = [
  { name: "Manual", path: ".github/workflows/manual.yml", yaml: DISPATCH_YAML },
  { name: "Push", path: ".github/workflows/push.yml", yaml: "on: push\n" },
];

const fakeGh: HilExecFileImpl = async (_file, args) => {
  const endpoint = args[1] ?? "";
  const file = WORKFLOWS.find((workflow) => endpoint.endsWith(workflow.path));
  const reply = file
    ? { encoding: "base64", content: Buffer.from(file.yaml).toString("base64") }
    : endpoint.includes("/actions/workflows")
      ? { workflows: WORKFLOWS.map(({ name, path }) => ({ name, path, state: "active" })) }
      : [];
  return { stdout: JSON.stringify(reply), stderr: "" };
};

test("HIL entity routes reject bad bodies and derive workflow inputs from the YAML", async () => {
  const snapshot = emptySnapshot("2026-12-24T09:00:00.000Z");
  const server = await startDashboardServer({
    host: "127.0.0.1",
    port: 0,
    getSnapshot: () => snapshot as never,
    hil: { allowedRepositories: ["acme/web"], execFileImpl: fakeGh },
  });
  try {
    const session = (await (await fetch(`${server.url}/api/session`)).json()) as {
      csrfToken: string;
    };
    const post = async (body: string) => {
      const res = await fetch(`${server.url}/api/hil/async-resume`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: server.url,
          "Sec-Fetch-Site": "same-origin",
          "X-Console-Token": session.csrfToken,
        },
        body,
      });
      return `${res.status} ${await res.text()}`;
    };
    assert.match(await post("{"), /^400 .*Malformed JSON body/u);
    assert.match(await post("[]"), /^400 .*Request body must be a JSON object/u);
    assert.match(await post("{}"), /^400 .*Invalid repository format/u);

    const wrongMethod = await fetch(`${server.url}/api/hil/issue`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "POST");

    const inventory = await fetch(`${server.url}/api/inventory/acme%2Fweb`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    const { workflows } = (await inventory.json()) as {
      workflows: { name: string; dispatchable: boolean; inputs: unknown }[];
    };
    assert.deepEqual(
      workflows.map(({ name, dispatchable, inputs }) => ({ name, dispatchable, inputs })),
      [
        {
          name: "Manual",
          dispatchable: true,
          inputs: [
            { name: "mode", description: "", required: false, type: "choice", options: ["a", "b"] },
            { name: "note", description: "Two lines", required: true, type: "string" },
          ],
        },
        { name: "Push", dispatchable: false, inputs: [] },
      ],
    );
  } finally {
    await server.close();
  }
});

test("Server tightens CSP without frame-src, guards read-only GET /api/entity/{pr,issue} with same-origin/token, and fails closed on POST", async () => {
  const server = await startDashboardServer({
    getSnapshot: () => makeRepoSnapshot(["acme/app"]),
    snapshotWatchIntervalMs: 0,
    heartbeatIntervalMs: 0,
    hilEntityClient: {
      fetchPrEntity: async (repository, number) => ({
        kind: "pull_request",
        repository,
        number,
        title: "Clean preview strip PR",
        state: "OPEN",
        url: `https://github.com/${repository}/pull/${number}`,
        body: "",
        workStatus: null,
        labels: [],
        handoffCheckpoint: null,
        previews: [
          {
            provider: "cloudflare-workers-assets",
            url: "https://pr-616-melodic-previews-shared.melodic-software.workers.dev/",
            sha: "637db5512345",
            mode: "hosted",
            visibility: "shared",
            lifecycle: "ephemeral",
            trusted: true,
          },
        ],
      }),
      fetchIssueEntity: async (repository, number) => ({
        kind: "issue",
        repository,
        number,
        title: "Read-only issue inspection",
        state: "OPEN",
        url: `https://github.com/${repository}/issues/${number}`,
        body: "",
        workStatus: null,
        labels: [],
        handoffCheckpoint: null,
      }),
    },
  });

  try {
    const htmlRes = await fetch(`${server.url}/`);
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get("content-security-policy") ?? "";
    assert.doesNotMatch(csp, /frame-src/u);
    assert.match(csp, /default-src 'none'/u);
    assert.match(csp, /frame-ancestors 'none'/u);

    const removedStage = await fetch(`${server.url}/app/prototype-stage-overlay.js`);
    assert.equal(removedStage.status, 404);

    const headerlessPr = await fetch(`${server.url}/api/entity/pr?repo=acme%2Fapp&number=616`);
    assert.equal(headerlessPr.status, 403);

    const prRes = await fetch(`${server.url}/api/entity/pr?repo=acme%2Fapp&number=616`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(prRes.status, 200);
    const prBody = (await prRes.json()) as {
      entity: { number: number; previews?: Array<{ visibility?: string }> };
    };
    assert.equal(prBody.entity.number, 616);
    assert.equal(prBody.entity.previews?.[0]?.visibility, "shared");

    const issueRes = await fetch(`${server.url}/api/entity/issue?repo=acme%2Fapp&number=12`, {
      headers: { "X-Console-Token": server.csrfToken },
    });
    assert.equal(issueRes.status, 200);

    const unknownRepoRes = await fetch(`${server.url}/api/entity/pr?repo=other%2Frepo&number=1`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(unknownRepoRes.status, 403);

    const postHeaders = {
      Origin: server.url,
      "Content-Type": "application/json",
      "X-Console-Token": server.csrfToken,
    };
    for (const [route, payload] of [
      [
        "/api/hil/async-resume",
        {
          repository: "acme/app",
          targetKind: "pull_request",
          targetNumber: 616,
          decision: "approve",
          comment: "Blocked",
        },
      ],
      [
        "/api/hil/comment",
        {
          repository: "acme/app",
          targetKind: "pull_request",
          targetNumber: 616,
          comment: "Blocked",
        },
      ],
      ["/api/hil/issue", { repository: "acme/app", title: "Blocked", body: "Blocked" }],
      ["/api/hil/dispatch", { repository: "acme/app", workflow: "run-checks.yml" }],
    ] as const) {
      const denied = await fetch(`${server.url}${route}`, {
        method: "POST",
        headers: postHeaders,
        body: JSON.stringify(payload),
      });
      assert.equal(denied.status, 403, `expected 403 on ${route} without HIL opt-in`);
    }
  } finally {
    await server.close();
  }
});
