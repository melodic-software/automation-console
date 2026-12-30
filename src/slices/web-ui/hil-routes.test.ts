import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { parseLifecycleEvent } from "../../shared/contracts/telemetry.ts";
import type { RepoConventionSummary } from "../../shared/types.ts";
import { startDashboardServer } from "./dashboard-server.ts";
import { createTransportHilMutationClient } from "./hil-github-client.ts";
import {
  ALLOWED_HIL_LABELS,
  ALLOWED_HIL_WORKFLOWS,
  type HilExecFileImpl,
  type HilRouteOptions,
  handleHilDispatchPost,
  handleHilSignalPost,
  handleSessionGet,
} from "./hil-routes.ts";
import { buildDispatchLifecycleEvent } from "./hil-validators.ts";
import {
  assertLoopbackHost,
  generateBootCsrfToken,
  isExpectedLoopbackHost,
} from "./loopback-security.ts";
import { scrubSecrets } from "./secret-scrub.ts";
import { collectRunsFromSnapshot } from "./snapshot-runs.ts";
import { createSseEventHub } from "./sse-events.ts";
import { makeRepoSnapshot, readChunksUntil } from "./test-server.ts";

function startHilTestServer(
  hil?: HilRouteOptions,
  getRepoConventions?: () => readonly RepoConventionSummary[],
  onRepoMutated?: (repository: string) => void,
) {
  const csrfToken = generateBootCsrfToken();
  const sseHub = createSseEventHub({ heartbeatIntervalMs: 0 });
  const server = http.createServer((req, res) => {
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : null;
    if (port === null || !isExpectedLoopbackHost(req.headers.host, port)) {
      res.writeHead(421, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Misdirected Request" }));
      return;
    }
    const route = `${req.method} ${(req.url ?? "/").split("?")[0]}`;
    const sendJson = (code: number, payload: Record<string, unknown>) => {
      res.writeHead(code, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify(payload));
    };
    const ctx = { port, csrfToken, sseHub, hil, getRepoConventions, onRepoMutated, sendJson };
    if (route === "GET /api/session") {
      handleSessionGet(req, ctx);
      return;
    }
    if (route === "POST /api/hil/dispatch") {
      void handleHilDispatchPost(req, ctx);
      return;
    }
    if (route === "POST /api/hil/signal") {
      void handleHilSignalPost(req, ctx);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  return new Promise<{
    readonly url: string;
    readonly port: number;
    readonly sseHub: typeof sseHub;
    readonly close: () => Promise<void>;
  }>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("failed to bind HIL test server"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        port: addr.port,
        sseHub,
        close: () =>
          new Promise<void>((done) => {
            sseHub.close();
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}

function postHil(
  srv: { readonly url: string },
  route: "dispatch" | "signal",
  token: string,
  body: unknown,
): Promise<Response> {
  return fetch(`${srv.url}/api/hil/${route}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-console-token": token,
      origin: srv.url,
      "sec-fetch-site": "same-origin",
    },
    body: JSON.stringify(body),
  });
}

const FIELD_LOOKUP_STDOUT = JSON.stringify({
  data: {
    repository: {
      issue: { id: "I_kwDO123" },
      issueFields: {
        nodes: [
          {
            id: "IF_ws1",
            name: "Work status",
            options: [{ id: "OPT_ready", name: "agent-ready" }],
          },
        ],
      },
    },
  },
});

test("loopback security supports 127.0.0.1 and ::1 exclusively and validates Host headers", () => {
  assert.doesNotThrow(() => assertLoopbackHost("127.0.0.1"));
  assert.doesNotThrow(() => assertLoopbackHost("::1"));
  for (const badHost of ["0.0.0.0", "::", "localhost", "10.0.0.1", ""]) {
    assert.throws(() => assertLoopbackHost(badHost), RangeError);
  }
  assert.equal(isExpectedLoopbackHost("127.0.0.1:8775", 8775), true);
  assert.equal(isExpectedLoopbackHost("localhost:8775", 8775), true);
  assert.equal(isExpectedLoopbackHost("[::1]:8775", 8775), true);
  assert.equal(isExpectedLoopbackHost("attacker.example:8775", 8775), false);
  assert.equal(isExpectedLoopbackHost("127.0.0.1:9999", 8775), false);
});

test("GET /api/session refuses cross-origin headers, sets no-store, and fails closed on empty repository allowlist", async () => {
  const srv = await startHilTestServer();
  try {
    const crossOrigin = await fetch(`${srv.url}/api/session`, {
      headers: { Origin: "http://evil.example" },
    });
    assert.equal(crossOrigin.status, 403);

    const crossSite = await fetch(`${srv.url}/api/session`, {
      headers: { "Sec-Fetch-Site": "cross-site" },
    });
    assert.equal(crossSite.status, 403);

    const ok = await fetch(`${srv.url}/api/session`, {
      headers: { Origin: srv.url, "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("cache-control"), "no-store");
    const session = await ok.json();
    assert.equal(session.schemaVersion, 1);
    assert.equal(typeof session.csrfToken, "string");
    assert.deepEqual(session.capabilities, { dispatch: false, signal: false });

    const failClosed = await fetch(`${srv.url}/api/hil/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-console-token": session.csrfToken },
      body: JSON.stringify({ repository: "acme/web", workflow: "explore.yml", ref: "main" }),
    });
    assert.equal(failClosed.status, 403);
  } finally {
    await srv.close();
  }
});

test("POST /api/hil/dispatch enforces CSRF/Origin/Host/allowlists, calls execFile without shell, and emits SSE event", async () => {
  const calls: Array<{ file: string; args: readonly string[]; shell: boolean }> = [];
  const execFileImpl: HilExecFileImpl = async (file, args, opts) => {
    calls.push({ file, args, shell: opts.shell });
    return { stdout: "", stderr: "" };
  };

  const srv = await startHilTestServer({
    allowedRepositories: ["acme/web"],
    execFileImpl,
    nowIso: () => "2026-12-16T02:00:00Z",
  });
  try {
    const session = await (await fetch(`${srv.url}/api/session`)).json();
    const token = session.csrfToken;
    assert.deepEqual(session.capabilities, { dispatch: true, signal: true });

    const post = (headers: Record<string, string>, body: unknown) =>
      fetch(`${srv.url}/api/hil/dispatch`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-console-token": token, ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });

    const noToken = await fetch(`${srv.url}/api/hil/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repository: "acme/web", workflow: "explore.yml" }),
    });
    assert.equal(noToken.status, 403);
    assert.equal(
      (
        await post(
          { origin: "http://attacker.example" },
          { repository: "acme/web", workflow: "explore.yml" },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await post(
          { "sec-fetch-site": "cross-site" },
          { repository: "acme/web", workflow: "explore.yml" },
        )
      ).status,
      403,
    );

    const refusal = async (headers: Record<string, string>, body: unknown) => {
      const res = await post(headers, body);
      const { code, error } = await res.json();
      return [res.status, code, error];
    };
    const noTokenBody = await noToken.json();
    assert.deepEqual(
      [noTokenBody.code, noTokenBody.error],
      ["FORBIDDEN_CSRF", "Forbidden (missing or invalid CSRF token)"],
    );
    assert.deepEqual(await refusal({ "x-console-token": "wrong" }, {}), [
      403,
      "FORBIDDEN_CSRF",
      "Forbidden (invalid CSRF token)",
    ]);
    assert.deepEqual(await refusal({ origin: "http://attacker.example" }, {}), [
      403,
      "FORBIDDEN_ORIGIN",
      "Forbidden (cross-origin request)",
    ]);
    assert.deepEqual(await refusal({ "content-type": "text/plain" }, {}), [
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Unsupported Media Type (use application/json)",
    ]);
    assert.deepEqual(await refusal({}, { pad: "x".repeat(66_000) }), [
      413,
      "PAYLOAD_TOO_LARGE",
      "Payload Too Large",
    ]);

    assert.equal(
      (await post({}, { repository: "other/repo", workflow: "explore.yml" })).status,
      403,
    );
    assert.equal((await post({}, { repository: "../evil", workflow: "explore.yml" })).status, 400);

    assert.equal(
      (await post({}, { repository: "acme/web", workflow: "arbitrary.yml" })).status,
      400,
    );
    assert.equal(
      (await post({}, { repository: "acme/web", workflow: "explore.yml", ref: "--upload-pack=sh" }))
        .status,
      400,
    );
    assert.equal(
      (
        await post(
          {},
          { repository: "acme/web", workflow: "explore.yml", inputs: { "plugin-dirs": "/evil" } },
        )
      ).status,
      400,
    );
    assert.equal(calls.length, 0);

    const rebindStatus = await new Promise<number | undefined>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: srv.port,
          path: "/api/hil/dispatch",
          method: "POST",
          headers: {
            Host: `evil.example:${srv.port}`,
            "content-type": "application/json",
            "x-console-token": token,
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on("error", reject);
      req.end("{}");
    });
    assert.equal(rebindStatus, 421);

    assert.ok(ALLOWED_HIL_WORKFLOWS.includes("implement-work-item.yml"));
    const okRes = await post(
      { origin: srv.url, "sec-fetch-site": "same-origin" },
      {
        repository: "acme/web",
        workflow: "implement-work-item.yml",
        ref: "main",
        inputs: { "issue-number": 42, scope: "packages/automation-console" },
      },
    );
    assert.equal(okRes.status, 202);
    const okJson = await okRes.json();
    assert.equal(okJson.dispatched, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.file, "gh");
    assert.equal(calls[0]?.shell, false);
    assert.deepEqual(calls[0]?.args, [
      "api",
      "--method",
      "POST",
      "/repos/acme/web/actions/workflows/implement-work-item.yml/dispatches",
      "-f",
      "ref=main",
      "-F",
      "return_run_details=true",
      "-f",
      "inputs[issue-number]=42",
      "-f",
      "inputs[scope]=packages/automation-console",
    ]);

    const buffered = srv.sseHub.getBufferedEvents();
    assert.equal(buffered.length, 1);
    assert.equal(buffered[0]?.eventName, "stage.queued");
    assert.equal(buffered[0]?.data.stage, "work");
    assert.equal(buffered[0]?.data.repository, "acme/web");
  } finally {
    await srv.close();
  }
});

test("POST /api/hil/signal validates target/action/label allowlist, invokes gh safely, and emits signal SSE events", async () => {
  const calls: Array<{ file: string; args: readonly string[]; shell: boolean }> = [];
  const execFileImpl: HilExecFileImpl = async (file, args, opts) => {
    if (args.includes("needs-human")) {
      const stderr = "gh failed with Bearer ghp_leakToken12345";
      throw Object.assign(new Error(`Command failed: gh\n${stderr}`), { code: 1, stderr });
    }
    calls.push({ file, args, shell: opts.shell });
    return scrubSecrets({ stdout: "", stderr: "" });
  };

  const srv = await startHilTestServer({ allowedRepositories: ["acme/web"], execFileImpl });
  try {
    const session = await (await fetch(`${srv.url}/api/session`)).json();
    const postSignal = (body: unknown) => postHil(srv, "signal", session.csrfToken, body);
    const signalStatus = async (overrides: Record<string, unknown>) => {
      const res = await postSignal({
        repository: "acme/web",
        targetKind: "issue",
        targetNumber: 12,
        action: "add-label",
        label: "needs-exploration",
        ...overrides,
      });
      return res.status;
    };

    assert.equal(await signalStatus({ targetKind: "commit", targetNumber: 1 }), 400);
    assert.equal(await signalStatus({ targetNumber: 0 }), 400);
    assert.equal(await signalStatus({ action: "delete-branch" }), 400);
    assert.equal(await signalStatus({ label: "arbitrary-label" }), 400);
    assert.equal(await signalStatus({ label: "needs-owner-decision" }), 400);
    const agentReadyLabelRes = await postSignal({
      repository: "acme/web",
      targetKind: "issue",
      targetNumber: 12,
      action: "add-label",
      label: "agent-ready",
    });
    assert.equal(agentReadyLabelRes.status, 400);
    const agentReadyLabelJson = await agentReadyLabelRes.json();
    assert.equal(agentReadyLabelJson.code, "BAD_REQUEST");
    assert.match(agentReadyLabelJson.hint ?? "", /set-field/u);

    assert.equal(await signalStatus({ label: "needs-human" }), 400);

    assert.ok(ALLOWED_HIL_LABELS.includes("do-not-merge"));
    const applyRes = await postSignal({
      repository: "acme/web",
      targetKind: "pull_request",
      targetNumber: 88,
      action: "add-label",
      label: "do-not-merge",
    });
    assert.equal(applyRes.status, 200);
    assert.deepEqual(calls[0], {
      file: "gh",
      args: ["pr", "edit", "88", "--repo", "acme/web", "--add-label", "do-not-merge"],
      shell: false,
    });

    const removeRes = await postSignal({
      repository: "acme/web",
      targetKind: "issue",
      targetNumber: 19,
      action: "remove-label",
      label: "needs-exploration",
    });
    assert.equal(removeRes.status, 200);
    assert.deepEqual(calls[1], {
      file: "gh",
      args: ["issue", "edit", "19", "--repo", "acme/web", "--remove-label", "needs-exploration"],
      shell: false,
    });

    const errRes = await postSignal({
      repository: "acme/web",
      targetKind: "pull_request",
      targetNumber: 19,
      action: "add-label",
      label: "needs-human",
    });
    assert.equal(errRes.status, 502);
    const errText = await errRes.text();
    assert.equal(errText.includes("ghp_leakToken12345"), false);
    assert.match(errText, /\[REDACTED\]/u);

    const events = srv.sseHub.getBufferedEvents();
    assert.equal(events.length, 2);
    assert.equal(events[0]?.eventName, "signal.applied");
    assert.equal(events[1]?.eventName, "signal.removed");

    const emptyPrEvent = buildDispatchLifecycleEvent({
      repository: "acme/web",
      workflow: "explore.yml",
      ref: "main",
      inputs: { "pr-number": "" },
      nowIso: "2026-12-16T00:00:00Z",
    });
    assert.equal(emptyPrEvent.workItemRef?.id, "acme/web");
  } finally {
    await srv.close();
  }
});

test("HIL routes support discovered consumer on-* workflows, set-field issue signals, and snapshot-runs preserves offender recordedAt", async () => {
  const calls: Array<{ file: string; args: readonly string[] }> = [];
  const execFileImpl: HilExecFileImpl = async (file, args) => {
    calls.push({ file, args });
    if (args.includes("graphql") && args.some((a) => a.includes("issueFields(first"))) {
      return { stdout: FIELD_LOOKUP_STDOUT };
    }
    if (args.includes("graphql") && args.some((a) => a.includes("setIssueFieldValue"))) {
      return {
        stdout: JSON.stringify({ data: { setIssueFieldValue: { issue: { id: "I_kwDO123" } } } }),
        stderr: "",
      };
    }
    return { stdout: "{}", stderr: "" };
  };

  const conventions: readonly RepoConventionSummary[] = [
    {
      repository: "acme/web",
      hasAutomationConfig: true,
      configValid: true,
      configError: null,
      enabledStages: ["pull-request-review"],
      disabledStages: [],
      discoveredWorkflows: [
        {
          path: ".github/workflows/on-pull-request-review.yml",
          fileName: "on-pull-request-review.yml",
          stem: "on-pull-request-review",
          name: "PR Review",
          state: "active",
        },
        {
          path: ".github/workflows/on-issue-triage.yml",
          fileName: "on-issue-triage.yml",
          stem: "on-issue-triage",
          name: "Issue Triage",
          state: "active",
        },
        {
          path: ".github/workflows/on-automation-event.yml",
          fileName: "on-automation-event.yml",
          stem: "on-automation-event",
          name: "On Automation Event",
          state: "active",
        },
        {
          path: ".github/workflows/deploy.yml",
          fileName: "deploy.yml",
          stem: "deploy",
          name: "Deploy Production",
          state: "active",
        },
        {
          path: ".github/workflows/publish-release.yml",
          fileName: "publish-release.yml",
          stem: "publish-release",
          name: "Publish Release",
          state: "active",
        },
        {
          path: ".github/workflows/rotate-secrets.yml",
          fileName: "rotate-secrets.yml",
          stem: "rotate-secrets",
          name: "Rotate Secrets",
          state: "active",
        },
      ],
      conwipEnabled: true,
      conwipLowWater: 1,
      conwipHighWater: 3,
      defaultAdapter: "claude",
      configuredReviewers: [],
      executionMode: "auto",
    },
  ];

  const srv = await startHilTestServer(
    { allowedRepositories: ["acme/web"], execFileImpl },
    () => conventions,
  );
  try {
    const session = await (await fetch(`${srv.url}/api/session`)).json();
    assert.ok(session.allowedWorkflowsByRepo["acme/web"].includes("on-pull-request-review.yml"));
    assert.ok(session.allowedWorkflowsByRepo["acme/web"].includes("on-issue-triage.yml"));
    for (const dangerousWf of ["deploy.yml", "publish-release.yml", "rotate-secrets.yml"]) {
      assert.equal(session.allowedWorkflowsByRepo["acme/web"].includes(dangerousWf), false);
      const blockedRes = await postHil(srv, "dispatch", session.csrfToken, {
        repository: "acme/web",
        workflow: dangerousWf,
        ref: "main",
      });
      assert.equal(blockedRes.status, 400);
    }
    assert.ok(session.allowedIssueFields["Work status"].includes("agent-ready"));

    const dispatchRes = await postHil(srv, "dispatch", session.csrfToken, {
      repository: "acme/web",
      workflow: "on-pull-request-review.yml",
      ref: "main",
    });
    assert.equal(dispatchRes.status, 202);
    const dispatchJson = await dispatchRes.json();
    assert.equal(dispatchJson.event.stage, "pr-pipeline");

    const automationRes = await postHil(srv, "dispatch", session.csrfToken, {
      repository: "acme/web",
      workflow: "on-automation-event.yml",
      ref: "main",
      inputs: {
        automation: "issue-triage",
        "issue-number": "42",
        "command-label": "needs-exploration",
        capability: "simplify-code",
        mode: "readonly",
        base_branch: "main",
        "run-id": "7",
        "workflow-name": "PR Require Checks",
        "close-cleared": "false",
      },
    });
    assert.equal(automationRes.status, 202);
    const automationJson = await automationRes.json();
    assert.equal(automationJson.event.stage, "intake");
    for (const automation of ["gardening-schedule", "red-main-recovery", ""]) {
      const refusedRes = await postHil(srv, "dispatch", session.csrfToken, {
        repository: "acme/web",
        workflow: "on-automation-event.yml",
        ref: "main",
        inputs: { automation },
      });
      assert.equal(refusedRes.status, 400);
    }

    const fieldRes = await postHil(srv, "signal", session.csrfToken, {
      repository: "acme/web",
      targetKind: "issue",
      targetNumber: 42,
      action: "set-field",
      field: "Work status",
      value: "agent-ready",
    });
    assert.equal(fieldRes.status, 200);
    const gqlCalls = calls.filter((c) => c.args.includes("graphql"));
    assert.equal(gqlCalls.length, 2);
    const lookupArgs = gqlCalls[0]?.args ?? [];
    assert.ok(lookupArgs.includes("-f") && lookupArgs.includes("owner=acme"));
    assert.equal(lookupArgs[lookupArgs.indexOf("owner=acme") - 1], "-f");
    assert.equal(lookupArgs[lookupArgs.indexOf("repo=web") - 1], "-f");
    assert.equal(lookupArgs[lookupArgs.indexOf("number=42") - 1], "-F");
    const mutationArgs = gqlCalls[1]?.args ?? [];
    assert.equal(mutationArgs[mutationArgs.indexOf("issueId=I_kwDO123") - 1], "-f");
    assert.equal(mutationArgs[mutationArgs.indexOf("fieldId=IF_ws1") - 1], "-f");
    assert.equal(mutationArgs[mutationArgs.indexOf("optionId=OPT_ready") - 1], "-f");

    for (const protoField of ["toString", "constructor", "__proto__"]) {
      const protoRes = await postHil(srv, "signal", session.csrfToken, {
        repository: "acme/web",
        targetKind: "issue",
        targetNumber: 42,
        action: "set-field",
        field: protoField,
        value: "agent-ready",
      });
      assert.equal(protoRes.status, 400);
      const protoJson = await protoRes.json();
      assert.equal(protoJson.code, "BAD_REQUEST");
    }
  } finally {
    await srv.close();
  }

  const gqlErrSrv = await startHilTestServer({
    allowedRepositories: ["acme/web"],
    allowedLabels: ["custom-triage", { name: "needs-human", allowedTargets: ["pull_request"] }],
    execFileImpl: async (_file, args) => {
      if (args.some((a) => a.includes("issueFields(first"))) {
        return { stdout: FIELD_LOOKUP_STDOUT };
      }
      return {
        stdout: JSON.stringify({ errors: [{ message: "Field mutation denied" }] }),
        stderr: "",
      };
    },
  });
  try {
    const customSession = await (await fetch(`${gqlErrSrv.url}/api/session`)).json();
    assert.deepEqual(customSession.allowedLabels, ["custom-triage", "needs-human"]);

    const errFieldRes = await postHil(gqlErrSrv, "signal", customSession.csrfToken, {
      repository: "acme/web",
      targetKind: "issue",
      targetNumber: 42,
      action: "set-field",
      field: "Work status",
      value: "agent-ready",
    });
    assert.equal(errFieldRes.status, 502);
    const errFieldJson = await errFieldRes.json();
    assert.equal(errFieldJson.code, "UPSTREAM_FAILED");
    assert.match(errFieldJson.error, /Field mutation denied/u);
  } finally {
    await gqlErrSrv.close();
  }

  const runs = collectRunsFromSnapshot({
    bottlenecks: {
      schemaVersion: 1,
      observedAt: "2026-12-20T12:00:00Z",
      kpiRollup: {} as never,
      bottlenecks: [
        {
          id: "kpi-perf-budget",
          category: "perf-budget",
          severity: "medium",
          summary: "breach",
          metricValue: 1,
          topOffenders: [
            {
              job: "checks",
              repository: "acme/web",
              durationMs: 360_000,
              url: "https://github.com/acme/web/actions/runs/5551",
              recordedAt: "2026-12-19T08:00:00Z",
            },
            {
              job: "checks-no-ts",
              repository: "acme/web",
              durationMs: 370_000,
              url: "https://github.com/acme/web/actions/runs/5552",
            },
          ],
        },
      ],
    },
    traces: { schemaVersion: 1, observedAt: "2026-12-20T12:00:00Z", traces: [] },
    recentRuns: [],
  } as never);
  assert.equal(runs.get("5551")?.recordedAt, "2026-12-19T08:00:00Z");
  assert.equal(runs.get("5552")?.recordedAt, null);
});

test("HIL dispatch and signal invoke onRepoMutated only on accepted mutations", async () => {
  const mutated: string[] = [];
  const execFileImpl: HilExecFileImpl = async () => ({ stdout: "", stderr: "" });
  const srv = await startHilTestServer(
    { allowedRepositories: ["acme/web"], execFileImpl },
    undefined,
    (repo) => mutated.push(repo),
  );
  try {
    const session = await (await fetch(`${srv.url}/api/session`)).json();
    const denied = await postHil(srv, "dispatch", session.csrfToken, {
      repository: "other/repo",
      workflow: "explore.yml",
    });
    assert.equal(denied.status, 403);
    assert.deepEqual(mutated, []);

    const okDispatch = await postHil(srv, "dispatch", session.csrfToken, {
      repository: "acme/web",
      workflow: "explore.yml",
    });
    assert.equal(okDispatch.status, 202);
    const okSignal = await postHil(srv, "signal", session.csrfToken, {
      repository: "acme/web",
      targetKind: "pull_request",
      targetNumber: 10,
      action: "add-label",
      label: "do-not-merge",
    });
    assert.equal(okSignal.status, 200);
    assert.deepEqual(mutated, ["acme/web", "acme/web"]);
  } finally {
    await srv.close();
  }
});

test("all HIL write routes trigger non-blocking refresh, emit SSE lifecycle + snapshot.updated, and return --hil-org hints on 403", async () => {
  let observedAt = "2026-12-26T22:00:00Z";
  let cycleCount = 1;
  const refreshedRepos: string[] = [];
  let shouldThrowOnRefresh = false;

  const mutationClient = createTransportHilMutationClient({
    async requestJson({ routePath, method }) {
      if (method === "GET" && routePath === "/repos/acme/app") {
        return {
          status: 200,
          data: { id: 100, full_name: "acme/app", private: true, visibility: "private" } as never,
        };
      }
      if (method === "POST" && routePath.endsWith("/dispatches")) {
        return { status: 204, data: { workflow_run_id: 501 } as never };
      }
      if (method === "POST" && routePath.endsWith("/labels")) {
        return { status: 200, data: [] as never };
      }
      if (method === "POST" && routePath.endsWith("/cancel")) {
        return { status: 202, data: {} as never };
      }
      throw new Error(`Unexpected ${method} ${routePath}`);
    },
    async postGraphql() {
      throw new Error("GraphQL not expected");
    },
  });

  const server = await startDashboardServer({
    getSnapshot: () => makeRepoSnapshot(["acme/app"], { observedAt, cycleCount }),
    snapshotWatchIntervalMs: 0,
    heartbeatIntervalMs: 0,
    triggerRepoRefresh: (repo) => {
      refreshedRepos.push(repo);
      if (shouldThrowOnRefresh) throw new Error("refresh failure must not fail HTTP POST");
    },
    hil: {
      enabled: true,
      allowDispatch: true,
      allowSignal: true,
      allowedRepositories: ["acme/app"],
      allowedWorkflows: ["on-ad-hoc-agent.yml", "run-checks.yml"],
      allowedLabels: ["do-not-merge"],
      mutationClient,
    },
    hilEntityClient: {
      createIssue: async ({ repository, title, labels }) => ({
        repository,
        number: 77,
        title,
        url: "https://github.com/acme/app/issues/77",
        labels,
      }),
      postAsyncResume: async () => undefined,
      fetchJobDetails: async () => ({
        name: "Run Checks",
        workflowName: "CI",
        workflowPath: ".github/workflows/ci.yml",
        runJobNames: ["Run Checks"],
      }),
      rerunJob: async () => undefined,
    },
  });

  const sseAc = new AbortController();
  const sseRes = await fetch(`${server.url}/api/events`, { signal: sseAc.signal });
  assert.equal(sseRes.status, 200);
  assert.ok(sseRes.body);
  const reader = sseRes.body.getReader();

  const post = (route: string, body: unknown) =>
    fetch(`${server.url}${route}`, {
      method: "POST",
      headers: {
        Origin: server.url,
        "Content-Type": "application/json",
        "X-Console-Token": server.csrfToken,
      },
      body: JSON.stringify(body),
    });

  try {
    const forbidden = await post("/api/hil/dispatch", {
      repository: "other/repo",
      workflow: "run-checks.yml",
    });
    assert.equal(forbidden.status, 403);
    const forbiddenBody = (await forbidden.json()) as { hint?: string };
    assert.match(forbiddenBody.hint ?? "", /--hil-org other/u);
    assert.match(forbiddenBody.hint ?? "", /AUTOMATION_CONSOLE_HIL_ORG/u);

    const forbiddenEntity = await fetch(`${server.url}/api/entity/pr?repo=other%2Frepo&number=1`, {
      headers: { Origin: server.url },
    });
    assert.equal(forbiddenEntity.status, 403);
    const forbiddenEntityBody = (await forbiddenEntity.json()) as { error?: string };
    assert.match(forbiddenEntityBody.error ?? "", /--hil-org/u);

    assert.equal(
      (await post("/api/hil/dispatch", { repository: "acme/app", workflow: "run-checks.yml" }))
        .status,
      202,
    );
    assert.equal(
      (
        await post("/api/ad-hoc/dispatch", {
          repository: "acme/app",
          mode: "readonly",
          capability: "simplify-code",
        })
      ).status,
      202,
    );
    assert.equal(
      (
        await post("/api/hil/signal", {
          repository: "acme/app",
          targetKind: "pull_request",
          targetNumber: 12,
          action: "add-label",
          label: "do-not-merge",
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await post("/api/hil/issue", {
          repository: "acme/app",
          title: "Track write-through SSE",
          body: "body",
          labels: [],
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await post("/api/hil/async-resume", {
          repository: "acme/app",
          targetKind: "pull_request",
          targetNumber: 12,
          decision: "approve",
          comment: "Ship it",
        })
      ).status,
      200,
    );
    shouldThrowOnRefresh = true;
    assert.equal(
      (await post("/api/hil/rerun-job", { repository: "acme/app", jobId: 9001 })).status,
      202,
    );
    assert.equal(
      (await post("/api/hil/cancel-run", { repository: "acme/app", runId: 501 })).status,
      202,
    );

    assert.equal(refreshedRepos.length, 7);
    assert.ok(refreshedRepos.every((r) => r === "acme/app"));

    const mutationStream = await readChunksUntil(
      reader,
      (buf) =>
        buf.includes("hil-create-issue") &&
        buf.includes("hil-async-resume") &&
        buf.includes("hil-rerun-job") &&
        buf.includes("hil-cancel-run"),
    );
    assert.match(mutationStream, /hil-create-issue/u);
    assert.match(mutationStream, /hil-async-resume/u);
    assert.match(mutationStream, /hil-rerun-job/u);
    assert.match(mutationStream, /hil-cancel-run/u);
    assert.doesNotMatch(
      mutationStream,
      /event: snapshot\.updated/u,
      "mutations must not emit premature snapshot.updated before a real snapshot changes",
    );
    const dataLines = mutationStream
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>);
    assert.ok(dataLines.length >= 7, "expected at least 7 emitted HIL lifecycle SSE events");
    for (const rawEvent of dataLines) {
      const parsed = parseLifecycleEvent(rawEvent);
      assert.equal(parsed.schemaVersion, 1);
      assert.ok(parsed.traceparent.length > 0);
      assert.ok(parsed.runRef.id.length > 0);
    }

    observedAt = "2026-12-26T22:01:00Z";
    cycleCount = 2;
    server.notifySnapshotUpdated();
    const pushedStream = await readChunksUntil(reader, (buf) =>
      buf.includes("2026-12-26T22:01:00Z"),
    );
    assert.match(pushedStream, /event: snapshot\.updated/u);
    assert.match(pushedStream, /2026-12-26T22:01:00Z/u);
  } finally {
    sseAc.abort();
    reader.releaseLock();
    await server.close();
  }
});
