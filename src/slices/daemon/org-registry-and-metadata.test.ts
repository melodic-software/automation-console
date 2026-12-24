import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import { createGitHubEtagClient } from "./github-etag-client.ts";
import { createOrgRegistryProvider } from "./org-registry-provider.ts";
import { summarizeAutomationConfig } from "./repo-config-provider.ts";
import { createRepoMetadataProvider } from "./repo-metadata-provider.ts";
import { collectRepoWorkflowRunsWithTiming } from "./telemetry-workflow-runs.ts";

function encodeJsonBase64(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64");
}

test("OrgRegistryProvider hydrates vocabulary and trusted-actors via ETag 304 and degrades to defaults offline", async () => {
  const seenIfNoneMatch: Record<string, string[]> = {};
  const vocabPayload = {
    stages: [{ name: "intake" }, { name: "maintenance" }],
    functions: {
      intake: [{ name: "custom-intake-caller" }],
      maintenance: [{ name: "custom-janitor" }],
    },
    capabilities: [{ name: "work-triage" }],
    engines: ["claude"],
  };
  const actorsPayload = {
    bots: ["github-actions[bot]", "cursoragent", "custom-ci-bot"],
    humans: ["alice"],
  };

  const client = createGitHubEtagClient({
    token: "tok",
    fetchImpl: async (url, init) => {
      const pathname = new URL(String(url)).pathname;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const inm = headers["if-none-match"] ?? "";
      seenIfNoneMatch[pathname] = [...(seenIfNoneMatch[pathname] ?? []), inm];
      const etag = `"etag-${pathname}"`;
      if (inm === etag) {
        return new Response(null, { status: 304, headers: { etag } });
      }
      if (pathname.endsWith("/vocabulary.json")) {
        return Response.json(
          { encoding: "base64", content: encodeJsonBase64(vocabPayload) },
          { headers: { etag } },
        );
      }
      if (pathname.endsWith("/trusted-actors.json")) {
        return Response.json(
          { encoding: "base64", content: encodeJsonBase64(actorsPayload) },
          { headers: { etag } },
        );
      }
      return new Response("not found", { status: 404 });
    },
  });

  const provider = createOrgRegistryProvider({
    client,
    org: "acme",
    nowIso: () => "2026-12-20T12:00:00Z",
  });
  const first = await provider.loadRegistry();
  assert.equal(first.source, "remote");
  assert.equal(first.trustedBotLogins.has("custom-ci-bot"), true);
  assert.equal(first.trustedHumanLogins.has("alice"), true);

  const second = await provider.loadRegistry();
  assert.equal(second.source, "remote");
  for (const etags of Object.values(seenIfNoneMatch)) {
    assert.equal(etags.length, 2);
    assert.notEqual(etags[1], "");
  }

  const offlineClient = createGitHubEtagClient({
    token: null,
    fetchImpl: async () => new Response("not found", { status: 404 }),
  });
  const offlineProvider = createOrgRegistryProvider({ client: offlineClient, org: "acme" });
  const fallback = await offlineProvider.loadRegistry();
  assert.equal(fallback, DEFAULT_ORG_REGISTRY);
  assert.equal(fallback.source, "default");
});

test("RepoMetadataProvider discovers /actions/workflows + /labels and drives zero-404 dedicated stage polling", async () => {
  const requestedPaths: string[] = [];
  const client = createGitHubEtagClient({
    token: "tok",
    fetchImpl: async (url) => {
      const pathname = new URL(String(url)).pathname;
      requestedPaths.push(pathname);
      if (pathname.endsWith("/actions/workflows")) {
        return Response.json({
          workflows: [
            {
              path: ".github/workflows/on-issue-triage.yml",
              name: "Issue Triage",
              state: "active",
            },
            {
              path: ".github/workflows/pr-require-checks.yml",
              name: "PR Checks",
              state: "active",
            },
          ],
        });
      }
      if (pathname.endsWith("/labels")) {
        return Response.json([
          { name: "needs-human", description: "Needs human review" },
          { name: "do-not-merge", description: "Hold merge" },
        ]);
      }
      if (pathname.includes("/actions/workflows/on-issue-triage.yml/runs")) {
        return Response.json({
          workflow_runs: [
            {
              id: 3001,
              path: ".github/workflows/on-issue-triage.yml",
              status: "completed",
              conclusion: "success",
              event: "issues",
              run_started_at: "2026-12-20T11:00:00Z",
              updated_at: "2026-12-20T11:01:00Z",
            },
          ],
        });
      }
      if (pathname.includes("/actions/workflows/pr-require-checks.yml/runs")) {
        return Response.json({ workflow_runs: [] });
      }
      if (pathname.endsWith("/actions/runs")) {
        return Response.json({ workflow_runs: [] });
      }
      return new Response("not found", { status: 404 });
    },
  });

  const metaProvider = createRepoMetadataProvider(client);
  const meta = await metaProvider.loadRepoMetadata({ owner: "acme", repo: "consumer" });
  assert.equal(meta.workflows.length, 2);
  assert.equal(meta.labels.length, 2);

  const result = await collectRepoWorkflowRunsWithTiming({
    client,
    owner: "acme",
    repo: "consumer",
    repoKey: "acme/consumer",
    repoMetadata: meta,
    artifactSpanRunIds: new Set(),
    artifactLaneOutcomeRunIds: new Set(),
    observedAt: "2026-12-20T12:00:00Z",
  });
  assert.equal(
    requestedPaths.some((p) => p.includes("on-issue-triage.yml")),
    true,
    "must poll discovered consumer caller workflow",
  );
  assert.equal(
    requestedPaths.some((p) => p.includes("triage-work-item.yml")),
    false,
    "must not 404 on reusable triage-work-item.yml when active workflows are discovered",
  );
  assert.ok(result.events.some((ev) => ev.kind === "workflow-run" && ev.stage === "intake"));

  const disabledRequestedPaths: string[] = [];
  const disabledClient = createGitHubEtagClient({
    token: "tok",
    fetchImpl: async (url) => {
      const pathname = new URL(String(url)).pathname;
      disabledRequestedPaths.push(pathname);
      return Response.json({ workflow_runs: [] });
    },
  });
  await collectRepoWorkflowRunsWithTiming({
    client: disabledClient,
    owner: "acme",
    repo: "consumer",
    repoKey: "acme/consumer",
    repoMetadata: meta,
    convention: {
      repository: "acme/consumer",
      hasAutomationConfig: true,
      configValid: true,
      configError: null,
      enabledStages: [],
      disabledStages: ["work-triage"],
      explicitEnabledStages: [],
      conwipEnabled: false,
      conwipLowWater: null,
      conwipHighWater: null,
      defaultAdapter: "claude-code",
      configuredReviewers: [],
      executionMode: "auto",
    },
    artifactSpanRunIds: new Set(),
    artifactLaneOutcomeRunIds: new Set(),
    observedAt: "2026-12-20T12:00:00Z",
  });
  assert.equal(
    disabledRequestedPaths.some((p) => p.includes("on-issue-triage.yml")),
    false,
    "disabledStages must suppress polling discovered stage workflow",
  );
});

async function listPolledWorkflowFiles(
  config: Record<string, unknown>,
  discoveredFiles: readonly string[] = [],
): Promise<ReadonlySet<string>> {
  const polled = new Set<string>();
  const client = createGitHubEtagClient({
    token: "tok",
    fetchImpl: async (url) => {
      const { pathname, searchParams } = new URL(String(url));
      if (pathname.endsWith("/actions/workflows")) {
        const workflows = discoveredFiles.map((file) => ({ path: `.github/workflows/${file}` }));
        return Response.json({ workflows });
      }
      const file = /\/actions\/workflows\/([^/]+)\/runs$/u.exec(pathname)?.[1];
      if (file && !searchParams.has("branch")) polled.add(file);
      return Response.json({ workflow_runs: [] });
    },
  });
  const target = { owner: "acme", repo: "app" };
  const repoKey = "acme/app";
  await collectRepoWorkflowRunsWithTiming({
    client,
    ...target,
    repoKey,
    convention: summarizeAutomationConfig(repoKey, JSON.stringify({ schemaVersion: 1, ...config }))
      .summary,
    ...(discoveredFiles.length > 0
      ? { repoMetadata: await createRepoMetadataProvider(client).loadRepoMetadata(target) }
      : {}),
    artifactSpanRunIds: new Set(),
    artifactLaneOutcomeRunIds: new Set(),
    observedAt: "2026-12-20T12:00:00Z",
  });
  return polled;
}

test("stage polling follows every enabled stage, not only the stages a repository declares", async () => {
  const effortOnly = { execution: { stages: { "code-review": { effort: "low" } } } };
  const triageOff = { ...effortOnly, stages: { "work-triage": { enabled: false } } };
  const invalidWithTriageOff = {
    schemaVersion: "invalid",
    stages: { "work-triage": { enabled: false } },
  };

  const callers = ["on-issue-triage.yml", "on-triage-explore.yml"];
  const unlistedCallers = ["on-triage.yml", "on-prototype-issue.yml"];
  for (const [config, discovered, expected] of [
    [effortOnly, [], ["triage-work-item.yml", "explore.yml", "research.yml"]],
    [triageOff, [], ["explore.yml", "research.yml"]],
    [invalidWithTriageOff, [], ["explore.yml", "research.yml"]],
    [effortOnly, callers, callers],
    [triageOff, callers, ["on-triage-explore.yml"]],
    [{}, unlistedCallers, unlistedCallers],
    [effortOnly, unlistedCallers, []],
  ] as const) {
    assert.deepEqual(await listPolledWorkflowFiles(config, discovered), new Set(expected));
  }
});

test("summarizeAutomationConfig excludes non-review pipeline stages like diff-partitioning from configuredReviewers", () => {
  const res = summarizeAutomationConfig(
    "acme/service",
    JSON.stringify({
      schemaVersion: 1,
      pipeline: {
        stageOrder: ["diff-partitioning", "code-review", "security-review", "merge-risk"],
      },
      stages: {
        "diff-partitioning": { enabled: true },
        "code-review": { enabled: true },
        "security-review": { enabled: true },
        "merge-risk": { enabled: true },
      },
      execution: {
        defaultHarness: "claude-code",
      },
    }),
  );
  assert.equal(res.summary.configValid, true);
  assert.equal(
    res.summary.configuredReviewers.some((r) => r.startsWith("diff-partitioning:")),
    false,
    "diff-partitioning must not be treated as a reviewer",
  );
  assert.equal(
    res.summary.configuredReviewers.some((r) => r.startsWith("code-review:")),
    true,
  );
  assert.equal(
    res.summary.configuredReviewers.some((r) => r.startsWith("security-review:")),
    true,
  );
  assert.equal(
    res.summary.configuredReviewers.some((r) => r.startsWith("merge-risk:")),
    true,
  );
});

test("summarizeAutomationConfig filters work-triage and non-review pipeline stages out of configuredReviewers", () => {
  const res = summarizeAutomationConfig(
    "acme/service",
    JSON.stringify({
      schemaVersion: 1,
      pipeline: {
        stageOrder: ["work-triage", "work-implementation", "code-review", "security-review"],
      },
      stages: {
        "work-triage": { enabled: true },
        "work-implementation": { enabled: true },
        "code-review": { enabled: true },
        "security-review": { enabled: true },
      },
      execution: {
        defaultHarness: "claude-code",
      },
    }),
  );
  assert.equal(res.summary.configValid, true);
  const reviewerNames = res.summary.configuredReviewers.map((r) => r.split(":")[0]);
  assert.equal(reviewerNames.includes("work-triage"), false);
  assert.equal(reviewerNames.includes("work-implementation"), false);
  assert.equal(reviewerNames.includes("code-review"), true);
  assert.equal(reviewerNames.includes("security-review"), true);
});

test("summarizeAutomationConfig keeps what a repository declares apart from inherited defaults", () => {
  const summarize = (config: Record<string, unknown>) =>
    summarizeAutomationConfig("acme/app", JSON.stringify({ schemaVersion: 1, ...config })).summary;

  const declared = summarize({
    stages: { scanArchitecture: { enabled: true }, "telemetry-analysis": { enabled: true } },
    execution: {
      stages: { "code-review": { effort: "low" } },
      stageOverrides: { "security-review": { effort: "high" } },
    },
    capabilities: { "run-checks": { enabled: true } },
    workTracking: { statusField: "Board column" },
  });
  assert.deepEqual(
    new Set(declared.explicitEnabledStages),
    new Set(["architecture-scanning", "telemetry-analysis", "code-review", "security-review"]),
  );
  assert.deepEqual(declared.declaredCapabilities, ["run-checks"]);
  assert.equal(declared.workStatusField, "Board column");
  assert.equal(declared.outerLoop?.telemetrySchedule, true);

  const inherited = summarize({});
  assert.deepEqual(inherited.explicitEnabledStages, []);
  assert.equal(inherited.workStatusField, undefined);
  assert.equal(inherited.outerLoop?.telemetrySchedule, false);
  assert.ok(inherited.enabledStages.includes("work-triage"));
  assert.ok(!inherited.enabledStages.includes("triage"));
});

test("summarizeAutomationConfig names the reviewer of a stage that is enabled by its mode alone", () => {
  const { summary } = summarizeAutomationConfig(
    "acme/app",
    JSON.stringify({ schemaVersion: 1, stages: { "merge-risk": { mode: "tiered" } } }),
  );
  assert.ok(summary.enabledStages.includes("merge-risk"));
  assert.ok(summary.configuredReviewers.includes("merge-risk:claude-code"));
});

test("summarizeAutomationConfig marks a config that breaks the published schema as invalid", () => {
  for (const [path, broken] of [
    ["schemaVersion", { schemaVersion: 2 }],
    ["stages.code-review.mode", { stages: { "code-review": { mode: 7 } } }],
    [
      "capabilities.run-checks.allowedEffects[0]",
      { capabilities: { "run-checks": { allowedEffects: ["writ"] } } },
    ],
    ["execution.stages", { execution: { stages: "zz" } }],
    ["futureSection", { futureSection: {} }],
  ] as const) {
    const { summary, resolvedConfig } = summarizeAutomationConfig(
      "acme/app",
      JSON.stringify({ schemaVersion: 1, ...broken }),
    );
    assert.equal(summary.configValid, false, path);
    assert.ok(summary.configError?.includes(`${path}: `), summary.configError ?? path);
    assert.equal(resolvedConfig, null);
  }
});

test("summarizeAutomationConfig reports broken JSON without quoting the file", () => {
  const pastedKey = "zq81-unknown-key-format";
  for (const [rawText, place] of [
    [`{\n  "a": ${pastedKey}\n}`, "automation.json is not valid JSON. "],
    [`{\n  "a": "${pastedKey}",\n}`, "automation.json is not valid JSON at line 3 column 1. "],
    [pastedKey, "automation.json is not valid JSON. "],
    ["", "automation.json is not valid JSON. "],
  ] as const) {
    const { summary } = summarizeAutomationConfig("acme/app", rawText);
    assert.equal(summary.configValid, false);
    assert.ok(summary.configError?.startsWith(place), summary.configError ?? rawText);
    assert.match(summary.configError ?? "", /Fix: .+ Not a fix: /u);
    assert.doesNotMatch(summary.configError ?? "", /zq81/u);
  }
});

test("summarizeAutomationConfig names the invisible byte order mark as a cause of broken JSON", () => {
  const validJson = JSON.stringify({ schemaVersion: 1 });
  const { summary } = summarizeAutomationConfig("acme/app", `\uFEFF${validJson}`);
  assert.match(
    summary.configError ?? "",
    /byte order mark \(save the file as UTF-8 without BOM\)/u,
  );
  assert.equal(summarizeAutomationConfig("acme/app", validJson).summary.configError, null);
});

test("summarizeAutomationConfig keeps the resolved summary when nested keys are newer than the vendored contracts", () => {
  const summarize = (config: Record<string, unknown>) =>
    summarizeAutomationConfig("acme/app", JSON.stringify({ schemaVersion: 1, ...config }));

  const current = summarize({ checks: { languages: ["go"] } });
  assert.equal(current.summary.configValid, true);
  const newer = summarize({
    checks: {
      languages: ["go"],
      ratchets: { futureRatchet: "error" },
      runChecks: { futureOption: true },
      staticAnalysis: { tools: { futuretool: { mode: "auto" } } },
    },
    stages: { "future-stage": { mode: "canary", incremental: { futureKey: true } } },
    execution: { stages: { "future-stage": { profile: { futureKey: "a" } } } },
  });
  assert.deepEqual(newer.summary, current.summary);
  assert.deepEqual(newer.resolvedConfig?.checks.languages, ["go"]);
});
