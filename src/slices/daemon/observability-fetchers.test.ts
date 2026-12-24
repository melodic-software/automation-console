import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { RepoVisibility } from "../../shared/types.ts";
import { createCcarClient, validateLoopbackCcarUrl } from "./ccar-client.ts";
import {
  createEnterpriseBillingFetcher,
  DEFAULT_ENTERPRISE_BILLING_POLL_MS,
  ENTERPRISE_BILLING_RETRY_MS,
} from "./enterprise-billing-fetcher.ts";
import { createGitHubEtagClient } from "./github-etag-client.ts";
import { createOrgVariablesFetcher } from "./org-variables-fetcher.ts";

function jsonResponse(body: unknown, init: { status?: number; etag?: string } = {}): Response {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.etag) headers.etag = init.etag;
  return new Response(JSON.stringify(body), { status: init.status ?? 200, headers });
}

test("createEnterpriseBillingFetcher polls at most once per hour with ETag caching and filters private repos", async () => {
  let now = Date.parse("2026-12-16T00:00:00Z");
  const requests: { url: string; ifNoneMatch: string | null }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const ifNoneMatch = headers.get("if-none-match");
    requests.push({ url, ifNoneMatch });
    if (ifNoneMatch === '"ent-v1"') {
      return new Response(null, { status: 304, headers: { etag: '"ent-v1"' } });
    }
    return jsonResponse(
      {
        usageItems: [
          {
            product: "actions",
            sku: "Actions Linux",
            quantity: 1250,
            unitType: "Minutes",
            grossAmount: 150,
            discountAmount: 140,
            netAmount: 10,
            organizationName: "acme-org",
            repositoryName: "private-core",
          },
          {
            product: "actions",
            sku: "Actions Linux",
            quantity: 500,
            unitType: "Minutes",
            grossAmount: 99,
            discountAmount: 99,
            netAmount: 0,
            organizationName: "acme-org",
            repositoryName: "public-docs",
          },
        ],
      },
      { etag: '"ent-v1"' },
    );
  };

  const client = createGitHubEtagClient({ token: "test-token", fetchImpl, nowMs: () => now });
  const fetcher = createEnterpriseBillingFetcher({
    client,
    enterprise: "acme-ent",
    monthlyBudgetUsd: 300,
    nowMs: () => now,
  });
  assert.ok(fetcher);

  const repoVisibilityByKey = new Map<string, RepoVisibility | "unknown">([
    ["acme-org/private-core", "private"],
    ["acme-org/public-docs", "public"],
  ]);

  const first = await fetcher.collect({
    observedAt: "2026-12-16T00:00:00Z",
    repoVisibilityByKey,
  });
  assert.ok(first);
  assert.equal(requests.length, 1);
  assert.match(
    requests[0]?.url ?? "",
    /\/enterprises\/acme-ent\/settings\/billing\/usage\?year=2026&month=12&product=actions$/u,
  );
  assert.equal(first.privateMtdGrossUsd, 150);
  assert.equal(first.privateMtdNetOverageUsd, 10);
  assert.equal(first.extrapolated30DayUsd, 300);
  assert.equal(first.warningLevel, "critical");

  now += 15 * 60_000;
  const cachedWithinHour = await fetcher.collect({
    observedAt: new Date(now).toISOString(),
    repoVisibilityByKey,
  });
  assert.equal(requests.length, 1);
  assert.equal(cachedWithinHour?.privateMtdGrossUsd, 150);

  now += DEFAULT_ENTERPRISE_BILLING_POLL_MS;
  const afterHour = await fetcher.collect({
    observedAt: new Date(now).toISOString(),
    repoVisibilityByKey,
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[1]?.ifNoneMatch, '"ent-v1"');
  assert.equal(afterHour?.fromCache, true);
});

test("createOrgVariablesFetcher performs 1 ETag-cached GET and supports custom prefixes with fail-open warnings", async () => {
  const warnings: string[] = [];
  let calls = 0;
  const fetchImpl: typeof fetch = async (_input, init) => {
    calls += 1;
    const headers = new Headers(init?.headers);
    if (headers.get("if-none-match") === '"vars-v1"') {
      return new Response(null, { status: 304, headers: { etag: '"vars-v1"' } });
    }
    return jsonResponse(
      {
        variables: [
          { name: "RUNNER_ROLE_CI", value: "ubuntu-slim" },
          { name: "CUSTOM_BRAKE_FREEZE", value: "on" },
          { name: "OTHER_VAR", value: "ignored" },
        ],
      },
      { etag: '"vars-v1"' },
    );
  };
  const client = createGitHubEtagClient({ token: "test-token", fetchImpl });
  const fetcher = createOrgVariablesFetcher({
    client,
    org: "acme-org",
    prefixes: ["RUNNER_ROLE_", "CUSTOM_BRAKE_"],
    failoverWorkflow: "on-ci-budget-failover.yml",
    onWarning: (repo, msg) => warnings.push(`${repo}:${msg}`),
  });
  assert.ok(fetcher);

  const first = await fetcher.collect("2026-12-23T12:00:00Z");
  assert.equal(first?.activeTier, "slim");
  assert.equal(first?.runnerRoles.length, 1);
  assert.equal(first?.safetyBrakes[0]?.active, true);
  assert.equal(first?.fromCache, false);

  const second = await fetcher.collect("2026-12-23T12:01:00Z");
  assert.equal(calls, 2);
  assert.equal(second?.fromCache, true);
  assert.deepEqual(warnings, []);
});

test("validateLoopbackCcarUrl strictly enforces loopback hosts and createCcarClient handles ETag 304 and fail-open", async () => {
  assert.equal(
    validateLoopbackCcarUrl("http://127.0.0.1:4123"),
    "http://127.0.0.1:4123/api/status",
  );
  assert.equal(
    validateLoopbackCcarUrl("http://[::1]:4123/api/status"),
    "http://[::1]:4123/api/status",
  );
  assert.equal(
    validateLoopbackCcarUrl("http://localhost:4123/"),
    "http://localhost:4123/api/status",
  );
  assert.throws(() => validateLoopbackCcarUrl("http://0.0.0.0:4123"), RangeError);
  assert.throws(() => validateLoopbackCcarUrl("https://example.com/api/status"), RangeError);
  assert.throws(() => validateLoopbackCcarUrl("http://192.168.1.5:4123"), RangeError);
  assert.throws(() => validateLoopbackCcarUrl("http://user:pass@127.0.0.1:4123"), RangeError);
  assert.equal(createCcarClient({ url: undefined }), null);

  let failNext = false;
  const observedRedirects: (RequestRedirect | undefined)[] = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    observedRedirects.push(init?.redirect);
    if (failNext) throw new Error("ECONNREFUSED");
    const headers = new Headers(init?.headers);
    if (headers.get("if-none-match") === '"ccar-etag"') {
      return new Response(null, { status: 304, headers: { etag: '"ccar-etag"' } });
    }
    return jsonResponse(
      {
        machineId: "dev-box",
        machineLabel: "Workstation",
        localSide: "wsl",
        version: "3.12.0",
        activeLanes: [
          {
            machineId: "dev-box",
            machineLabel: "Workstation",
            side: "wsl",
            online: true,
            account: "a@example.test",
          },
        ],
        peers: [
          {
            machineId: "peer-1",
            label: "MacBook",
            online: true,
            paused: false,
            syncLagSeconds: 4,
            lastSeenAt: "2026-12-23T12:00:00Z",
            versionDrift: false,
          },
          { machineId: "peer-2", label: " " },
        ],
        notices: [],
        alerts: [],
        burnNow: [
          {
            email: "b@example.test",
            weeklyPercent: 12,
            headroomPercent: 88,
            weeklyResetsAt: "2026-12-28T00:00:00Z",
          },
        ],
        stale: [],
        errors: { refresh: [], diagnosticsCount: 2, recent: [] },
        nextCiPick: "b@example.test",
        refresh: { inProgress: false, lockedUntil: null },
      },
      { etag: '"ccar-etag"' },
    );
  };

  const client = createCcarClient({ url: "http://127.0.0.1:4123", fetchImpl });
  assert.ok(client);
  const s1 = await client.fetchStatus("2026-12-23T12:00:00Z");
  assert.equal(s1.available, true);
  assert.equal(s1.fromCache, false);
  assert.equal(s1.nextCiPick, "b@example.test");
  assert.equal(s1.burnNow.length, 1);
  assert.deepEqual(
    s1.peers.map((peer) => peer.label),
    ["MacBook", "peer-2"],
  );

  const s2 = await client.fetchStatus("2026-12-23T12:01:00Z");
  assert.equal(s2.available, true);
  assert.equal(s2.fromCache, true);
  assert.equal(s2.observedAt, "2026-12-23T12:01:00Z");

  failNext = true;
  const s3 = await client.fetchStatus("2026-12-23T12:02:00Z");
  assert.equal(s3.available, false);
  assert.match(s3.error ?? "", /ECONNREFUSED/u);
  assert.deepEqual(observedRedirects, ["error", "error", "error"]);

  failNext = false;
  const recovered = await client.fetchStatus("2026-12-23T12:03:00Z");
  assert.equal(recovered.available, true);
  assert.equal(recovered.fromCache, true);
});

test("a ccar reply that is not JSON is reported by address without quoting it", async () => {
  const client = createCcarClient({
    url: "http://127.0.0.1:4123",
    fetchImpl: async () => new Response("zq81-private-page"),
  });
  const { available, error } = (await client?.fetchStatus("2026-12-23T12:00:00Z")) ?? {};
  assert.equal(available, false);
  assert.match(
    error ?? "",
    /^http:\/\/127\.0\.0\.1:4123\/api\/status .+ not valid JSON\. Fix: .+ Not a fix: /u,
  );
  assert.doesNotMatch(error ?? "", /zq81/u);
});

test("createOrgVariablesFetcher follows pages and never caches excluded variables", async () => {
  const fetchImpl: typeof fetch = async (input) => {
    const page = new URL(String(input)).searchParams.get("page");
    const variables =
      page === "1"
        ? [
            { name: "RUNNER_ROLE_CI", value: "ubuntu-slim" },
            { name: "AUTOMATION_TOKEN", value: "hidden-token" },
            { name: "OTHER_VAR", value: "hidden-other" },
          ]
        : [{ name: "AUTOMATION_PAUSED", value: "true" }];
    const headers: Record<string, string> = { etag: `"p${page}"` };
    if (page === "1") headers.link = '<https://api.github.com/next>; rel="next"';
    return new Response(JSON.stringify({ variables }), { status: 200, headers });
  };
  const dir = mkdtempSync(join(tmpdir(), "org-vars-"));
  try {
    const etagCacheFilePath = join(dir, "etag.json");
    const client = createGitHubEtagClient({ token: "t", fetchImpl, etagCacheFilePath });
    const summary = await createOrgVariablesFetcher({ client, org: "acme-org" })?.collect(
      "2026-12-23T12:00:00Z",
    );
    assert.equal(summary?.runnerRoles.length, 1);
    assert.equal(summary?.safetyBrakes[0]?.name, "AUTOMATION_PAUSED");
    client.persistEtagCache?.();
    assert.doesNotMatch(readFileSync(etagCacheFilePath, "utf8"), /hidden-/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createEnterpriseBillingFetcher retries failures early and drops another month's summary", async () => {
  let now = Date.parse("2026-11-30T23:00:00Z");
  let fail = true;
  let calls = 0;
  const warnings: string[] = [];
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    return fail ? jsonResponse({}, { status: 403 }) : jsonResponse({ usageItems: [] });
  };
  const fetcher = createEnterpriseBillingFetcher({
    client: createGitHubEtagClient({ token: "t", fetchImpl, nowMs: () => now }),
    enterprise: "acme-ent",
    nowMs: () => now,
    onWarning: (_repo, message) => warnings.push(message),
  });
  assert.ok(fetcher);
  const collect = () =>
    fetcher.collect({
      observedAt: new Date(now).toISOString(),
      repoVisibilityByKey: new Map(),
    });

  assert.equal(await collect(), null);
  now += 60_000;
  assert.equal(await collect(), null);
  assert.equal(calls, 1);
  assert.equal(warnings.length, 2);

  fail = false;
  now += ENTERPRISE_BILLING_RETRY_MS;
  assert.equal((await collect())?.month, 11);

  fail = true;
  now = Date.parse("2026-12-01T00:00:00Z");
  assert.equal(await collect(), null);
});
