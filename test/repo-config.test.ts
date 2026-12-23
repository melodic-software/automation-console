import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeBottlenecks } from "../src/slices/bottlenecks/index.ts";
import { summarizeAutomationConfig } from "../src/slices/daemon/index.ts";
import { buildDashboardViewModel, renderMonitorFragment } from "../src/slices/dashboard/index.ts";
import { computeFleetStatus } from "../src/slices/status/index.ts";

const OBSERVED_AT = "2026-12-23T12:00:00Z";
const REPOSITORY = "acme/api";
const INERT_SETTINGS = {
  compute: { agentRunner: "ubuntu-22.04" },
  policyCascade: { enabled: true },
};
const VALID_CONFIG = { schemaVersion: 1, stages: { "code-review": { enabled: true } } };
const INVALID_CONFIG = { ...VALID_CONFIG, reviewers: ["platform-team"] };

function showConsole(config: Readonly<Record<string, unknown>>) {
  const { summary } = summarizeAutomationConfig(REPOSITORY, JSON.stringify(config));
  const snapshots = [
    { owner: "acme", repo: "api", observedAt: OBSERVED_AT, prs: [], convention: summary },
  ];
  const bottlenecks = analyzeBottlenecks({
    observedAt: OBSERVED_AT,
    repoSnapshots: snapshots,
    events: [
      {
        kind: "perf-check",
        repository: REPOSITORY,
        runId: 1,
        jobName: "unit-tests",
        durationMs: 600_000,
        recordedAt: "2026-12-23T11:00:00Z",
      },
    ],
  });
  const vm = buildDashboardViewModel({
    status: computeFleetStatus(snapshots, { observedAt: OBSERVED_AT }),
    bottlenecks,
    repoConventions: [summary],
  });
  const render = (query: string) => renderMonitorFragment(vm, new URLSearchParams(query)).html;
  return {
    summary,
    findings: bottlenecks.bottlenecks,
    configuration: render(`view=repositories&tab=configuration&open=${REPOSITORY}`),
    activity: render(`view=delivery&tab=activity&repo=${REPOSITORY}&open=code-review`),
  };
}

for (const [name, config, configValid] of [
  ["valid", VALID_CONFIG, true],
  ["invalid", INVALID_CONFIG, false],
] as const) {
  test(`${name} automation.json shows the same console with and without compute and policyCascade`, () => {
    const without = showConsole(config);
    assert.equal(without.summary.configValid, configValid);
    assert.match(without.configuration, /acme\/api/u);
    assert.match(without.activity, /code-review/u);
    assert.deepEqual(showConsole({ ...config, ...INERT_SETTINGS }), without);
  });
}
