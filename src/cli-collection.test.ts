import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { runCli } from "./cli.ts";
import { parseRepoFlags, resolveCollectionConfig, resolveRunnerBillingFlag } from "./cli-args.ts";

test("collection defaults resolve option, then environment, then config file, then built-in default", () => {
  const file = { enabled: true, pollIntervalMs: 90_000, budgetReserve: 300 };
  const env = {
    AUTOMATION_CONSOLE_ENABLED: "off",
    AUTOMATION_CONSOLE_INTERVAL: "600",
    AUTOMATION_CONSOLE_BUDGET_RESERVE: "500",
  };

  assert.deepEqual(
    resolveCollectionConfig({ interval: "120", "budget-reserve": "100" }, env, file),
    { enabled: false, pollIntervalMs: 120_000, budgetReserve: 100 },
  );
  assert.deepEqual(resolveCollectionConfig({}, env, file), {
    enabled: false,
    pollIntervalMs: 600_000,
    budgetReserve: 500,
  });
  assert.deepEqual(resolveCollectionConfig({}, {}, file), {
    enabled: true,
    pollIntervalMs: 90_000,
    budgetReserve: 300,
  });
  assert.deepEqual(resolveCollectionConfig({}, {}, { enabled: false }), {
    enabled: false,
    pollIntervalMs: 60_000,
  });
  assert.deepEqual(resolveCollectionConfig({}, { AUTOMATION_CONSOLE_ENABLED: "ON" }, {}), {
    enabled: true,
    pollIntervalMs: 60_000,
  });
});

test("invalid collection environment values fail at startup", () => {
  for (const env of [
    { AUTOMATION_CONSOLE_ENABLED: "maybe" },
    { AUTOMATION_CONSOLE_INTERVAL: "abc" },
    { AUTOMATION_CONSOLE_INTERVAL: "0" },
    { AUTOMATION_CONSOLE_BUDGET_RESERVE: "-1" },
  ]) {
    const [name] = Object.keys(env);
    assert.throws(() => resolveCollectionConfig({}, env, {}), {
      name: "RangeError",
      message: new RegExp(`^${name} `, "u"),
    });
  }
  assert.throws(() => resolveCollectionConfig({ "budget-reserve": "-1" }, {}, {}), {
    name: "RangeError",
    message: /^--budget-reserve /u,
  });
});

test("--repo takes exactly one owner and one repository name", () => {
  assert.deepEqual(parseRepoFlags([" acme / app "]), [{ owner: "acme", repo: "app" }]);
  for (const item of ["acme", "acme/", "/app", " / ", "acme/ ", " /app", "acme/app/extra"]) {
    assert.throws(() => parseRepoFlags([item]), {
      message: `--repo must be owner/repo (got "${item}")`,
    });
  }
});

test("dashboard --serve started with collection off sends no GitHub requests and reports paused", async () => {
  let requests = 0;
  const result = await runCli(
    ["dashboard", "--serve", "--org", "acme", "--port", "0", "--once", "--json"],
    {
      token: null,
      env: { AUTOMATION_CONSOLE_ENABLED: "off" },
      log: () => {},
      fetchImpl: async () => {
        requests += 1;
        return new Response("[]", { status: 200 });
      },
    },
  );
  assert.equal(result.exitCode, 0);
  assert.equal(requests, 0);
  const payload = JSON.parse(result.stdout) as {
    readonly collection: string;
    readonly cycleCount: number;
  };
  assert.equal(payload.collection, "paused");
  assert.equal(payload.cycleCount, 0);
});

test("runner billing flag resolves option, env, then config", () => {
  assert.equal(
    resolveRunnerBillingFlag(true, { AUTOMATION_CONSOLE_RUNNER_BILLING: "off" }, false),
    true,
  );
  assert.equal(
    resolveRunnerBillingFlag(false, { AUTOMATION_CONSOLE_RUNNER_BILLING: "on" }, false),
    true,
  );
  assert.equal(resolveRunnerBillingFlag(false, {}, true), true);
  assert.equal(resolveRunnerBillingFlag(false, {}, false), false);
  assert.throws(
    () => resolveRunnerBillingFlag(false, { AUTOMATION_CONSOLE_RUNNER_BILLING: "maybe" }, false),
    RangeError,
  );
});

test("CLI status skips telemetry and worktrees, bottlenecks honors cacheFilePath, and dashboard --serve honors --repo-dir", async () => {
  const requestedUrls: string[] = [];
  let gitCalls = 0;
  const mockFetch: typeof fetch = async (url) => {
    const target = String(url);
    requestedUrls.push(target);
    if (target.includes("/pulls?state=open")) {
      return new Response("[]", {
        status: 200,
        headers: { "content-type": "application/json", etag: '"pulls-etag-1"' },
      });
    }
    if (target.includes("/actions/runs") || target.includes("/actions/artifacts")) {
      return Response.json({ workflow_runs: [], artifacts: [] });
    }
    if (target.includes("/pulls?state=closed")) return Response.json([]);
    return new Response("Not Found", { status: 404 });
  };

  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-cli-cache-"));
  const cacheFilePath = path.join(dir, "artifact-cache.jsonl");
  try {
    const statusRes = await runCli(["status", "--repo", "acme/api", "--json"], {
      token: null,
      fetchImpl: mockFetch,
      cacheFilePath,
      runGit: () => {
        gitCalls += 1;
        return "";
      },
    });
    assert.equal(statusRes.exitCode, 0);
    assert.equal(gitCalls, 0, "status subcommand must not audit git worktrees");
    assert.equal(
      requestedUrls.some((u) => u.includes("/actions/runs") || u.includes("/actions/artifacts")),
      false,
      "status subcommand must not collect live workflow runs or artifacts",
    );
    assert.equal(
      existsSync(path.join(dir, "etag-cache.json")),
      true,
      "status subcommand must persist sibling etag-cache.json when cacheFilePath is provided",
    );

    requestedUrls.length = 0;
    const bnRes = await runCli(["bottlenecks", "--repo", "acme/api", "--json"], {
      token: null,
      fetchImpl: mockFetch,
      cacheFilePath,
      runGit: () => {
        gitCalls += 1;
        return "";
      },
    });
    assert.equal(bnRes.exitCode, 0);
    assert.equal(gitCalls, 0, "bottlenecks subcommand must not audit git worktrees");
    assert.equal(
      requestedUrls.some((u) => u.includes("/actions/runs")),
      true,
      "bottlenecks subcommand should still collect workflow telemetry",
    );

    let worktreeListCalls = 0;
    const serveRes = await runCli(
      ["dashboard", "--serve", "--repo", "acme/api", "--repo-dir", dir, "--port", "0", "--json"],
      {
        token: null,
        fetchImpl: mockFetch,
        env: { AUTOMATION_CONSOLE_ENABLED: "off" },
        log: () => {},
        runGit: (_cwd, args) => {
          if (args[0] === "worktree") {
            worktreeListCalls += 1;
            return `worktree ${dir}\nHEAD ${"a".repeat(40)}\nbranch refs/heads/main\n`;
          }
          return "";
        },
      },
    );
    try {
      assert.equal(serveRes.exitCode, 0);
      const meta = JSON.parse(serveRes.stdout) as { readonly url: string };
      assert.equal(worktreeListCalls, 0, "polling for snapshot updates must not run git");
      const preHealth = (await (await fetch(`${meta.url}/healthz`)).json()) as {
        readonly pillars: { readonly localHost: { readonly state: string } };
      };
      assert.equal(preHealth.pillars.localHost.state, "unconfigured");
      assert.equal(worktreeListCalls, 0, "/healthz must not trigger lazy fallback worktree audit");
      const wt = (await (await fetch(`${meta.url}/api/worktrees`)).json()) as {
        readonly totalWorktrees: number;
        readonly entries: readonly { readonly path: string }[];
      };
      assert.equal(wt.totalWorktrees, 1);
      assert.equal(wt.entries[0]?.path, dir);
      await fetch(`${meta.url}/api/state`);
      await fetch(`${meta.url}/api/status`);
      await fetch(`${meta.url}/api/worktrees`);
      assert.equal(
        worktreeListCalls,
        1,
        "fallback --repo-dir worktree audit must be cached across HTTP requests for the same snapshot revision",
      );
    } finally {
      await serveRes.close?.();
    }

    const reposRoot = path.join(dir, "repos-root");
    const repoClone = path.join(reposRoot, "github.com", "acme", "api");
    mkdirSync(path.join(repoClone, ".git"), { recursive: true });
    const collectedServe = await runCli(
      [
        "dashboard",
        "--serve",
        "--repo",
        "acme/api",
        "--repos-root",
        reposRoot,
        "--port",
        "0",
        "--json",
      ],
      {
        token: null,
        fetchImpl: mockFetch,
        log: () => {},
        runGit: (_cwd, args) => {
          if (args[0] === "worktree") {
            return `worktree ${repoClone}\nHEAD ${"a".repeat(40)}\nbranch refs/heads/main\n`;
          }
          if (args[0] === "status") return " M dirty.ts\n";
          return "";
        },
      },
    );
    try {
      assert.equal(collectedServe.exitCode, 0);
      const collectedMeta = JSON.parse(collectedServe.stdout) as { readonly url: string };
      const health = (await (await fetch(`${collectedMeta.url}/healthz`)).json()) as {
        readonly pillars: {
          readonly localHost: { readonly state: string; readonly detail: string };
        };
      };
      assert.equal(health.pillars.localHost.state, "degraded");
      assert.match(health.pillars.localHost.detail, /1 dirty/u);
    } finally {
      await collectedServe.close?.();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on/off environment values report the variable name and are checked in order", () => {
  assert.equal(
    resolveCollectionConfig({}, { AUTOMATION_CONSOLE_ENABLED: " 0 " }, {}).enabled,
    false,
  );
  assert.equal(
    resolveCollectionConfig({}, { AUTOMATION_CONSOLE_ENABLED: " " }, { enabled: false }).enabled,
    false,
  );
  assert.equal(
    resolveRunnerBillingFlag(false, { AUTOMATION_CONSOLE_RUNNER_BILLING: "False" }, true),
    false,
  );
  assert.throws(
    () => resolveRunnerBillingFlag(false, { AUTOMATION_CONSOLE_RUNNER_BILLING: "Maybe" }, false),
    { message: 'AUTOMATION_CONSOLE_RUNNER_BILLING must be on or off (got "maybe")' },
  );
  assert.throws(
    () =>
      resolveCollectionConfig(
        {},
        { AUTOMATION_CONSOLE_ENABLED: "maybe", AUTOMATION_CONSOLE_BUDGET_RESERVE: "-1" },
        {},
      ),
    { message: 'AUTOMATION_CONSOLE_ENABLED must be on or off (got "maybe")' },
  );
  assert.throws(
    () =>
      resolveCollectionConfig(
        {},
        { AUTOMATION_CONSOLE_ENABLED: "maybe", AUTOMATION_CONSOLE_INTERVAL: "0" },
        {},
      ),
    /AUTOMATION_CONSOLE_INTERVAL/u,
  );
});
