import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { runCli } from "./cli.ts";
import { bridgeDaemonEventsToSse } from "./cli-live-events.ts";
import { isMergeQueueExpectedFromCapabilities, loadMonitorConfig } from "./slices/daemon/index.ts";
import { buildDashboardViewModel, renderMonitor } from "./slices/dashboard/index.ts";
import { parseQuery } from "./slices/dashboard/query.ts";
import { pulls } from "./slices/dashboard/work.ts";
import { synthesizeRunResult } from "./slices/web-ui/snapshot-run-inspector.ts";
import { collectRunsFromSnapshot } from "./slices/web-ui/snapshot-runs.ts";

const ENCODED_CONFIG = Buffer.from(JSON.stringify({ schemaVersion: 1 }), "utf8").toString("base64");
const PERSONAL_ROUTES: readonly (readonly [string, unknown])[] = [
  [
    "/user/repos?",
    [
      {
        name: "personal-svc",
        owner: { login: "alice", type: "User" },
        private: true,
        visibility: "private",
        archived: false,
        disabled: false,
        default_branch: "main",
      },
    ],
  ],
  ["/contents/automation.json", { encoding: "base64", content: ENCODED_CONFIG }],
  ["/actions/workflows", { workflows: [] }],
  ["/labels", []],
  ["/pulls?", []],
  ["/issues?", []],
  ["/actions/runs", { workflow_runs: [] }],
  ["/actions/artifacts", { artifacts: [] }],
];

function respondForPersonalMockRoute(url: string): Response | null {
  if (url.endsWith("/user"))
    return new Response(JSON.stringify({ login: "alice" }), { status: 200 });
  if (url.includes("/rules/branches/main")) return new Response("not found", { status: 404 });
  for (const [needle, payload] of PERSONAL_ROUTES) {
    if (url.includes(needle)) return new Response(JSON.stringify(payload), { status: 200 });
  }
  return null;
}

test("CLI status supports --user, --github-host, and --api-version with zero org-only issueFields calls", async () => {
  const seenUrls: string[] = [];
  const seenVersions: (string | undefined)[] = [];
  const seenQueries: string[] = [];

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const hdrs = (init?.headers ?? {}) as Record<string, string>;
    seenUrls.push(url);
    seenVersions.push(hdrs["x-github-api-version"]);

    const canned = respondForPersonalMockRoute(url);
    if (canned) return canned;
    if (url.endsWith("/graphql")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
      seenQueries.push(body.query ?? "");
      return new Response(
        JSON.stringify({
          data: {
            repository: {
              issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            },
          },
        }),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  };

  const res = await runCli(
    [
      "status",
      "--user",
      "alice",
      "--github-host",
      "acme.ghe.com",
      "--api-version",
      "2026-03-10",
      "--json",
    ],
    { fetchImpl, token: "test-token", observedAt: "2026-04-10T00:00:00.000Z" },
  );

  assert.equal(res.exitCode, 0);
  const parsed = JSON.parse(res.stdout) as { summary: { repoCount: number } };
  assert.equal(parsed.summary.repoCount, 1);
  assert.ok(seenUrls.every((u) => u.startsWith("https://api.acme.ghe.com/")));
  assert.ok(seenVersions.every((v) => v === "2026-03-10"));
  assert.ok(!seenUrls.some((u) => u.includes("/repos/alice/standards")));
  assert.ok(seenQueries.every((q) => !q.includes("issueFieldValues")));
});

test("config githubHost on another host never receives GH_TOKEN and stops with a clear error", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-host-token-"));
  const savedEnv = { ...process.env };
  t.after(() => {
    process.env = savedEnv;
    rmSync(dir, { recursive: true, force: true });
  });
  const githubToken = ["ghp", "githubcomonly9999999999"].join("_");
  process.env.GH_TOKEN = githubToken;
  delete process.env.GH_ENTERPRISE_TOKEN;

  const configPath = path.join(dir, "monitor.json");
  writeFileSync(
    configPath,
    JSON.stringify({ githubHost: "git.other.example", users: ["alice"] }),
    "utf8",
  );
  const seenAuth: (string | undefined)[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    seenAuth.push(((init?.headers ?? {}) as Record<string, string>).authorization);
    return respondForPersonalMockRoute(String(input)) ?? new Response("not found", { status: 404 });
  };
  const run = () => runCli(["status", "--config", configPath, "--json"], { fetchImpl });

  const refusal = await run().then(
    () => null,
    (error: unknown) => error,
  );
  assert.deepEqual(seenAuth, []);
  assert.ok(refusal instanceof Error);
  assert.match(refusal.message, /git\.other\.example.*GH_ENTERPRISE_TOKEN.*--token-cmd/u);
  assert.ok(!refusal.message.includes(githubToken));

  process.env.GH_ENTERPRISE_TOKEN = "enterprise-tok";
  assert.equal((await run()).exitCode, 0);
  assert.ok(seenAuth.length > 0);
  assert.ok(seenAuth.every((auth) => auth === "Bearer enterprise-tok"));
});

test("loadMonitorConfig accepts multi-scope and host fields while still rejecting tokenCmd", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-multi-cfg-"));
  try {
    const validPath = path.join(dir, "monitor.json");
    writeFileSync(
      validPath,
      JSON.stringify({
        orgs: ["org-a", "org-b"],
        users: ["alice"],
        enterprise: "acme-ent",
        enterprises: ["acme-ent", "beta-ent"],
        githubHost: "acme.ghe.com",
        apiVersion: "2026-03-10",
        registryReposByOwner: { "org-a": "org-a/custom-standards" },
        repositories: [{ owner: "org-a", repo: "app" }],
      }),
      "utf8",
    );
    const loaded = loadMonitorConfig(validPath);
    assert.deepEqual(loaded.orgs, ["org-a", "org-b"]);
    assert.deepEqual(loaded.users, ["alice"]);
    assert.equal(loaded.enterprise, "acme-ent");
    assert.deepEqual(loaded.enterprises, ["acme-ent", "beta-ent"]);
    assert.equal(loaded.githubHost, "acme.ghe.com");
    assert.equal(loaded.apiVersion, "2026-03-10");
    assert.deepEqual(loaded.registryReposByOwner, { "org-a": "org-a/custom-standards" });

    const badPath = path.join(dir, "bad.json");
    writeFileSync(badPath, JSON.stringify({ tokenCmd: "echo secret" }), "utf8");
    assert.throws(() => loadMonitorConfig(badPath), RangeError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("webBaseUrl threads cleanly into dashboard work links, snapshot-runs, snapshot-run-inspector, and SSE events", () => {
  const webBaseUrl = "https://acme.ghe.com";
  const snapshot = {
    status: {
      schemaVersion: 1 as const,
      observedAt: "2026-04-10T00:00:00.000Z",
      summary: {
        repoCount: 1,
        totalPrs: 1,
        readyPrs: 1,
        waitingPrs: 0,
        blockedPrs: 0,
        ciRegressions: 0,
        ownerGatePendingPrs: 0,
      },
      repositories: [
        {
          repository: "acme/app",
          observedAt: "2026-04-10T00:00:00.000Z",
          prCount: 1,
          readyCount: 1,
          waitingCount: 0,
          blockedCount: 0,
          frontierPr: 42,
          ciRegressions: [],
          ownerGatePendingPrs: [],
          openReadyIssues: 0,
          activeWipSlots: 1,
          maxConcurrent: 2,
          verdicts: [
            {
              number: 42,
              headSha: "abc1234",
              status: "WAITING" as const,
              exitCode: 6 as const,
              pendingChecks: [],
              ownerGatePending: false,
            },
          ],
        },
      ],
    },
    collector: {
      discoveryMode: "enterprise" as const,
      webBaseUrl,
      errors: [],
    },
    recentRuns: [
      {
        runId: "9001",
        repository: "acme/app",
        stage: "review",
        status: "completed",
        entityKind: "pr",
        entityId: "42",
        recordedAt: "2026-04-10T00:00:00.000Z",
      },
    ],
  };

  const vm = buildDashboardViewModel(snapshot);
  const prListing = pulls(vm, parseQuery(new URLSearchParams({ view: "pulls" })));
  assert.equal(prListing.rows[0]?.fields["GitHub PR"], "https://acme.ghe.com/acme/app/pull/42");

  const matrixHtml = renderMonitor(vm, new URLSearchParams("view=repos&open=acme/app"));
  assert.match(matrixHtml, /data-menu-url="https:\/\/acme\.ghe\.com\/acme\/app"/u);
  assert.match(matrixHtml, /data-item-url="https:\/\/acme\.ghe\.com\/acme\/app"/u);

  const runs = collectRunsFromSnapshot({
    ...vm.snapshot,
    collector: { discoveryMode: "enterprise", webBaseUrl, errors: [] },
    recentRuns: snapshot.recentRuns,
  });
  const runSummary = runs.get("9001");
  assert.equal(runSummary?.runUrl, "https://acme.ghe.com/acme/app/actions/runs/9001");
  assert.equal(runSummary?.changeRef?.url, "https://acme.ghe.com/acme/app/pull/42");

  const synthesized = synthesizeRunResult({
    runId: "9002",
    repository: "acme/app",
    summary: null,
    spans: [],
    lifecycleEvents: [{ changeRef: { provider: "github", id: "42" }, status: "completed" }],
    remoteJobs: null,
    webBaseUrl,
  });
  assert.equal(synthesized?.runUrl, "https://acme.ghe.com/acme/app/actions/runs/9002");
  assert.equal(
    (synthesized?.changeRef as { url?: string } | undefined)?.url,
    "https://acme.ghe.com/acme/app/pull/42",
  );

  const emitter = new EventEmitter();
  const emitted: Record<string, unknown>[] = [];
  const unsub = bridgeDaemonEventsToSse(
    emitter,
    (payload) => {
      emitted.push(payload as Record<string, unknown>);
      return null;
    },
    { webBaseUrl },
  );
  emitter.emit("update", { status: snapshot.status, collector: { cycleCount: 1, webBaseUrl } });
  emitter.emit("cycle-error", { message: "transient", observedAt: "2026-04-10T00:01:00.000Z" });
  unsub();

  assert.equal(
    (emitted[0]?.changeRef as { url?: string } | undefined)?.url,
    "https://acme.ghe.com/acme/app/pull/42",
  );
  assert.equal((emitted[1]?.runRef as { url?: string } | undefined)?.url, "https://acme.ghe.com");
});

test("isMergeQueueExpectedFromCapabilities distinguishes probed rulesets from unprobed fallback", () => {
  assert.equal(isMergeQueueExpectedFromCapabilities(undefined), null);
  assert.equal(
    isMergeQueueExpectedFromCapabilities({
      repository: "acme/app",
      visibility: "private",
      ownerType: "Organization",
      hasMergeQueue: false,
      requiredStatusChecks: [],
      supportsIssueFields: true,
      rulesetProbed: false,
    }),
    null,
  );
  assert.equal(
    isMergeQueueExpectedFromCapabilities({
      repository: "acme/app",
      visibility: "internal",
      ownerType: "Organization",
      hasMergeQueue: true,
      requiredStatusChecks: ["CI"],
      supportsIssueFields: true,
      rulesetProbed: true,
    }),
    true,
  );
});

test("offline bottlenecks and dashboard link runs on the configured GitHub host", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-offline-host-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = path.join(dir, "events.jsonl");
  const config = path.join(dir, "config.json");
  const html = path.join(dir, "dashboard.html");
  const records = [
    { kind: "perf-check", repository: "acme/app", runId: 11, jobName: "build", durationMs: 9e5 },
    { kind: "lane-outcome", repository: "acme/app", runId: "12", failureClass: "max-turns" },
  ];
  writeFileSync(events, records.map((rec) => JSON.stringify(rec)).join("\n"));
  writeFileSync(config, JSON.stringify({ githubHost: "ghe.example.com" }));

  const runtime = { token: null, observedAt: "2026-12-20T05:00:00Z" };
  const linkedRuns = (text: string) =>
    [...new Set(text.match(/https:\/\/[^"\s]+\/actions\/runs\/\d+/gu))].sort((a, b) =>
      a.localeCompare(b),
    );
  const bottleneckLinks = async (...flags: string[]) =>
    linkedRuns((await runCli(["bottlenecks", "--telemetry", events, ...flags], runtime)).stdout);
  const dashboardLinks = async (...flags: string[]) => {
    await runCli(["dashboard", "--output", html, ...flags], runtime);
    return linkedRuns(readFileSync(html, "utf8"));
  };

  const onHost = ["11", "12"].map((id) => `https://ghe.example.com/acme/app/actions/runs/${id}`);
  assert.deepEqual(await bottleneckLinks("--github-host", "ghe.example.com"), onHost);
  assert.deepEqual(await bottleneckLinks("--config", config), onHost);
  assert.deepEqual(await bottleneckLinks(), [
    "https://github.com/acme/app/actions/runs/11",
    "https://github.com/acme/app/actions/runs/12",
  ]);
  assert.deepEqual(await dashboardLinks("--telemetry", events, "--config", config), [onHost[0]]);
  assert.deepEqual(await dashboardLinks("--input", events, "--config", config), [onHost[0]]);
});

test("a served offline dashboard links runs and pull requests on the configured GitHub host", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-served-host-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = path.join(dir, "events.jsonl");
  const span = {
    kind: "lane-outcome",
    repository: "acme/app",
    recordedAt: "2026-12-20T04:00:00Z",
    durationMs: 1000,
    traceId: "10000000000000000000000000000001",
    entityKind: "pr",
    entityId: "7",
  };
  const records = [
    { ...span, spanId: "1000000000000001", runId: "21", lane: "review" },
    { ...span, spanId: "1000000000000002", runId: "22", lane: "triage", failureClass: "max-turns" },
  ];
  writeFileSync(events, records.map((rec) => JSON.stringify(rec)).join("\n"));

  const servedLinks = async (...flags: string[]) => {
    const served = await runCli(
      ["dashboard", "--serve", "--port", "0", "--telemetry", events, ...flags],
      { token: null, observedAt: "2026-12-20T05:00:00Z" },
    );
    t.after(() => served.close?.());
    const { url } = JSON.parse(served.stdout) as { readonly url: string };
    const body = (await (await fetch(`${url}/api/runs`)).json()) as {
      readonly runs: readonly {
        readonly runId: string;
        readonly runUrl: string;
        readonly changeRef: { readonly url: string } | null;
      }[];
    };
    return Object.fromEntries(body.runs.map((r) => [r.runId, [r.runUrl, r.changeRef?.url]]));
  };
  const linksOn = (host: string) => ({
    "21": [`https://${host}/acme/app/actions/runs/21`, `https://${host}/acme/app/pull/7`],
    "22": [`https://${host}/acme/app/actions/runs/22`, `https://${host}/acme/app/pull/7`],
  });

  assert.deepEqual(
    await servedLinks("--github-host", "ghe.example.com"),
    linksOn("ghe.example.com"),
  );
  assert.deepEqual(await servedLinks(), linksOn("github.com"));
});
