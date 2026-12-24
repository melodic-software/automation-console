import assert from "node:assert/strict";
import { test } from "node:test";

import type { HilExecFileImpl } from "./hil-github-client.ts";
import { startDashboardServer } from "./index.ts";
import { emptySnapshot } from "./test-server.ts";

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
            {
              name: "mode",
              description: "",
              required: false,
              type: "choice",
              options: ["a", "b"],
            },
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
