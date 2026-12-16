import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  createGitHubEtagClient,
  createGitHubRepoConfigProvider,
  createMonitorDaemon,
  discoverOrgRepositories,
  loadMonitorConfig,
  parseTokenCommand,
  resolveGitHubToken,
  scrubToken,
  summarizeAutomationConfig,
} from "./index.ts";

const SHA = "c".repeat(40);

test("ETag client sends If-None-Match, reuses body on 304 Not Modified, and backs off on x-ratelimit-reset", async () => {
  const seenHeaders: Record<string, string>[] = [];
  const sleeps: number[] = [];
  let now = 1_700_000_000_000;
  let step = 0;

  const client = createGitHubEtagClient({
    token: "ghs_supersecret1234567890",
    nowMs: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    fetchImpl: async (_url, init) => {
      seenHeaders.push((init?.headers ?? {}) as Record<string, string>);
      step += 1;
      if (step === 1) {
        return new Response(JSON.stringify([{ number: 42 }]), {
          status: 200,
          headers: {
            etag: '"abc-123"',
            "x-ratelimit-limit": "5000",
            "x-ratelimit-remaining": "4999",
          },
        });
      }
      if (step === 2) {
        return new Response(null, {
          status: 304,
          headers: {
            etag: '"abc-123"',
            "x-ratelimit-limit": "5000",
            "x-ratelimit-remaining": "4999",
          },
        });
      }
      if (step === 3) {
        return new Response("{}", {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(Math.floor((now + 4000) / 1000)),
          },
        });
      }
      return new Response(JSON.stringify([{ number: 43 }]), {
        status: 200,
        headers: {
          etag: '"def-456"',
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": "4998",
        },
      });
    },
  });

  const first = await client.getJson("/repos/org/demo/pulls");
  assert.equal(first.status, 200);
  assert.equal(first.fromCache, false);
  assert.deepEqual(first.data, [{ number: 42 }]);

  const second = await client.getJson("/repos/org/demo/pulls");
  assert.equal(second.status, 304);
  assert.equal(second.fromCache, true);
  assert.deepEqual(second.data, [{ number: 42 }]);
  assert.equal(seenHeaders[1]?.["if-none-match"], '"abc-123"');
  assert.equal(client.getBudgetState().peakUtilizationRatio < 0.5, true);

  const third = await client.getJson("/repos/org/demo/pulls");
  assert.equal(third.status, 200);
  assert.deepEqual(third.data, [{ number: 43 }]);
  assert.equal(sleeps.length, 1);
  assert.equal(sleeps[0], 5000);

  const budget = client.getBudgetState();
  assert.equal(budget.notModifiedHits, 1);
  assert.equal(budget.remaining, 4998);
});

test("resolveGitHubToken honors GH_TOKEN and gh-token-exec seam, and scrubToken redacts secrets", () => {
  const fromEnv = resolveGitHubToken({
    env: { GH_TOKEN: "ghp_secret999999999999999999" },
  });
  assert.equal(fromEnv.source, "env");
  assert.equal(
    scrubToken("failed with ghp_secret999999999999999999", fromEnv.token),
    "failed with [REDACTED]",
  );

  const fromSeam = resolveGitHubToken({
    env: {},
    execFile: () => "ghs_seamtoken1234567890\n",
  });
  assert.equal(fromSeam.source, "gh-token-exec");
  assert.equal(fromSeam.token, "ghs_seamtoken1234567890");
});

test("createMonitorDaemon updates multi-repo state on cycle and event wakeups", async () => {
  const daemon = createMonitorDaemon({
    repos: [{ owner: "org", repo: "app" }],
    token: null,
    fetchImpl: async (url) => {
      const target = String(url);
      if (
        target.endsWith(
          "/pulls?state=open&sort=updated&direction=desc&per_page=50",
        )
      ) {
        return new Response(
          JSON.stringify([
            {
              number: 88,
              head: { sha: SHA },
              base: { ref: "main" },
              draft: false,
            },
          ]),
          {
            status: 200,
            headers: {
              etag: '"pr-1"',
              "x-ratelimit-limit": "5000",
              "x-ratelimit-remaining": "4990",
            },
          },
        );
      }
      if (target.endsWith("/pulls/88")) {
        return new Response(JSON.stringify({ number: 88, mergeable: true }), {
          status: 200,
        });
      }
      if (target.endsWith("/pulls/88/reviews?per_page=100")) {
        return new Response(
          JSON.stringify([{ user: { login: "owner" }, state: "APPROVED" }]),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          check_runs: [
            { name: "CI Status", status: "completed", conclusion: "success" },
          ],
        }),
        { status: 200 },
      );
    },
  });

  const state = await daemon.runCycle();
  assert.equal(state.status.summary.repoCount, 1);
  assert.equal(state.status.summary.waitingPrs, 1);
  assert.ok(
    state.status.repositories[0]?.gaps?.some((g) => g.source === "Threads"),
  );
  daemon.stop();
});

test("createMonitorDaemon preserves UNKNOWN mergeability, detects GraphQL blockers, and survives failed background cycles", async () => {
  let failCycle = false;
  let mergeableState: string | null = null;

  const daemon = createMonitorDaemon({
    repos: [{ owner: "org", repo: "app" }],
    token: "test-auth-value",
    fetchImpl: async (url) => {
      if (failCycle) {
        return new Response("down", { status: 404 });
      }
      const target = String(url);
      if (
        target.endsWith(
          "/pulls?state=open&sort=updated&direction=desc&per_page=50",
        )
      ) {
        return new Response(
          JSON.stringify([
            {
              number: 90,
              head: { sha: SHA },
              base: { ref: "main" },
              draft: false,
            },
          ]),
          { status: 200 },
        );
      }
      if (target.endsWith("/graphql")) {
        return new Response(
          JSON.stringify({
            data: {
              repository: {
                pullRequests: {
                  nodes: [
                    {
                      number: 90,
                      headRefOid: SHA,
                      mergeable: mergeableState ?? "UNKNOWN",
                      reviewDecision: "CHANGES_REQUESTED",
                      reviewThreads: {
                        nodes: [
                          {
                            id: "PRRT_1",
                            isResolved: false,
                            isOutdated: false,
                            path: "src/index.mjs",
                          },
                        ],
                      },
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
        JSON.stringify({
          check_runs: [
            { name: "CI Status", status: "completed", conclusion: "success" },
          ],
        }),
        { status: 200 },
      );
    },
  });

  const initial = await daemon.start();
  assert.equal(initial.status.summary.readyPrs, 0);
  assert.equal(initial.status.summary.blockedPrs, 1);

  const cycleErrors: unknown[] = [];
  daemon.events.on("cycle-error", (err) => {
    cycleErrors.push(err);
  });
  failCycle = true;
  const cycleErrorPromise = once(daemon.events, "cycle-error");
  daemon.triggerEvent("test-failure");
  await cycleErrorPromise;
  assert.equal(cycleErrors.length, 1);
  assert.match(daemon.getState().lastError ?? "", /GitHub API HTTP 404/u);
  assert.equal(daemon.getState().status.summary.blockedPrs, 1);

  failCycle = false;
  mergeableState = "CONFLICTING";
  const recovered = await daemon.runCycle();
  assert.equal(recovered.lastError, null);
  assert.equal(recovered.errors.length, 0);
  assert.equal(recovered.status.summary.blockedPrs, 1);
  daemon.stop();
});

test("createMonitorDaemon isolates per-repo fetchRepo failures and retains prior good snapshots", async () => {
  let failBroken = false;
  const daemon = createMonitorDaemon({
    repos: [
      { owner: "org", repo: "ok", maxConcurrent: 6 },
      { owner: "org", repo: "flaky" },
    ],
    token: null,
    fetchRepo: async (target, observedAt) => {
      if (target.repo === "flaky" && failBroken) {
        throw new Error("transient upstream outage");
      }
      return {
        owner: target.owner,
        repo: target.repo,
        observedAt,
        prs: [],
        maxConcurrent: target.maxConcurrent ?? 4,
      };
    },
  });

  const first = await daemon.runCycle();
  assert.equal(first.status.summary.repoCount, 2);
  assert.equal(first.errors.length, 0);

  failBroken = true;
  const partial = await daemon.runCycle();
  assert.equal(partial.status.summary.repoCount, 2);
  assert.equal(partial.errors.length, 1);
  assert.equal(partial.errors[0]?.repository, "org/flaky");
  assert.match(partial.errors[0]?.message ?? "", /transient upstream outage/u);
  daemon.stop();
});

test("createMonitorDaemon marks PR with unknown REST mergeability as WAITING rather than READY", async () => {
  const daemon = createMonitorDaemon({
    repos: [{ owner: "org", repo: "app" }],
    token: null,
    fetchImpl: async (url) => {
      const target = String(url);
      if (
        target.endsWith(
          "/pulls?state=open&sort=updated&direction=desc&per_page=50",
        )
      ) {
        return new Response(
          JSON.stringify([
            {
              number: 91,
              head: { sha: SHA },
              base: { ref: "main" },
              draft: false,
            },
          ]),
          { status: 200 },
        );
      }
      if (target.endsWith("/pulls/91")) {
        return new Response(JSON.stringify({ number: 91, mergeable: null }), {
          status: 200,
        });
      }
      if (target.endsWith("/pulls/91/reviews?per_page=100")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          check_runs: [
            { name: "CI Status", status: "completed", conclusion: "success" },
          ],
        }),
        { status: 200 },
      );
    },
  });

  const state = await daemon.runCycle();
  assert.equal(state.status.summary.readyPrs, 0);
  assert.equal(state.status.summary.waitingPrs, 1);
  daemon.stop();
});

test("resolveGitHubToken enforces --token-cmd failure, gh-token-exec policy refusal, ENOENT/opt-in gh fallback, and config-file tokenCmd rejection", () => {
  assert.deepEqual(parseTokenCommand('gh auth "token"'), [
    "gh",
    "auth",
    "token",
  ]);
  assert.throws(() => parseTokenCommand('gh "unterminated'), RangeError);

  const cmdToken = ["ghs", "fromcmdtoken1234567890"].join("_");
  const fromCmd = resolveGitHubToken({
    env: {},
    tokenCmd: "custom-vault read github-token",
    execFile: (file, args) => {
      assert.equal(file, "custom-vault");
      assert.deepEqual(args, ["read", "github-token"]);
      return `${cmdToken}\n`;
    },
  });
  assert.equal(fromCmd.source, "token-cmd");
  assert.equal(fromCmd.token, cmdToken);

  const envFallbackToken = ["ghp", "shouldnotuse9999999999"].join("_");
  const cmdFailed = resolveGitHubToken({
    env: { GH_TOKEN: envFallbackToken },
    tokenCmd: "custom-vault read github-token",
    execFile: () => {
      throw new Error("vault exit 1");
    },
  });
  assert.equal(cmdFailed.source, "token-cmd-failed");
  assert.equal(cmdFailed.token, null);

  let ghCalledOnPolicyRefusal = false;
  const refusedByBroker = resolveGitHubToken({
    env: {},
    execFile: (file) => {
      if (file === "gh-token-exec") return "";
      ghCalledOnPolicyRefusal = true;
      return ["gho", "unexpected9999999999"].join("_");
    },
  });
  assert.equal(ghCalledOnPolicyRefusal, false);
  assert.equal(refusedByBroker.source, "unauthenticated");
  assert.equal(refusedByBroker.token, null);

  const cliToken = ["gho", "directcli1234567890"].join("_");
  const fromGhOptIn = resolveGitHubToken({
    env: { AUTOMATION_CONSOLE_ALLOW_GH_AUTH_FALLBACK: "1" },
    execFile: (file, args) => {
      if (file === "gh-token-exec") return "";
      assert.equal(file, "gh");
      assert.deepEqual(args, ["auth", "token"]);
      return `${cliToken}\n`;
    },
  });
  assert.equal(fromGhOptIn.source, "gh-auth-token");
  assert.equal(fromGhOptIn.token, cliToken);

  const fromGhFallback = resolveGitHubToken({
    env: {},
    execFile: (file, args) => {
      if (file === "gh-token-exec") {
        const err = new Error("spawn gh-token-exec ENOENT");
        Object.assign(err, { code: "ENOENT" });
        throw err;
      }
      assert.equal(file, "gh");
      assert.deepEqual(args, ["auth", "token"]);
      return `${cliToken}\n`;
    },
  });
  assert.equal(fromGhFallback.source, "gh-auth-token");
  assert.equal(fromGhFallback.token, cliToken);

  const fromEmptyGhFallback = resolveGitHubToken({
    env: { GH_TOKEN: "   ", GITHUB_TOKEN: "ghp_fallbackToken123" },
    execFile: () => {
      throw new Error("should not invoke fallback command");
    },
  });
  assert.equal(fromEmptyGhFallback.source, "env");
  assert.equal(fromEmptyGhFallback.token, "ghp_fallbackToken123");

  const dir = mkdtempSync(path.join(os.tmpdir(), "automation-console-cfg-"));
  try {
    const badCfgPath = path.join(dir, "monitor.json");
    writeFileSync(
      badCfgPath,
      JSON.stringify({ org: "acme", tokenCmd: "echo nope" }),
    );
    assert.throws(
      () => loadMonitorConfig(badCfgPath),
      /tokenCmd is not allowed in monitor config files/u,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("summarizeAutomationConfig and discoverOrgRepositories adapt to valid, divergent, and missing automation.json with ETag caching", async () => {
  const validConfig = JSON.stringify({
    schemaVersion: 1,
    compute: { agentRunner: "ubuntu-24.04" },
    stages: {
      "work-triage": { enabled: true },
      "work-implementation": { enabled: true },
      "code-review": { enabled: true },
      "security-review": { enabled: true },
      "merge-risk": { enabled: false },
    },
    execution: {
      defaultHarness: "claude-code",
      stages: {
        "security-review": { harness: "codex-cli", model: "gpt-5" },
      },
    },
    workAdmission: {
      enabled: true,
      lowWater: 2,
      highWater: 6,
    },
  });
  const divergentConfig = JSON.stringify({
    schemaVersion: 1,
    reviewers: ["platform-team", "sec-bot"],
    stages: {
      "work-implementation": { enabled: true },
      "code-review": { enabled: true },
    },
    execution: { defaultHarness: "gemini-cli" },
    workAdmission: { enabled: true, lowWater: 1, highWater: 3 },
  });

  const validSummary = summarizeAutomationConfig(
    "acme/alpha",
    validConfig,
  ).summary;
  assert.equal(validSummary.hasAutomationConfig, true);
  assert.equal(validSummary.configValid, true);
  assert.equal(validSummary.conwipEnabled, true);
  assert.equal(validSummary.conwipLowWater, 2);
  assert.equal(validSummary.conwipHighWater, 6);
  assert.equal(validSummary.defaultAdapter, "claude-code");
  assert.ok(validSummary.enabledStages.includes("work-implementation"));
  assert.ok(
    validSummary.configuredReviewers.includes(
      "security-review:codex-cli/gpt-5",
    ),
  );

  const divergentSummary = summarizeAutomationConfig(
    "acme/beta",
    divergentConfig,
  ).summary;
  assert.equal(divergentSummary.hasAutomationConfig, true);
  assert.equal(divergentSummary.configValid, false);
  assert.ok(divergentSummary.configError !== null);
  assert.equal(divergentSummary.conwipHighWater, 3);
  assert.equal(divergentSummary.defaultAdapter, "gemini-cli");
  assert.ok(divergentSummary.configuredReviewers.includes("platform-team"));

  let inFlight = 0;
  let maxInFlight = 0;
  let orgCalls = 0;

  const client = createGitHubEtagClient({
    token: "test-token",
    fetchImpl: async (url, init) => {
      const target = String(url);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;

      if (target.includes("/orgs/acme/repos")) {
        orgCalls += 1;
        if (headers["if-none-match"] === '"org-v1"') {
          return new Response(null, {
            status: 304,
            headers: {
              etag: '"org-v1"',
              "x-ratelimit-limit": "5000",
              "x-ratelimit-remaining": "4995",
            },
          });
        }
        return new Response(
          JSON.stringify([
            {
              name: "alpha",
              owner: { login: "acme" },
              archived: false,
              disabled: false,
              default_branch: "main",
            },
            {
              name: "beta",
              owner: { login: "acme" },
              archived: false,
              disabled: false,
              default_branch: "main",
            },
            {
              name: "no-automation",
              owner: { login: "acme" },
              archived: false,
              disabled: false,
              default_branch: "main",
            },
            {
              name: "legacy-archived",
              owner: { login: "acme" },
              archived: true,
              disabled: false,
              default_branch: "main",
            },
          ]),
          {
            status: 200,
            headers: {
              etag: '"org-v1"',
              "x-ratelimit-limit": "5000",
              "x-ratelimit-remaining": "4995",
            },
          },
        );
      }
      if (target.endsWith("/repos/acme/alpha/contents/automation.json")) {
        return new Response(
          JSON.stringify({
            encoding: "base64",
            content: Buffer.from(validConfig, "utf8").toString("base64"),
          }),
          { status: 200, headers: { etag: '"alpha-cfg"' } },
        );
      }
      if (target.endsWith("/repos/acme/beta/contents/automation.json")) {
        return new Response(
          JSON.stringify({
            encoding: "base64",
            content: Buffer.from(divergentConfig, "utf8").toString("base64"),
          }),
          { status: 200, headers: { etag: '"beta-cfg"' } },
        );
      }
      return new Response(JSON.stringify({ message: "Not Found" }), {
        status: 404,
      });
    },
  });

  const provider = createGitHubRepoConfigProvider(client);
  const first = await discoverOrgRepositories({
    client,
    org: "acme",
    configProvider: provider,
    concurrency: 2,
  });

  assert.equal(first.scannedRepoCount, 4);
  assert.equal(first.activeRepoCount, 3);
  assert.equal(first.skippedWithoutConfig, 1);
  assert.deepEqual(
    first.repositories.map((r) => `${r.owner}/${r.repo}`),
    ["acme/alpha", "acme/beta"],
  );
  assert.equal(first.repositories[0]?.maxConcurrent, undefined);
  assert.equal(first.repositories[1]?.maxConcurrent, undefined);
  assert.equal(first.conventions[0]?.conwipHighWater, 6);
  assert.equal(first.conventions[1]?.conwipHighWater, 3);
  assert.equal(first.conventions.length, 2);
  assert.ok(maxInFlight <= 2);

  const second = await discoverOrgRepositories({
    client,
    org: "acme",
    configProvider: provider,
    concurrency: 2,
  });
  assert.equal(orgCalls, 2);
  assert.equal(second.repositories.length, 2);
  assert.ok(client.getBudgetState().notModifiedHits >= 1);
});

test("createMonitorDaemon with --org fetches PR ages, agent-ready issues, and conventions", async () => {
  const cfg = JSON.stringify({
    schemaVersion: 1,
    stages: {
      "work-triage": { enabled: true },
      "work-implementation": { enabled: true },
      "code-review": { enabled: true },
    },
    workAdmission: { enabled: true, lowWater: 2, highWater: 5 },
  });

  const daemon = createMonitorDaemon({
    repos: [],
    org: "acme",
    token: "ghs_org_monitor_token",
    nowMs: () => Date.parse("2026-12-05T12:00:00Z"),
    fetchImpl: async (url, init) => {
      const target = String(url);
      if (target.includes("/orgs/acme/repos")) {
        return new Response(
          JSON.stringify([
            {
              name: "svc",
              owner: { login: "acme" },
              archived: false,
              default_branch: "main",
            },
          ]),
          {
            status: 200,
            headers: {
              "x-ratelimit-limit": "5000",
              "x-ratelimit-remaining": "4900",
            },
          },
        );
      }
      if (target.endsWith("/repos/acme/svc/contents/automation.json")) {
        return new Response(
          JSON.stringify({
            encoding: "base64",
            content: Buffer.from(cfg, "utf8").toString("base64"),
          }),
          { status: 200 },
        );
      }
      if (
        target.endsWith(
          "/pulls?state=open&sort=updated&direction=desc&per_page=50",
        )
      ) {
        return new Response(
          JSON.stringify([
            {
              number: 101,
              created_at: "2026-12-01T12:00:00Z",
              updated_at: "2026-12-05T10:00:00Z",
              head: { sha: SHA },
              base: { ref: "main" },
              draft: false,
            },
          ]),
          { status: 200 },
        );
      }
      if (target.endsWith("/graphql")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly query: string;
        };
        if (String(body.query).includes("MonitorOpenPrs")) {
          return new Response(
            JSON.stringify({
              data: {
                repository: {
                  pullRequests: {
                    nodes: [
                      {
                        number: 101,
                        headRefOid: SHA,
                        mergeable: "MERGEABLE",
                        reviewDecision: "APPROVED",
                        reviewThreads: {
                          pageInfo: { hasNextPage: false },
                          nodes: [],
                        },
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
          JSON.stringify({
            data: {
              repository: {
                issues: {
                  nodes: [
                    {
                      number: 1,
                      issueFieldValues: {
                        nodes: [
                          {
                            name: "agent-ready",
                            field: { name: "Work status" },
                          },
                        ],
                      },
                    },
                    {
                      number: 2,
                      issueFieldValues: {
                        nodes: [
                          {
                            name: "agent-ready",
                            field: { name: "Work status" },
                          },
                        ],
                      },
                    },
                    {
                      number: 3,
                      issueFieldValues: {
                        nodes: [
                          { name: "backlog", field: { name: "Work status" } },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (target.includes("/issues?")) {
        throw new Error(`unexpected legacy REST issues fetch: ${target}`);
      }
      return new Response(
        JSON.stringify({
          check_runs: [
            { name: "CI Status", status: "completed", conclusion: "success" },
          ],
        }),
        { status: 200 },
      );
    },
  });

  const state = await daemon.runCycle();
  assert.equal(state.status.summary.repoCount, 1);
  assert.equal(state.status.repositories[0]?.openReadyIssues, 2);
  assert.equal(state.status.repositories[0]?.maxConcurrent, 4);
  assert.equal(state.repoConventions[0]?.conwipHighWater, 5);
  assert.equal(state.status.repositories[0]?.oldestPrAgeMs, 4 * 86_400_000);
  assert.equal(state.repoConventions.length, 1);
  assert.equal(state.collector.discoveryMode, "org");
  assert.equal(state.collector.org, "acme");
  assert.equal(
    state.bottlenecks.bottlenecks.some(
      (b) => b.category === "pr-age" && b.severity === "high",
    ),
    true,
  );
  daemon.stop();
});

test("createMonitorDaemon retries failed org discovery next cycle, preserves errored repos on rediscovery, refreshes explicit conventions, and records issue-fetch errors", async () => {
  let orgCalls = 0;
  let orgDown = true;
  let alphaConfigBroken = false;
  let prunedArchived = false;
  let explicitConfigReads = 0;
  const baseCfg = (highWater: number) =>
    JSON.stringify({
      schemaVersion: 1,
      stages: {
        "work-implementation": { enabled: true },
        "code-review": { enabled: true },
      },
      workAdmission: { enabled: true, lowWater: 1, highWater },
    });

  const daemon = createMonitorDaemon({
    repos: [{ owner: "acme", repo: "pinned" }],
    org: "acme",
    token: "ghs_org_retry_token",
    discoveryIntervalCycles: 2,
    fetchImpl: async (url, init) => {
      const target = String(url);
      if (target.includes("/orgs/acme/repos")) {
        orgCalls += 1;
        if (orgDown) {
          return new Response("upstream rejected", { status: 422 });
        }
        return new Response(
          JSON.stringify([
            { name: "alpha", owner: { login: "acme" }, archived: false },
            {
              name: "pruned",
              owner: { login: "acme" },
              archived: prunedArchived,
            },
          ]),
          { status: 200 },
        );
      }
      if (target.endsWith("/repos/acme/alpha/contents/automation.json")) {
        if (alphaConfigBroken) {
          return new Response("transient failure", { status: 422 });
        }
        return new Response(
          JSON.stringify({
            encoding: "base64",
            content: Buffer.from(baseCfg(5), "utf8").toString("base64"),
          }),
          { status: 200 },
        );
      }
      if (target.endsWith("/repos/acme/pruned/contents/automation.json")) {
        return new Response(
          JSON.stringify({
            encoding: "base64",
            content: Buffer.from(baseCfg(4), "utf8").toString("base64"),
          }),
          { status: 200 },
        );
      }
      if (target.endsWith("/repos/acme/pinned/contents/automation.json")) {
        explicitConfigReads += 1;
        return new Response(
          JSON.stringify({
            encoding: "base64",
            content: Buffer.from(
              baseCfg(explicitConfigReads === 1 ? 3 : 7),
              "utf8",
            ).toString("base64"),
          }),
          { status: 200 },
        );
      }
      if (target.endsWith("/graphql")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly variables?: { readonly repo?: string };
        };
        if (body.variables?.repo === "pinned") {
          return new Response("issues unavailable", { status: 422 });
        }
        return new Response(
          JSON.stringify({ data: { repository: { issues: { nodes: [] } } } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    },
  });

  const c1 = await daemon.runCycle();
  assert.equal(orgCalls, 1);
  assert.equal(c1.status.summary.repoCount, 1);
  assert.equal(c1.status.repositories[0]?.maxConcurrent, 4);
  assert.equal(
    c1.repoConventions.find((c) => c.repository === "acme/pinned")
      ?.conwipHighWater,
    3,
  );
  assert.ok(
    c1.errors.some((e) =>
      e.message.includes("agent-ready issues fetch failed"),
    ),
  );

  orgDown = false;
  const c2 = await daemon.runCycle();
  assert.equal(orgCalls, 2);
  assert.deepEqual(
    c2.status.repositories.map((r) => r.repository),
    ["acme/alpha", "acme/pinned", "acme/pruned"],
  );

  alphaConfigBroken = true;
  prunedArchived = true;
  const c3 = await daemon.runCycle();
  assert.equal(orgCalls, 3);
  assert.deepEqual(
    c3.status.repositories.map((r) => r.repository),
    ["acme/alpha", "acme/pinned"],
  );
  const pinnedRepo = c3.status.repositories.find(
    (r) => r.repository === "acme/pinned",
  );
  assert.equal(pinnedRepo?.maxConcurrent, 4);
  assert.equal(
    c3.repoConventions.find((c) => c.repository === "acme/pinned")
      ?.conwipHighWater,
    7,
  );
  assert.ok(c3.errors.some((e) => e.repository === "acme/alpha"));
  daemon.stop();
});

test("createMonitorDaemon fetches repo snapshots with bounded concurrency (default 4) and preserves deterministic repo order", async () => {
  const repos = Array.from({ length: 8 }, (_, idx) => ({
    owner: "acme",
    repo: `svc-${idx + 1}`,
  }));
  let inFlight = 0;
  let maxInFlight = 0;

  const daemon = createMonitorDaemon({
    repos,
    token: null,
    enableLiveTelemetry: false,
    fetchRepo: async (target, observedAt) => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((r) => setTimeout(r, 25));
      inFlight -= 1;
      return {
        owner: target.owner,
        repo: target.repo,
        observedAt,
        prs: [],
      };
    },
  });

  const cyclePromise = daemon.runCycle();
  assert.equal(
    daemon.getState().collector.cycleCount,
    0,
    "cycleCount must remain 0 while cycle #1 is still in flight",
  );
  const state = await cyclePromise;
  assert.equal(state.collector.cycleCount, 1);
  assert.ok(
    maxInFlight > 1 && maxInFlight <= 4,
    `expected bounded concurrency in (1..4], observed peak ${maxInFlight}`,
  );
  assert.deepEqual(
    state.snapshots.map((s) => `${s.owner}/${s.repo}`),
    repos.map((r) => `${r.owner}/${r.repo}`),
  );
  daemon.stop();
});

test("GitHubEtagClient refuses cross-origin Bearer leaks and aborts streaming binary downloads exceeding 10 MiB without Content-Length", async () => {
  const seenAuth: string[] = [];
  const client = createGitHubEtagClient({
    token: "ghs_secretToken123",
    fetchImpl: async (_url, init) => {
      const headers = new Headers(init?.headers);
      const auth = headers.get("authorization");
      if (auth) seenAuth.push(auth);
      let chunksEmitted = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksEmitted += 1;
          if (chunksEmitted <= 12) {
            controller.enqueue(new Uint8Array(1024 * 1024));
          } else {
            controller.close();
          }
        },
      });
      return new Response(body, { status: 200 });
    },
  });

  await assert.rejects(
    () => client.getJson("https://evil.example/exfiltrate"),
    /untrusted origin/u,
  );
  assert.equal(seenAuth.length, 0);

  const downloadBinary = client.downloadBinary;
  assert.ok(downloadBinary);
  await assert.rejects(
    () => downloadBinary("/repos/org/project/actions/artifacts/9/zip"),
    /exceeds maximum size/u,
  );
});

test("createMonitorDaemon populates hadPreviousPassingCi from GraphQL commits and preserves verified passing CI across cycles", async () => {
  const shaA = "a".repeat(40);
  const shaB = "b".repeat(40);
  const shaC = "c".repeat(40);
  const shaD = "d".repeat(40);
  let cycle = 0;

  const daemon = createMonitorDaemon({
    repos: [{ owner: "acme", repo: "regressions", defaultBranch: "main" }],
    token: "ghs_prior_ci_test_token",
    pollIntervalMs: 60_000,
    nowMs: () => Date.parse("2026-12-08T12:00:00Z") + cycle * 60_000,
    fetchImpl: async (url, init) => {
      const target = String(url);
      if (target.includes("/pulls?state=open")) {
        return Response.json([
          {
            number: 11,
            created_at: "2026-12-08T08:00:00Z",
            updated_at: "2026-12-08T11:50:00Z",
            head: { sha: shaB },
            base: { ref: "main" },
            draft: false,
          },
          {
            number: 12,
            created_at: "2026-12-08T08:00:00Z",
            updated_at: "2026-12-08T11:50:00Z",
            head: { sha: shaC },
            base: { ref: "main" },
            draft: false,
          },
          {
            number: 13,
            created_at: "2026-12-08T08:00:00Z",
            updated_at: "2026-12-08T11:50:00Z",
            head: { sha: shaD },
            base: { ref: "main" },
            draft: false,
          },
        ]);
      }
      if (target.endsWith("/graphql")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly query: string;
        };
        if (String(body.query).includes("MonitorOpenPrs")) {
          return Response.json({
            data: {
              repository: {
                pullRequests: {
                  pageInfo: { hasNextPage: false },
                  nodes: [
                    {
                      number: 11,
                      headRefOid: shaB,
                      mergeable: "MERGEABLE",
                      reviewDecision: "APPROVED",
                      ...(cycle === 1
                        ? {
                            commits: {
                              nodes: [
                                {
                                  commit: {
                                    oid: shaA,
                                    statusCheckRollup: { state: "SUCCESS" },
                                  },
                                },
                                {
                                  commit: {
                                    oid: shaB,
                                    statusCheckRollup: { state: "FAILURE" },
                                  },
                                },
                              ],
                            },
                          }
                        : {}),
                      reviewThreads: {
                        pageInfo: { hasNextPage: false },
                        nodes: [],
                      },
                    },
                    {
                      number: 12,
                      headRefOid: shaC,
                      mergeable: "MERGEABLE",
                      reviewDecision: "APPROVED",
                      reviewThreads: {
                        pageInfo: { hasNextPage: false },
                        nodes: [],
                      },
                    },
                    {
                      number: 13,
                      headRefOid: shaD,
                      mergeable: "MERGEABLE",
                      reviewDecision: "APPROVED",
                      reviewThreads: {
                        pageInfo: { hasNextPage: false },
                        nodes: [],
                      },
                    },
                  ],
                },
              },
            },
          });
        }
        return Response.json({
          data: {
            repository: {
              issues: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          },
        });
      }
      if (target.includes(`/commits/${shaB}/check-runs`)) {
        return Response.json({
          total_count: 1,
          check_runs: [
            { name: "CI Status", status: "completed", conclusion: "failure" },
          ],
        });
      }
      if (target.includes(`/commits/${shaC}/check-runs`)) {
        return Response.json({
          total_count: 1,
          check_runs: [
            {
              name: "CI Status",
              status: "completed",
              conclusion: cycle === 1 ? "success" : "failure",
            },
          ],
        });
      }
      if (target.includes(`/commits/${shaD}/check-runs`)) {
        return Response.json({
          total_count: 1,
          check_runs: [
            { name: "CI Status", status: "completed", conclusion: "failure" },
          ],
        });
      }
      if (target.includes("/actions/workflows/")) {
        return new Response("Not Found", { status: 404 });
      }
      if (target.includes("/actions/runs")) {
        return Response.json({ workflow_runs: [] });
      }
      if (target.includes("/actions/artifacts?")) {
        return Response.json({ artifacts: [] });
      }
      return Response.json([]);
    },
  });

  try {
    cycle = 1;
    const first = await daemon.runCycle();
    const firstPr11 = first.snapshots[0]?.prs.find((p) => p.number === 11);
    const firstPr12 = first.snapshots[0]?.prs.find((p) => p.number === 12);
    const firstPr13 = first.snapshots[0]?.prs.find((p) => p.number === 13);
    assert.equal(firstPr11?.hadPreviousPassingCi, true);
    assert.equal(firstPr12?.hadPreviousPassingCi, false);
    assert.equal(firstPr13?.hadPreviousPassingCi, false);
    assert.equal(
      first.bottlenecks.kpiRollup.prCiHoldChurn.rechecksAfterHold,
      1,
    );

    cycle = 2;
    const second = await daemon.runCycle();
    const secondPr11 = second.snapshots[0]?.prs.find((p) => p.number === 11);
    const secondPr12 = second.snapshots[0]?.prs.find((p) => p.number === 12);
    const secondPr13 = second.snapshots[0]?.prs.find((p) => p.number === 13);
    assert.equal(secondPr11?.hadPreviousPassingCi, true);
    assert.equal(secondPr12?.hadPreviousPassingCi, true);
    assert.equal(secondPr13?.hadPreviousPassingCi, false);
    assert.equal(
      second.bottlenecks.kpiRollup.prCiHoldChurn.rechecksAfterHold,
      2,
    );
  } finally {
    daemon.stop();
  }
});

test("createMonitorDaemon includes commit status contexts and head statusCheckRollup in live CI readiness and regressions", async () => {
  const shaPrev = "e".repeat(40);
  const sha1 = "1".repeat(40);
  const sha2 = "2".repeat(40);
  let cycle = 0;

  const daemon = createMonitorDaemon({
    repos: [{ owner: "acme", repo: "commit-statuses", defaultBranch: "main" }],
    token: "ghs_commit_status_test_token",
    pollIntervalMs: 60_000,
    nowMs: () => Date.parse("2026-12-08T12:00:00Z") + cycle * 60_000,
    fetchImpl: async (url, init) => {
      const target = String(url);
      if (target.includes("/pulls?state=open")) {
        return Response.json([
          {
            number: 21,
            created_at: "2026-12-08T10:00:00Z",
            updated_at: "2026-12-08T11:50:00Z",
            head: { sha: sha1 },
            base: { ref: "main" },
            draft: false,
          },
          {
            number: 22,
            created_at: "2026-12-08T10:00:00Z",
            updated_at: "2026-12-08T11:50:00Z",
            head: { sha: sha2 },
            base: { ref: "main" },
            draft: false,
          },
        ]);
      }
      if (target.endsWith("/graphql")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly query: string;
        };
        if (String(body.query).includes("MonitorOpenPrs")) {
          return Response.json({
            data: {
              repository: {
                pullRequests: {
                  pageInfo: { hasNextPage: false },
                  nodes: [
                    {
                      number: 21,
                      headRefOid: sha1,
                      mergeable: "MERGEABLE",
                      reviewDecision: "APPROVED",
                      // Rollup FAILURE without inline contexts while check-run passes: must NOT report READY.
                      commits: {
                        nodes: [
                          {
                            commit: {
                              oid: shaPrev,
                              statusCheckRollup: { state: "SUCCESS" },
                            },
                          },
                          {
                            commit: {
                              oid: sha1,
                              statusCheckRollup: { state: "FAILURE" },
                            },
                          },
                        ],
                      },
                      reviewThreads: {
                        pageInfo: { hasNextPage: false },
                        nodes: [],
                      },
                    },
                    {
                      number: 22,
                      headRefOid: sha2,
                      mergeable: "MERGEABLE",
                      reviewDecision: "APPROVED",
                      reviewThreads: {
                        pageInfo: { hasNextPage: false },
                        nodes: [],
                      },
                    },
                  ],
                },
              },
            },
          });
        }
        return Response.json({
          data: {
            repository: {
              issues: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          },
        });
      }
      if (target.includes(`/commits/${sha1}/check-runs`)) {
        return Response.json({
          total_count: 1,
          check_runs: [
            { name: "CI Status", status: "completed", conclusion: "success" },
          ],
        });
      }
      if (target.includes(`/commits/${sha2}/check-runs`)) {
        return Response.json({ total_count: 0, check_runs: [] });
      }
      if (target.includes(`/commits/${sha2}/status`)) {
        return Response.json({
          state: cycle === 1 ? "success" : "failure",
          statuses: [
            {
              context: "ci-lanes",
              state: cycle === 1 ? "success" : "failure",
              target_url: "https://ci.example/runs/22",
            },
          ],
        });
      }
      if (target.includes("/actions/workflows/")) {
        return new Response("Not Found", { status: 404 });
      }
      if (target.includes("/actions/runs")) {
        return Response.json({ workflow_runs: [] });
      }
      if (target.includes("/actions/artifacts?")) {
        return Response.json({ artifacts: [] });
      }
      return Response.json([]);
    },
  });

  try {
    cycle = 1;
    const first = await daemon.runCycle();
    const repoStatus1 = first.status.repositories[0];
    assert.ok(repoStatus1);
    const v21Cycle1 = repoStatus1.verdicts.find((v) => v.number === 21);
    const v22Cycle1 = repoStatus1.verdicts.find((v) => v.number === 22);
    assert.equal(v21Cycle1?.status, "BLOCKED");
    if (v21Cycle1?.status === "BLOCKED") {
      assert.equal(v21Cycle1.tier, "ci");
      assert.equal(v21Cycle1.hadPreviousPassingCi, true);
    }
    assert.equal(v22Cycle1?.status, "READY");
    assert.equal(
      first.bottlenecks.kpiRollup.prCiHoldChurn.rechecksAfterHold,
      1,
    );

    cycle = 2;
    const second = await daemon.runCycle();
    const v22Cycle2 = second.status.repositories[0]?.verdicts.find(
      (v) => v.number === 22,
    );
    assert.equal(v22Cycle2?.status, "BLOCKED");
    if (v22Cycle2?.status === "BLOCKED") {
      assert.equal(v22Cycle2.tier, "ci");
      assert.equal(v22Cycle2.hadPreviousPassingCi, true);
      assert.ok(
        v22Cycle2.reasons.some((reason) => reason.includes("ci-lanes")),
      );
    }
    assert.equal(
      second.bottlenecks.kpiRollup.prCiHoldChurn.rechecksAfterHold,
      2,
    );
  } finally {
    daemon.stop();
  }
});

test("createMonitorDaemon ignores empty REST commit status state=pending so check-runs-only PRs remain READY", async () => {
  const sha = "f".repeat(40);
  const daemon = createMonitorDaemon({
    repos: [{ owner: "acme", repo: "checks-only", defaultBranch: "main" }],
    token: "ghs_checks_only_token",
    pollIntervalMs: 60_000,
    nowMs: () => Date.parse("2026-12-08T12:00:00Z"),
    fetchImpl: async (url, init) => {
      const target = String(url);
      if (target.includes("/pulls?state=open")) {
        return Response.json([
          {
            number: 31,
            created_at: "2026-12-08T10:00:00Z",
            updated_at: "2026-12-08T11:50:00Z",
            head: { sha },
            base: { ref: "main" },
            draft: false,
          },
        ]);
      }
      if (target.endsWith("/graphql")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly query: string;
        };
        if (String(body.query).includes("MonitorOpenPrs")) {
          return Response.json({
            data: {
              repository: {
                pullRequests: {
                  pageInfo: { hasNextPage: false },
                  nodes: [
                    {
                      number: 31,
                      headRefOid: sha,
                      mergeable: "MERGEABLE",
                      reviewDecision: "APPROVED",
                      commits: {
                        nodes: [
                          { commit: { oid: sha, statusCheckRollup: null } },
                        ],
                      },
                      reviewThreads: {
                        pageInfo: { hasNextPage: false },
                        nodes: [],
                      },
                    },
                  ],
                },
              },
            },
          });
        }
        return Response.json({
          data: {
            repository: {
              issues: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          },
        });
      }
      if (target.includes(`/commits/${sha}/check-runs`)) {
        return Response.json({
          total_count: 1,
          check_runs: [
            { name: "CI Status", status: "completed", conclusion: "success" },
          ],
        });
      }
      if (target.includes(`/commits/${sha}/status`)) {
        return Response.json({ state: "pending", statuses: [] });
      }
      if (target.includes("/actions/workflows/")) {
        return new Response("Not Found", { status: 404 });
      }
      if (target.includes("/actions/runs")) {
        return Response.json({ workflow_runs: [] });
      }
      if (target.includes("/actions/artifacts?")) {
        return Response.json({ artifacts: [] });
      }
      return Response.json([]);
    },
  });

  try {
    const state = await daemon.runCycle();
    const pr31 = state.snapshots[0]?.prs.find((p) => p.number === 31);
    assert.equal(pr31?.checks.length, 1);
    assert.equal(pr31?.checks[0]?.name, "CI Status");
    const verdict = state.status.repositories[0]?.verdicts.find(
      (v) => v.number === 31,
    );
    assert.equal(verdict?.status, "READY");
  } finally {
    daemon.stop();
  }
});
