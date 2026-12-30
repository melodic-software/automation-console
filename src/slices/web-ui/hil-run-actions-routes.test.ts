import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createAuditLogger } from "./audit-log.ts";
import { startDashboardServer } from "./dashboard-server.ts";
import { makeRepoSnapshot } from "./test-server.ts";

test("cancel-run and DELETE run/artifact enforce CSRF, Origin, allowlist, audit logging, and refresh trigger", async () => {
  const calls: string[] = [];
  const mutated: string[] = [];
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ac-run-actions-"));
  const auditPath = path.join(tmpDir, "audit.v1.jsonl");
  const server = await startDashboardServer({
    getSnapshot: () => makeRepoSnapshot(["acme/web"]),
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
