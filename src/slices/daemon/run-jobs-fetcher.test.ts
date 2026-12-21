import assert from "node:assert/strict";
import { test } from "node:test";

import { createGitHubRunJobsFetcher } from "./run-jobs-fetcher.ts";

test("createGitHubRunJobsFetcher normalizes jobs/steps, caches completed runs, and rejects invalid inputs", async () => {
  let calls = 0;
  let now = 1_000_000;
  const fetcher = createGitHubRunJobsFetcher(
    {
      getJson: async (routePath) => {
        calls += 1;
        if (routePath.includes("/99999/")) throw new Error("HTTP 404");
        return {
          data: {
            jobs: [
              {
                id: 101,
                name: "CI Checks",
                status: "completed",
                conclusion: "failure",
                started_at: "2026-12-21T09:00:00Z",
                completed_at: "2026-12-21T09:01:30Z",
                runner_name: "melo-desk-001",
                html_url: "https://github.com/acme/web/actions/runs/50821117742/job/101",
                steps: [
                  {
                    number: 1,
                    name: "Set up job",
                    status: "completed",
                    conclusion: "success",
                    started_at: "2026-12-21T09:00:00Z",
                    completed_at: "2026-12-21T09:00:05Z",
                  },
                  {
                    number: 2,
                    name: "Run tests",
                    status: "completed",
                    conclusion: "failure",
                    started_at: "2026-12-21T09:00:05Z",
                    completed_at: "2026-12-21T09:01:28Z",
                  },
                ],
              },
            ],
          } as never,
          fromCache: false,
          status: 200,
        };
      },
    },
    () => now,
  );

  assert.equal(await fetcher("../bad", "50821117742"), null);
  assert.equal(await fetcher("acme/web", "cycle-1-acme-web-pr-1"), null);
  assert.equal(calls, 0);

  const first = await fetcher("acme/web", "50821117742");
  assert.equal(calls, 1);
  assert.equal(first?.length, 1);
  assert.equal(first?.[0]?.name, "CI Checks");
  assert.equal(first?.[0]?.runnerName, "melo-desk-001");
  assert.equal(first?.[0]?.steps.length, 2);
  assert.equal(first?.[0]?.steps[1]?.conclusion, "failure");

  now += 60_000;
  const second = await fetcher("acme/web", "50821117742");
  assert.equal(calls, 1);
  assert.deepEqual(second, first);

  assert.equal(await fetcher("acme/web", "99999"), null);
  assert.equal(calls, 2);
  assert.equal(await fetcher("acme/web", "99999"), null);
  assert.equal(calls, 2);
});

test("createGitHubRunJobsFetcher follows pagination when hasNextPage is true", async () => {
  const requestedPages: string[] = [];
  const fetcher = createGitHubRunJobsFetcher({
    getJson: async (routePath) => {
      requestedPages.push(routePath);
      if (routePath.endsWith("&page=1")) {
        return {
          data: {
            jobs: [{ id: 1, name: "Job 1", status: "completed", conclusion: "success", steps: [] }],
          } as never,
          hasNextPage: true,
          fromCache: false,
          status: 200,
        };
      }
      return {
        data: {
          jobs: [{ id: 2, name: "Job 2", status: "completed", conclusion: "failure", steps: [] }],
        } as never,
        hasNextPage: false,
        fromCache: false,
        status: 200,
      };
    },
  });

  const jobs = await fetcher("acme/web", "50821117743");
  assert.equal(requestedPages.length, 2);
  assert.equal(jobs?.length, 2);
  assert.equal(jobs?.[1]?.conclusion, "failure");
});
