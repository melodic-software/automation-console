import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createGitHubEtagClient,
  createGitHubRepoConfigProvider,
  discoverOrgRepositories,
  summarizeAutomationConfig,
} from "./index.ts";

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
        "security-review": { harness: "claude-code", model: "opus" },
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

  const validSummary = summarizeAutomationConfig("acme/alpha", validConfig).summary;
  assert.equal(validSummary.hasAutomationConfig, true);
  assert.equal(validSummary.configValid, true);
  assert.equal(validSummary.conwipEnabled, true);
  assert.equal(validSummary.conwipLowWater, 2);
  assert.equal(validSummary.conwipHighWater, 6);
  assert.equal(validSummary.defaultAdapter, "claude-code");
  assert.ok(validSummary.enabledStages.includes("work-implementation"));
  assert.ok(validSummary.configuredReviewers.includes("security-review:claude-code/opus"));

  const divergentSummary = summarizeAutomationConfig("acme/beta", divergentConfig).summary;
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
