import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  createGitHubEtagClient,
  createTelemetryCollector,
  loadArtifactDiskCache,
} from "./index.ts";
import { buildTestZip } from "./test-zip.ts";

const OUTCOME_LINE = JSON.stringify({
  kind: "lane-outcome",
  lane: "pr-review",
  outcome: "success",
  recordedAt: "2026-12-16T04:00:00Z",
});

async function collectArtifact(jsonl: string) {
  const warnings: string[] = [];
  const zip = buildTestZip([{ name: "telemetry.jsonl", content: jsonl }]);
  const collector = createTelemetryCollector({
    cacheFilePath: null,
    onWarning: (repository, message) => warnings.push(`${repository}: ${message}`),
    client: createGitHubEtagClient({
      token: "ghs_test_token",
      fetchImpl: async (url) => {
        const target = String(url);
        if (target.endsWith("/zip")) return new Response(Buffer.from(zip));
        if (!target.includes("/actions/artifacts?")) {
          return Response.json({ workflow_runs: [], pulls: [] });
        }
        const artifact = {
          id: 9001,
          name: "automation-telemetry-9001-1",
          expired: false,
          created_at: "2026-12-16T04:00:00Z",
          workflow_run: { id: 9001, run_attempt: 1 },
        };
        return Response.json({ total_count: 1, artifacts: [artifact] });
      },
    }),
  });
  const records = await collector.collectCycle({
    targets: [{ owner: "acme", repo: "app" }],
    snapshots: [],
    observedAt: "2026-12-16T04:10:00Z",
  });
  return { warnings, lanes: records.map(({ lane }) => lane) };
}

test("the collector counts the broken JSONL lines of an artifact and keeps its other records", async () => {
  const broken = await collectArtifact(`{"kind":"lane-out\n\n${OUTCOME_LINE}\n42\n`);
  assert.deepEqual(broken.lanes, ["pr-review"]);
  assert.deepEqual(broken.warnings, [
    "acme/app: artifact 9001 is incomplete: broken JSONL lines skipped: 2",
  ]);

  const whole = await collectArtifact(`${OUTCOME_LINE}\n`);
  assert.deepEqual(whole, { warnings: [], lanes: ["pr-review"] });
});

test("the artifact disk cache counts its broken JSONL lines and keeps its other entries", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ac-broken-cache-"));
  try {
    const filePath = path.join(dir, "artifact-cache.jsonl");
    const entryLine = JSON.stringify({ id: 7, repository: "acme/app", cachedAtMs: 1, records: [] });
    const load = (content: string) => {
      writeFileSync(filePath, content);
      const warnings: string[] = [];
      const entries = loadArtifactDiskCache({
        filePath,
        nowMs: () => 2,
        onWarning: (_repository, message) => warnings.push(message),
      });
      return { warnings, ids: entries.map(({ id }) => id) };
    };
    assert.deepEqual(load(`${entryLine}\n`), { warnings: [], ids: [7] });
    assert.deepEqual(load(`${entryLine}\n{"id":8,"repos`), {
      warnings: ["artifact disk cache is incomplete: broken JSONL lines skipped: 1"],
      ids: [7],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
