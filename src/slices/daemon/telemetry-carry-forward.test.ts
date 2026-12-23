import assert from "node:assert/strict";
import { test } from "node:test";

import { createGitHubEtagClient, createTelemetryCollector } from "./index.ts";

const OBSERVED_AT = "2026-12-10T12:00:00Z";

function mainRun(id: number, conclusion: string) {
  return {
    id,
    status: "completed",
    conclusion,
    event: "push",
    head_branch: "main",
    path: ".github/workflows/pr-require-checks.yml",
    created_at: "2026-12-09T10:00:00Z",
    updated_at: "2026-12-09T10:05:00Z",
  };
}

function mergedPr(number: number, title: string) {
  return {
    number,
    title,
    created_at: "2026-12-08T10:00:00Z",
    updated_at: "2026-12-09T10:00:00Z",
    merged_at: "2026-12-09T10:00:00Z",
  };
}

interface Cycle {
  readonly general: readonly object[] | null;
  readonly main: readonly object[] | null;
  readonly prPages: readonly (readonly object[] | null)[];
}

/** Pad to the page size so the collector requests the next page. */
function fullPage(...pulls: object[]) {
  const open = Array.from({ length: 100 - pulls.length }, (_, i) => ({ number: 1000 + i }));
  return [...pulls, ...open];
}

function json(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, headers });
}

function failure(): Response {
  return new Response("boom", { status: 500 });
}

function respondPulls(target: URL, pages: Cycle["prPages"]): Response {
  const page = Number(target.searchParams.get("page"));
  const pulls = pages[page - 1];
  if (!pulls) return failure();
  const next = `<https://api.github.com${target.pathname}?page=${page + 1}>; rel="next"`;
  return json(pulls, page < pages.length ? { link: next } : {});
}

function respondRuns(runs: readonly object[] | null): Response {
  return runs ? json({ workflow_runs: runs }) : failure();
}

function respond(target: URL, cycle: Cycle): Response {
  if (target.pathname.endsWith("/pulls")) return respondPulls(target, cycle.prPages);
  if (target.pathname.endsWith("/artifacts")) return json({ artifacts: [] });
  if (target.pathname.endsWith("/pr-require-checks.yml/runs")) return respondRuns(cycle.main);
  if (target.pathname.endsWith("/actions/runs")) return respondRuns(cycle.general);
  return json({ workflow_runs: [], jobs: [] });
}

function createHarness() {
  let cycle: Cycle = { general: [], main: [], prPages: [[]] };
  const client = createGitHubEtagClient({
    token: "ghs_test",
    fetchImpl: async (url) => respond(new URL(String(url)), cycle),
  });
  const collector = createTelemetryCollector({ client });
  return async (next: Cycle) => {
    cycle = next;
    return collector.collectCycle({
      targets: [{ owner: "acme", repo: "app", defaultBranch: "main" }],
      snapshots: [],
      observedAt: OBSERVED_AT,
    });
  };
}

const ofKind = (events: readonly Record<string, unknown>[], kind: string) =>
  events.filter((ev) => ev.kind === kind);

test("a failed general runs fetch keeps fresh main-branch results and carries general runs", async () => {
  const collect = createHarness();
  const success = mainRun(1, "success");
  const first = await collect({ general: [success], main: [success], prPages: [[]] });
  const failure = mainRun(2, "failure");
  const second = await collect({ general: null, main: [failure], prPages: [[]] });

  assert.deepEqual(
    ofKind(second, "main-branch-ci").map((ev) => ev.runId),
    [2],
  );
  assert.deepEqual(ofKind(second, "workflow-run"), ofKind(first, "workflow-run"));

  const third = await collect({ general: null, main: null, prPages: [[]] });
  assert.deepEqual(ofKind(third, "main-branch-ci"), ofKind(second, "main-branch-ci"));
  assert.deepEqual(ofKind(third, "main-branch-ci-coverage"), []);
});

test("a failed later PR page merges fresh PRs over carried-forward records", async () => {
  const collect = createHarness();
  const runs = { general: [], main: [] };
  await collect({
    ...runs,
    prPages: [fullPage(mergedPr(1, "feat: one")), [mergedPr(2, "feat: two")]],
  });
  const partial = await collect({
    ...runs,
    prPages: [fullPage(mergedPr(3, "feat: three"), mergedPr(1, 'Revert "feat: one"')), null],
  });
  const summarize = (events: readonly Record<string, unknown>[]) =>
    ofKind(events, "pr-merge")
      .map((ev) => [ev.prNumber, ev.reverted])
      .sort((a, b) => Number(a[0]) - Number(b[0]));
  const expected = [
    [1, true],
    [2, false],
    [3, false],
  ];
  assert.deepEqual(summarize(partial), expected);
  assert.equal(ofKind(partial, "e2e-lead-time").length, 3);

  const outage = await collect({ ...runs, prPages: [null] });
  assert.deepEqual(summarize(outage), expected);
});
