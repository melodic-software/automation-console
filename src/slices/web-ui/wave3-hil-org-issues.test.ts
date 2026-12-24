import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createAuditLogger } from "./audit-log.ts";
import { resolveHilAccess } from "./hil-validators.ts";
import { startDashboardServer } from "./index.ts";
import { emptySnapshot } from "./test-server.ts";

test("Wave 3 --hil-org dynamic allowlist, GET /api/entity/issues, and POST /api/hil/issue work end-to-end", async () => {
  const access = resolveHilAccess({
    allowedOrgs: ["acme"],
    getDiscoveredRepositories: () => ["acme/web", "acme/api", "other/repo"],
  });
  assert.equal(access.dispatch, true);
  assert.equal(access.signal, true);
  assert.deepEqual(access.allowedRepos, ["acme/api", "acme/web"]);
  assert.equal(access.isRepoAllowed("acme/web"), true);
  assert.equal(access.isRepoAllowed("acme/unmonitored"), false);
  assert.equal(access.isRepoAllowed("other/repo"), false);

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ac-wave3-hil-"));
  const createdIssues: unknown[] = [];
  const snap = emptySnapshot("2026-12-24T09:00:00.000Z");
  const snapWithRepo = {
    ...snap,
    status: {
      ...snap.status,
      repositories: [
        {
          repository: "acme/web",
          observedAt: "2026-12-24T09:00:00.000Z",
          prCount: 0,
          readyCount: 0,
          waitingCount: 0,
          blockedCount: 0,
          activeWipSlots: 0,
          maxConcurrent: 3,
          openReadyIssues: 1,
          ciRegressions: [],
          verdicts: [],
        },
      ],
    },
  };

  const server = await startDashboardServer({
    host: "127.0.0.1",
    port: 0,
    getSnapshot: () => snapWithRepo as never,
    hil: { allowedOrgs: ["acme"] },
    auditLog: createAuditLogger({ filePath: path.join(tmpDir, "audit.v1.jsonl") }),
    hilEntityClient: {
      fetchIssuesList: async (repo, state) => [
        {
          number: 77,
          title: `Issue in ${repo} (${state})`,
          state: "OPEN",
          url: `https://github.com/${repo}/issues/77`,
          author: "octocat",
          updatedAt: "2026-12-24T09:00:00Z",
          commentCount: 2,
          labels: [
            {
              id: 1,
              name: "needs-research",
              color: "0e8a16",
              description: "",
              isDefault: false,
              role: "command",
              roleLabel: "Command",
              roleHint: "Triggers automated stage",
            },
          ],
        },
      ],
      createIssue: async (params) => {
        createdIssues.push(params);
        return {
          repository: params.repository,
          number: 88,
          url: `https://github.com/${params.repository}/issues/88`,
          title: params.title,
          labels: params.labels,
        };
      },
    },
  });

  try {
    const sessRes = await fetch(`${server.url}/api/session`);
    assert.equal(sessRes.status, 200);
    const sess = (await sessRes.json()) as { csrfToken: string; allowedRepositories: string[] };
    assert.deepEqual(sess.allowedRepositories, ["acme/web"]);

    const listRes = await fetch(`${server.url}/api/entity/issues?repo=acme/web&state=open`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as { issues: { number: number; title: string }[] };
    assert.equal(listBody.issues[0]?.number, 77);

    const deniedList = await fetch(`${server.url}/api/entity/issues?repo=other/repo`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(deniedList.status, 403);

    const createRes = await fetch(`${server.url}/api/hil/issue`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: server.url,
        "Sec-Fetch-Site": "same-origin",
        "X-Console-Token": sess.csrfToken,
      },
      body: JSON.stringify({
        repository: "acme/web",
        title: "Add end-to-end ideation workflow",
        body: "User-initiated issue from console",
        labels: ["needs-research"],
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { ok: boolean; issue: { number: number } };
    assert.equal(created.ok, true);
    assert.equal(created.issue.number, 88);
    assert.equal(createdIssues.length, 1);

    const deniedCreate = await fetch(`${server.url}/api/hil/issue`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: server.url,
        "Sec-Fetch-Site": "same-origin",
        "X-Console-Token": sess.csrfToken,
      },
      body: JSON.stringify({ repository: "other/repo", title: "Nope" }),
    });
    assert.equal(deniedCreate.status, 403);
  } finally {
    await server.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
