import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  createGitHubRunArtifactsFetcher,
  DEFAULT_MAX_MEDIA_ARTIFACT_BYTES,
  type RunArtifactDescriptor,
  type RunArtifactsFetcher,
} from "../daemon/index.ts";
import { createAuditLogger } from "./audit-log.ts";
import { type DashboardSnapshot, startDashboardServer } from "./dashboard-server.ts";
import { isDispatchableWorkflowFile } from "./hil-dispatch-rule.ts";
import {
  createGhHilMutationClient,
  createTransportHilMutationClient,
} from "./hil-github-client.ts";
import { ALLOWED_HIL_WORKFLOWS } from "./hil-routes.ts";

function buildStoredZip(
  files: ReadonlyArray<{ readonly name: string; readonly data: Uint8Array }>,
): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8");
    const dataBuf = Buffer.from(file.data);
    const local = Buffer.alloc(30 + nameBuf.length + dataBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    dataBuf.copy(local, 30 + nameBuf.length);
    locals.push(local);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function makeSnapshot(repos: readonly string[] = ["acme/web"]): DashboardSnapshot {
  return {
    status: {
      observedAt: "2026-04-20T12:00:00Z",
      repositories: repos.map((repository) => ({
        repository,
        pullRequests: [],
        issues: [],
        workflowRuns: [],
        labels: [],
      })),
      summary: { repoCount: repos.length, totalPrs: 0, totalIssues: 0, totalRuns: 0 },
    },
    bottlenecks: { items: [], summary: { total: 0 } },
    traces: { traces: [] },
    worktrees: null,
    budget: { totalRequests: 0, conditionalHits: 0, limit: 5000, remaining: 5000 },
    history: { snapshots: [] },
    repoConventions: [],
  } as unknown as DashboardSnapshot;
}

const FAKE_MP4 = Uint8Array.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
]);
const FAKE_PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
const SAMPLE_SECRET = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`;

test("M1 media proxy serves ZIP entries, raw single-file MP4, Range 206/416, HEAD, secret scrub, and rejects invalid/oversized/cross-origin", async () => {
  const zipBytes = buildStoredZip([
    { name: "evidence/demo.mp4", data: FAKE_MP4 },
    { name: "evidence/shot.png", data: FAKE_PNG },
    {
      name: "report.md",
      data: Buffer.from(`# Report\nToken: ${SAMPLE_SECRET}\n`, "utf8"),
    },
    { name: "evil.html", data: Buffer.from("<script>alert(1)</script>", "utf8") },
  ]);
  const descriptors: readonly RunArtifactDescriptor[] = [
    {
      id: 101,
      name: "evidence-bundle",
      sizeInBytes: zipBytes.byteLength,
      expired: false,
      createdAt: "2026-04-20T12:00:00Z",
      updatedAt: "2026-04-20T12:00:00Z",
    },
    {
      id: 202,
      name: "raw-demo.mp4",
      sizeInBytes: FAKE_MP4.byteLength,
      expired: false,
      createdAt: "2026-04-20T12:01:00Z",
      updatedAt: "2026-04-20T12:01:00Z",
    },
  ];
  const fetcher: RunArtifactsFetcher = {
    async listRunArtifacts(repo, runId) {
      assert.equal(repo, "acme/web");
      assert.equal(runId, "987654");
      return descriptors;
    },
    async downloadRunArtifact(_repo, artifactId) {
      if (artifactId === 101) return zipBytes;
      if (artifactId === 202) return FAKE_MP4;
      if (artifactId === 303) {
        throw new Error(
          `Binary download exceeds maximum size (${DEFAULT_MAX_MEDIA_ARTIFACT_BYTES} bytes)`,
        );
      }
      throw new Error("HTTP 404");
    },
  };

  const server = await startDashboardServer({
    getSnapshot: () => makeSnapshot(["acme/web"]),
    fetchRunArtifacts: fetcher,
  });
  try {
    const authHeaders = { "x-console-token": server.csrfToken };

    const crossOrigin = await fetch(`${server.url}/api/runs/acme%2Fweb/987654/artifacts`);
    assert.equal(crossOrigin.status, 403);

    const unmonitored = await fetch(`${server.url}/api/runs/other%2Frepo/987654/artifacts`, {
      headers: authHeaders,
    });
    assert.equal(unmonitored.status, 403);

    const listRes = await fetch(`${server.url}/api/runs/acme%2Fweb/987654/artifacts`, {
      headers: authHeaders,
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      readonly repository: string;
      readonly runId: string;
      readonly artifacts: readonly RunArtifactDescriptor[];
    };
    assert.equal(listJson.repository, "acme/web");
    assert.equal(listJson.artifacts.length, 2);

    const rangeRes = await fetch(
      `${server.url}/api/runs/acme%2Fweb/987654/artifacts/101/media?entry=evidence/demo.mp4`,
      { headers: { ...authHeaders, range: "bytes=4-7" } },
    );
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get("content-type"), "video/mp4");
    assert.equal(rangeRes.headers.get("accept-ranges"), "bytes");
    assert.equal(rangeRes.headers.get("content-range"), `bytes 4-7/${FAKE_MP4.byteLength}`);
    assert.equal(rangeRes.headers.get("x-content-type-options"), "nosniff");
    assert.match(rangeRes.headers.get("content-security-policy") ?? "", /media-src 'self'/u);
    assert.deepEqual(new Uint8Array(await rangeRes.arrayBuffer()), FAKE_MP4.slice(4, 8));

    const badRange = await fetch(
      `${server.url}/api/runs/acme%2Fweb/987654/artifacts/101/media?entry=evidence/demo.mp4`,
      { headers: { ...authHeaders, range: "bytes=500-600" } },
    );
    assert.equal(badRange.status, 416);

    const headRes = await fetch(`${server.url}/api/runs/acme%2Fweb/987654/artifacts/202/media`, {
      method: "HEAD",
      headers: authHeaders,
    });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get("content-type"), "video/mp4");
    assert.equal(headRes.headers.get("content-length"), String(FAKE_MP4.byteLength));
    assert.equal((await headRes.arrayBuffer()).byteLength, 0);

    const rawRes = await fetch(`${server.url}/api/runs/acme%2Fweb/987654/artifacts/202/media`, {
      headers: authHeaders,
    });
    assert.equal(rawRes.status, 200);
    assert.equal(rawRes.headers.get("content-type"), "video/mp4");
    assert.deepEqual(new Uint8Array(await rawRes.arrayBuffer()), FAKE_MP4);

    const mdRes = await fetch(
      `${server.url}/api/runs/acme%2Fweb/987654/artifacts/101/media?entry=report.md`,
      { headers: authHeaders },
    );
    assert.equal(mdRes.status, 200);
    const mdText = await mdRes.text();
    assert.equal(mdText.includes(SAMPLE_SECRET), false);
    assert.match(mdText, /# Report/u);

    const evilRes = await fetch(
      `${server.url}/api/runs/acme%2Fweb/987654/artifacts/101/media?entry=evil.html`,
      { headers: authHeaders },
    );
    assert.equal(evilRes.status, 415);

    const traversalRes = await fetch(
      `${server.url}/api/runs/acme%2Fweb/987654/artifacts/101/media?entry=../etc/passwd`,
      { headers: authHeaders },
    );
    assert.equal(traversalRes.status, 400);

    const oversizedRes = await fetch(
      `${server.url}/api/runs/acme%2Fweb/987654/artifacts/303/media`,
      { headers: authHeaders },
    );
    assert.equal(oversizedRes.status, 413);
  } finally {
    await server.close();
  }
});

test("M1 createGitHubRunArtifactsFetcher passes 50 MiB cap to downloadBinary and parses artifact list", async () => {
  let seenMaxBytes: number | undefined;
  let seenDownloadUrl = "";
  const fetcher = createGitHubRunArtifactsFetcher({
    async getJson(url: string) {
      assert.equal(url, "/repos/acme/web/actions/runs/555/artifacts?per_page=100");
      return {
        data: {
          artifacts: [
            {
              id: 77,
              name: "video-artifact",
              size_in_bytes: 1234,
              expired: false,
              created_at: "2026-04-20T00:00:00Z",
              updated_at: "2026-04-20T00:00:00Z",
            },
          ],
        },
      };
    },
    async downloadBinary(url: string, options?: { readonly maxBytes?: number }) {
      seenDownloadUrl = url;
      seenMaxBytes = options?.maxBytes;
      return FAKE_PNG;
    },
  } as unknown as Parameters<typeof createGitHubRunArtifactsFetcher>[0]);
  const list = await fetcher.listRunArtifacts("acme/web", "555");
  assert.equal(list.length, 1);
  assert.equal(list[0]?.id, 77);
  assert.equal(list[0]?.name, "video-artifact");
  const data = await fetcher.downloadRunArtifact("acme/web", 77);
  assert.equal(seenDownloadUrl, "/repos/acme/web/actions/artifacts/77/zip");
  assert.equal(seenMaxBytes, DEFAULT_MAX_MEDIA_ARTIFACT_BYTES);
  assert.deepEqual(data, FAKE_PNG);
});

test("M1 dispatch sends return_run_details=true on transport and gh clients and allows multiline ad-hoc-agent task_instructions", async () => {
  assert.ok(ALLOWED_HIL_WORKFLOWS.includes("ad-hoc-agent.yml"));
  assert.ok(ALLOWED_HIL_WORKFLOWS.includes("on-ad-hoc-agent.yml"));
  assert.equal(isDispatchableWorkflowFile("ad-hoc-agent.yml"), true);
  assert.equal(isDispatchableWorkflowFile("discovery.yml"), true);
  assert.equal(isDispatchableWorkflowFile("dossier.yml"), false);

  let transportBody: Record<string, unknown> | undefined;
  const transportClient = createTransportHilMutationClient({
    async requestJson<T = unknown>(req: { readonly body?: unknown }) {
      transportBody = req.body as Record<string, unknown> | undefined;
      return {
        status: 200,
        data: {
          workflow_run_id: 424242,
          run_url: "https://api.github.com/repos/acme/web/actions/runs/424242",
          html_url: "https://github.com/acme/web/actions/runs/424242",
        } as T,
      };
    },
    async postGraphql<T = unknown>() {
      return {} as T;
    },
  });
  const transportRes = await transportClient.dispatchWorkflow({
    repository: "acme/web",
    workflow: "ad-hoc-agent.yml",
    ref: "main",
    inputs: { task_instructions: "line 1\nline 2" },
  });
  assert.equal(transportBody?.return_run_details, true);
  assert.equal(transportRes?.workflowRunId, 424242);
  assert.equal(transportRes?.htmlUrl, "https://github.com/acme/web/actions/runs/424242");

  const ghCalls: Array<readonly string[]> = [];
  const ghClient = createGhHilMutationClient(async (_file, args) => {
    ghCalls.push(args);
    return {
      stdout: JSON.stringify({
        workflow_run_id: 777888,
        run_url: "https://api.github.com/repos/acme/web/actions/runs/777888",
        html_url: "https://github.com/acme/web/actions/runs/777888",
      }),
      stderr: "",
    };
  }, 5000);
  const ghRes = await ghClient.dispatchWorkflow({
    repository: "acme/web",
    workflow: "ad-hoc-agent.yml",
    ref: "main",
    inputs: { task_instructions: "Step 1\nStep 2", capability: "research" },
  });
  assert.equal(ghRes?.workflowRunId, 777888);
  assert.ok(ghCalls[0]?.includes("return_run_details=true"));

  const server = await startDashboardServer({
    getSnapshot: () => makeSnapshot(["acme/web"]),
    hil: {
      enabled: true,
      allowedRepositories: ["acme/web"],
      mutationClient: transportClient,
    },
  });
  try {
    const headers = {
      "content-type": "application/json",
      "x-console-token": server.csrfToken,
      origin: server.url,
      "sec-fetch-site": "same-origin",
    };
    const okRes = await fetch(`${server.url}/api/hil/dispatch`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        repository: "acme/web",
        workflow: "ad-hoc-agent.yml",
        ref: "main",
        inputs: { task_instructions: "Line 1\r\nLine 2\0safe", mode: "dry-run" },
      }),
    });
    assert.equal(okRes.status, 202);
    const okJson = (await okRes.json()) as Record<string, unknown>;
    assert.equal(okJson.workflowRunId, 424242);
    assert.equal(okJson.htmlUrl, "https://github.com/acme/web/actions/runs/424242");
    assert.equal(
      (transportBody?.inputs as Record<string, string>)?.task_instructions,
      "Line 1\nLine 2safe",
    );

    const cjkPrompt = "漢".repeat(6000);
    const cjkRes = await fetch(`${server.url}/api/hil/dispatch`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        repository: "acme/web",
        workflow: "ad-hoc-agent.yml",
        ref: "main",
        inputs: { task_instructions: cjkPrompt },
      }),
    });
    assert.equal(cjkRes.status, 202);
    assert.equal((transportBody?.inputs as Record<string, string>)?.task_instructions, cjkPrompt);

    const badNonAdHoc = await fetch(`${server.url}/api/hil/dispatch`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        repository: "acme/web",
        workflow: "explore.yml",
        ref: "main",
        inputs: { task_instructions: "Line 1\nLine 2" },
      }),
    });
    assert.equal(badNonAdHoc.status, 400);

    const tooLong = await fetch(`${server.url}/api/hil/dispatch`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        repository: "acme/web",
        workflow: "ad-hoc-agent.yml",
        ref: "main",
        inputs: { task_instructions: "a".repeat(8001) },
      }),
    });
    assert.equal(tooLong.status, 400);
  } finally {
    await server.close();
  }
});

test("M1 cancel-run and DELETE run/artifact enforce CSRF, Origin, allowlist, audit logging, and refresh trigger", async () => {
  const calls: string[] = [];
  const mutated: string[] = [];
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "m1-audit-"));
  const auditPath = path.join(tmpDir, "audit.v1.jsonl");
  const server = await startDashboardServer({
    getSnapshot: () => makeSnapshot(["acme/web"]),
    triggerRepoRefresh: (repo) => mutated.push(repo),
    auditLog: { filePath: auditPath },
    hil: {
      enabled: true,
      allowedRepositories: ["acme/web"],
      mutationClient: {
        async dispatchWorkflow() {
          return {};
        },
        async updateLabel() {},
        async setIssueField() {},
        async cancelRun({ repository, runId }) {
          calls.push(`cancel:${repository}:${runId}`);
        },
        async deleteRun({ repository, runId }) {
          calls.push(`delete-run:${repository}:${runId}`);
        },
        async deleteArtifact({ repository, artifactId }) {
          calls.push(`delete-artifact:${repository}:${artifactId}`);
        },
      },
    },
  });
  try {
    const auth = {
      "x-console-token": server.csrfToken,
      origin: server.url,
      "sec-fetch-site": "same-origin",
    };

    const unauthCancel = await fetch(`${server.url}/api/hil/cancel-run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repository: "acme/web", runId: 111 }),
    });
    assert.equal(unauthCancel.status, 403);

    const deniedCancel = await fetch(`${server.url}/api/hil/cancel-run`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ repository: "other/repo", runId: 111 }),
    });
    assert.equal(deniedCancel.status, 403);

    const cancelRes = await fetch(`${server.url}/api/hil/cancel-run`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ repository: "acme/web", runId: 111 }),
    });
    assert.equal(cancelRes.status, 202);
    assert.equal(((await cancelRes.json()) as { readonly canceled: boolean }).canceled, true);

    const badOriginDelete = await fetch(`${server.url}/api/hil/runs/acme%2Fweb/222`, {
      method: "DELETE",
      headers: { ...auth, origin: "http://evil.example" },
    });
    assert.equal(badOriginDelete.status, 403);

    const delRunRes = await fetch(`${server.url}/api/hil/runs/acme%2Fweb/222`, {
      method: "DELETE",
      headers: auth,
    });
    assert.equal(delRunRes.status, 200);
    assert.equal(((await delRunRes.json()) as { readonly deleted: boolean }).deleted, true);

    const delArtifactRes = await fetch(`${server.url}/api/hil/artifacts/acme%2Fweb/333`, {
      method: "DELETE",
      headers: auth,
    });
    assert.equal(delArtifactRes.status, 200);

    assert.deepEqual(calls, [
      "cancel:acme/web:111",
      "delete-run:acme/web:222",
      "delete-artifact:acme/web:333",
    ]);
    assert.deepEqual(mutated, ["acme/web", "acme/web", "acme/web"]);
    const auditEntries = createAuditLogger({ filePath: auditPath }).readRecent();
    assert.deepEqual(
      auditEntries.map((e) => `${e.action}:${e.outcome}`),
      [
        "hil.cancel-run:denied",
        "hil.cancel-run:allowed",
        "hil.delete-run:allowed",
        "hil.delete-artifact:allowed",
      ],
    );
  } finally {
    await server.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("M1 server sends media-src 'self' CSP and Cache-Control: no-cache on HTML views while keeping APIs no-store", async () => {
  const server = await startDashboardServer({
    getSnapshot: () => makeSnapshot(["acme/web"]),
    terminal: { enabled: true },
  });
  try {
    const rootRes = await fetch(`${server.url}/`);
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.headers.get("cache-control"), "no-cache");
    const csp = rootRes.headers.get("content-security-policy") ?? "";
    assert.match(csp, /media-src 'self';/u);
    assert.doesNotMatch(csp, /'unsafe-inline'/u);

    const reportRes = await fetch(`${server.url}/report`);
    assert.equal(reportRes.status, 200);
    assert.equal(reportRes.headers.get("cache-control"), "no-cache");

    const stateRes = await fetch(`${server.url}/api/state`);
    assert.equal(stateRes.status, 200);
    assert.equal(stateRes.headers.get("cache-control"), "no-store");
  } finally {
    await server.close();
  }
});
