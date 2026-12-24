import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { runCli } from "./cli.ts";
import {
  buildAutomationSpanAttributes,
  buildOtlpSpanRecord,
  deriveTraceContext,
} from "./shared/contracts/index.ts";

test("automation-console CLI validates --since and forwards cutover timestamp", async () => {
  await assert.rejects(
    () =>
      runCli(["bottlenecks", "--since", "bad-date"], {
        token: null,
        observedAt: "2026-12-05T12:00:00Z",
      }),
    /--since must be a valid ISO-8601 timestamp/u,
  );
});

test("automation-console CLI applies --since cutover filter to offline telemetry files across bottlenecks, trace, and dashboard", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "automation-console-since-"));
  try {
    const cutoff = "2026-12-05T10:00:00Z";
    const oldMs = Date.parse("2026-12-04T09:00:00Z");
    const newMs = Date.parse("2026-12-05T11:00:00Z");

    const oldRoot = deriveTraceContext({
      stage: "pr-pipeline",
      runId: "101",
      runAttempt: 1,
    });
    const newRoot = deriveTraceContext({
      stage: "pr-pipeline",
      runId: "202",
      runAttempt: 1,
    });

    const prSpan = (runId: string, traceparent: string, endMs: number) =>
      buildOtlpSpanRecord({
        traceparent,
        spanName: "automation.pr-pipeline",
        startTimeUnixNano: String(BigInt(endMs - 2000) * 1_000_000n),
        endTimeUnixNano: String(BigInt(endMs) * 1_000_000n),
        statusCode: "OK",
        attributes: {
          ...buildAutomationSpanAttributes({
            capability: "pull-request-review",
            stage: "pr-pipeline",
            harness: "claude-code",
            provider: "anthropic",
            workType: "review",
            routingEnforcement: "catalog-enforced",
            stopReason: "completed",
            status: "pass",
            runId,
            model: "claude-sonnet-4-6",
            turnsUsed: 1,
            durationMs: 2000,
            inputTokens: 100,
            outputTokens: 20,
          }),
          "automation.entity.kind": "pr",
          "automation.entity.id": runId,
        },
      });
    const oldSpan = prSpan("101", oldRoot.traceparent, oldMs);
    const newSpan = prSpan("202", newRoot.traceparent, newMs);

    const telemetryPath = path.join(dir, "telemetry.jsonl");
    writeFileSync(
      telemetryPath,
      `${[
        JSON.stringify(oldSpan),
        JSON.stringify(newSpan),
        JSON.stringify({
          kind: "e2e-lead-time",
          leadTimeMs: 900_000,
          recordedAt: "2026-12-04T09:05:00Z",
        }),
        JSON.stringify({
          kind: "e2e-lead-time",
          leadTimeMs: 120_000,
          recordedAt: "2026-12-05T11:05:00Z",
        }),
      ].join("\n")}\n`,
      "utf8",
    );

    const snapshotPath = path.join(dir, "snapshot.json");
    writeFileSync(
      snapshotPath,
      JSON.stringify([
        {
          owner: "org",
          repo: "demo",
          observedAt: "2026-12-05T12:00:00Z",
          prs: [],
        },
      ]),
      "utf8",
    );

    const bottlenecksRes = await runCli(
      ["bottlenecks", "--telemetry", telemetryPath, "--since", cutoff, "--json"],
      { observedAt: "2026-12-05T12:00:00Z" },
    );
    assert.equal(bottlenecksRes.exitCode, 0);
    const bottlenecksPayload = JSON.parse(bottlenecksRes.stdout) as {
      readonly kpiRollup: {
        readonly e2eLeadTime: {
          readonly count: number;
          readonly p50Ms: number | null;
        };
      };
    };
    assert.equal(bottlenecksPayload.kpiRollup.e2eLeadTime.count, 1);
    assert.equal(bottlenecksPayload.kpiRollup.e2eLeadTime.p50Ms, 120_000);

    const traceRes = await runCli(
      ["trace", "--telemetry", telemetryPath, "--since", cutoff, "--json"],
      { observedAt: "2026-12-05T12:00:00Z" },
    );
    assert.equal(traceRes.exitCode, 0);
    const tracePayload = JSON.parse(traceRes.stdout) as {
      readonly traces: readonly { readonly traceId: string }[];
    };
    assert.equal(tracePayload.traces.length, 1);
    assert.equal(tracePayload.traces[0]?.traceId, newRoot.traceId);

    for (const args of [
      ["dashboard", "--telemetry", telemetryPath, "--since", cutoff],
      ["dashboard", "--snapshot", snapshotPath, "--telemetry", telemetryPath, "--since", cutoff],
      ["dashboard", "--input", telemetryPath, "--since", cutoff],
    ]) {
      const dashRes = await runCli(args, {
        observedAt: "2026-12-05T12:00:00Z",
      });
      assert.equal(dashRes.exitCode, 0);
      assert.match(dashRes.stdout, /1 trace \/ 1 span\b/u);
      assert.match(dashRes.stdout, new RegExp(newRoot.traceId.slice(0, 12), "u"));
      assert.doesNotMatch(dashRes.stdout, new RegExp(oldRoot.traceId.slice(0, 12), "u"));
    }

    const lifecycleEvent = (
      eventId: string,
      runId: string,
      timestamp: string,
      traceparent: string,
    ) => ({
      schemaVersion: 1,
      eventId,
      eventType: "stage.completed",
      timestamp,
      traceparent,
      repository: "org/demo",
      stage: "work",
      status: "completed",
      runRef: {
        id: runId,
        url: `https://github.com/org/demo/actions/runs/${runId}`,
        runner: "ubuntu-24.04",
        attempt: 1,
      },
      deepLinks: [],
      dispatchMetadata: {},
    });
    const lifecyclePath = path.join(dir, "lifecycle.jsonl");
    writeFileSync(
      lifecyclePath,
      `${[
        JSON.stringify(
          lifecycleEvent("lc-old", "101", "2026-12-04T09:00:00Z", oldRoot.traceparent),
        ),
        JSON.stringify(
          lifecycleEvent("lc-new", "202", "2026-12-05T11:00:00Z", newRoot.traceparent),
        ),
      ].join("\n")}\n`,
      "utf8",
    );
    const lcTraceRes = await runCli(
      ["trace", "--telemetry", lifecyclePath, "--since", cutoff, "--json"],
      { observedAt: "2026-12-05T12:00:00Z" },
    );
    assert.equal(lcTraceRes.exitCode, 0);
    const lcPayload = JSON.parse(lcTraceRes.stdout) as {
      readonly traces: readonly { readonly traceId: string }[];
    };
    assert.equal(lcPayload.traces.length, 1);
    assert.equal(lcPayload.traces[0]?.traceId, newRoot.traceId);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
