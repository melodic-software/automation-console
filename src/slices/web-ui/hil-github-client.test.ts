import assert from "node:assert/strict";
import type http from "node:http";
import { Readable } from "node:stream";
import { test } from "node:test";

import { createCredentialRouter, createGitHubInstanceTransport } from "../daemon/index.ts";
import {
  createGhHilMutationClient,
  createTransportHilMutationClient,
} from "./hil-github-client.ts";
import {
  type HilHandlerContext,
  handleHilDispatchPost,
  handleHilSignalPost,
} from "./hil-routes.ts";

function createFakePostReq(
  body: Record<string, unknown>,
  port: number,
  csrfToken: string,
): http.IncomingMessage {
  const payload = JSON.stringify(body);
  const stream = Readable.from([Buffer.from(payload, "utf8")]) as unknown as http.IncomingMessage;
  stream.headers = {
    host: `127.0.0.1:${port}`,
    origin: `http://127.0.0.1:${port}`,
    "content-type": "application/json",
    "x-console-token": csrfToken,
  };
  return stream;
}

test("HIL dispatch, label signal, and set-field route through transport-backed HTTP mutation client with custom webBaseUrl", async () => {
  const calls: { url: string; method: string; body: unknown; apiVersion?: string | undefined }[] =
    [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const hdrs = (init?.headers ?? {}) as Record<string, string>;
    const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
    calls.push({ url, method, body, apiVersion: hdrs["x-github-api-version"] });

    if (url.endsWith("/dispatches")) {
      return new Response(null, { status: 204 });
    }
    if (url.includes("/labels")) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.endsWith("/graphql")) {
      const gqlBody = body as { query?: string };
      if (gqlBody.query?.includes("issueFields(first")) {
        return new Response(
          JSON.stringify({
            data: {
              repository: {
                issue: { id: "I_1" },
                issueFields: {
                  nodes: [
                    {
                      id: "F_1",
                      name: "Work status",
                      options: [{ id: "O_ready", name: "agent-ready" }],
                    },
                  ],
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ data: { setIssueFieldValue: { issue: { id: "I_1" } } } }),
        { status: 200 },
      );
    }
    return new Response("unexpected", { status: 404 });
  };

  const transport = createGitHubInstanceTransport({
    host: "acme.ghe.com",
    credentials: createCredentialRouter({
      defaultToken: { token: "test-tok", source: "explicit" },
    }),
    fetchImpl,
  });
  const mutationClient = createTransportHilMutationClient(transport);

  let ghCliInvoked = false;
  const publishedEvents: unknown[] = [];
  const responses: { status: number; payload: Record<string, unknown> }[] = [];
  const csrfToken = "a".repeat(64);
  const port = 8775;

  const ctx: HilHandlerContext = {
    port,
    csrfToken,
    sseHub: {
      publishEvent(ev) {
        publishedEvents.push(ev);
        return { id: "1", eventName: "ev", data: ev as unknown as Record<string, unknown> };
      },
    },
    sendJson(statusCode, payload) {
      responses.push({ status: statusCode, payload });
    },
    hil: {
      allowedRepositories: ["acme/app"],
      mutationClient,
      webBaseUrl: transport.config.webBaseUrl,
      execFileImpl: async () => {
        ghCliInvoked = true;
        return { stdout: "", stderr: "" };
      },
      nowIso: () => "2026-04-10T00:00:00.000Z",
    },
  };

  const post = (handler: typeof handleHilSignalPost, body: Record<string, unknown>) =>
    handler(createFakePostReq(body, port, csrfToken), ctx);

  await post(handleHilDispatchPost, {
    repository: "acme/app",
    workflow: "explore.yml",
    ref: "main",
    inputs: { "issue-number": "42" },
  });
  assert.equal(responses[0]?.status, 202);
  const dispatchEv = responses[0]?.payload.event as {
    workItemRef?: { url?: string };
    runRef?: { url?: string };
  };
  assert.equal(dispatchEv.workItemRef?.url, "https://acme.ghe.com/acme/app/issues/42");
  assert.equal(
    dispatchEv.runRef?.url,
    "https://acme.ghe.com/acme/app/actions/workflows/explore.yml",
  );

  await post(handleHilSignalPost, {
    repository: "acme/app",
    targetKind: "pull_request",
    targetNumber: 9,
    action: "add-label",
    label: "needs-human",
  });
  assert.equal(responses[1]?.status, 200);
  const labelEv = responses[1]?.payload.event as { workItemRef?: { url?: string } };
  assert.equal(labelEv.workItemRef?.url, "https://acme.ghe.com/acme/app/pull/9");

  await post(handleHilSignalPost, {
    repository: "acme/app",
    targetKind: "pull_request",
    targetNumber: 9,
    action: "remove-label",
    label: "session-owned",
  });
  assert.equal(responses[2]?.status, 200);

  await post(handleHilSignalPost, {
    repository: "acme/app",
    targetKind: "issue",
    targetNumber: 42,
    action: "set-field",
    field: "Work status",
    value: "agent-ready",
  });
  assert.equal(responses[3]?.status, 200);

  assert.equal(ghCliInvoked, false);
  assert.equal(calls.length, 5);
  assert.equal(
    calls[0]?.url,
    "https://api.acme.ghe.com/repos/acme/app/actions/workflows/explore.yml/dispatches",
  );
  assert.equal(calls[0]?.method, "POST");
  assert.equal(calls[0]?.apiVersion, "2022-11-28");
  assert.equal(calls[1]?.url, "https://api.acme.ghe.com/repos/acme/app/issues/9/labels");
  assert.equal(calls[1]?.method, "POST");
  assert.equal(
    calls[2]?.url,
    "https://api.acme.ghe.com/repos/acme/app/issues/9/labels/session-owned",
  );
  assert.equal(calls[2]?.method, "DELETE");
  assert.equal(calls[3]?.url, "https://api.acme.ghe.com/graphql");
  assert.equal(calls[4]?.url, "https://api.acme.ghe.com/graphql");
});

const DISPATCH = {
  repository: "acme/app",
  workflow: "explore.yml",
  ref: "main",
  inputs: { note: "zq81-input-value" },
};
const DISPATCH_OP = "gh api POST /repos/acme/app/actions/workflows/explore.yml/dispatches";

function failingGh(failure: Readonly<Record<string, unknown>>) {
  return createGhHilMutationClient(async (file, args) => {
    throw Object.assign(new Error(`Command failed: ${[file, ...args].join(" ")}`), failure);
  }, 15_000);
}

test("a failed gh command names the operation and its target, and no input value", async () => {
  const gh = failingGh({ code: 1, stderr: "gh: Not Found (HTTP 404)\n" });
  const repository = "acme/app";
  const label = { repository, targetNumber: 9, action: "add-label", label: "zq81-label" } as const;
  const field = { repository, targetNumber: 9, field: "zq81-field", value: "zq81-value" };
  const operations: [string, () => Promise<unknown> | undefined][] = [
    [DISPATCH_OP, () => gh.dispatchWorkflow(DISPATCH)],
    ["gh issue edit acme/app#9", () => gh.updateLabel({ ...label, targetKind: "issue" })],
    ["gh pr edit acme/app#9", () => gh.updateLabel({ ...label, targetKind: "pull_request" })],
    ["gh api graphql (read fields of acme/app#9)", () => gh.setIssueField(field)],
    ["gh api GET /repos/acme/app", () => gh.resolveRepositoryMeta?.(repository)],
    [
      "gh api POST /repos/acme/app/actions/runs/5/cancel",
      () => gh.cancelRun?.({ repository, runId: 5 }),
    ],
    [
      "gh api DELETE /repos/acme/app/actions/runs/5",
      () => gh.deleteRun?.({ repository, runId: 5 }),
    ],
    [
      "gh api DELETE /repos/acme/app/actions/artifacts/6",
      () => gh.deleteArtifact?.({ repository, artifactId: 6 }),
    ],
  ];
  for (const [operation, run] of operations) {
    await assert.rejects(async () => run(), {
      message: `${operation} failed (code 1): gh: Not Found (HTTP 404)`,
    });
  }
});

test("a dispatch through gh that times out asks to verify before a retry", async () => {
  await assert.rejects(failingGh({ killed: true, signal: "SIGTERM" }).dispatchWorkflow(DISPATCH), {
    message: `${DISPATCH_OP} timed out; the write may have completed on GitHub—verify before retrying`,
  });
});

test("error texts are cleaned before they are shortened", async () => {
  const dots = ".".repeat(233);
  const gh = failingGh({ code: 1, stderr: `${dots}ghp_leakToken12345 rest` });
  await assert.rejects(gh.dispatchWorkflow(DISPATCH), {
    message: `${DISPATCH_OP} failed (code 1): ${dots}[REDACT`,
  });
});
