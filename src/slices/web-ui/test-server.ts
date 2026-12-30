import http from "node:http";

import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import type { DashboardSnapshot } from "./dashboard-server.ts";

export interface TestServer {
  readonly url: string;
  readonly close: () => Promise<void>;
}

export function emptySnapshot(observedAt: string) {
  return {
    status: computeFleetStatus([], { observedAt }),
    bottlenecks: analyzeBottlenecks({ observedAt }),
    traces: queryTraces([], { observedAt }),
  };
}

export function makeRepoSnapshot(
  repos: readonly string[],
  { observedAt = "2026-12-27T01:00:00Z", cycleCount = 1 } = {},
): DashboardSnapshot {
  return {
    status: {
      observedAt,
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
    collector: { cycleCount },
  } as unknown as DashboardSnapshot;
}

export function listenOnLoopback(handler: http.RequestListener): Promise<TestServer> {
  const server = http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("failed to bind loopback test server"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}

export function rawGetStatus(
  baseUrl: string,
  path: string,
  headers: http.OutgoingHttpHeaders = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const port = Number(new URL(baseUrl).port);
    const req = http.request({ host: "127.0.0.1", port, path, method: "GET", headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

export async function readChunksUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (accumulated: string) => boolean,
  timeoutMs = 3000,
): Promise<string> {
  const decoder = new TextDecoder();
  let buf = "";
  const deadline = Date.now() + timeoutMs;
  while (!predicate(buf)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error(`Timed out waiting for SSE chunk. Received:\n${buf}`);
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      const next = await Promise.race([
        reader.read(),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => rej(new Error("SSE read timeout")), remaining);
        }),
      ]);
      if (next.done) break;
      buf += decoder.decode(next.value, { stream: true });
    } finally {
      clearTimeout(timer);
    }
  }
  return buf;
}
