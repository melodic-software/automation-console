import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { buildDashboardViewModel } from "../dashboard/index.ts";
import { createMonitorDaemon } from "./index.ts";

export function mainRun(
  id: number,
  conclusion: string,
  updatedAt: string,
  overrides: Readonly<Record<string, unknown>> = {},
) {
  return {
    id,
    path: ".github/workflows/pr-require-checks.yml",
    head_branch: "main",
    event: "push",
    status: "completed",
    conclusion,
    updated_at: updatedAt,
    ...overrides,
  };
}

interface BuildRunPageOpts {
  readonly startId: number;
  readonly count: number;
  readonly startMs: number;
  readonly stepMs: number;
  readonly overrides?: Readonly<Record<string, unknown>>;
  readonly conclusions?: ReadonlyMap<number, string>;
}

export function buildRunPage(opts: BuildRunPageOpts) {
  return Array.from({ length: opts.count }, (_, idx) => {
    const id = opts.startId - idx;
    return mainRun(
      id,
      opts.conclusions?.get(id) ?? "success",
      new Date(opts.startMs - idx * opts.stepMs).toISOString(),
      opts.overrides,
    );
  });
}

export function runsResponse(runs: readonly unknown[]): Response {
  return Response.json({ workflow_runs: runs });
}

export function servePages(...pages: readonly (readonly unknown[])[]) {
  return (page: number): Response => {
    const runs = pages[page - 1];
    if (!runs) throw new Error(`unexpected page ${page}`);
    return runsResponse(runs);
  };
}

export function pageNumbers(urls: readonly string[]): number[] {
  return urls.map((url) => Number(new URL(url).searchParams.get("page")));
}

interface MainRunPageHandlers {
  readonly onPrimaryPage: (page: number) => Response;
  readonly onFallbackPage?: (page: number) => Response;
}

export function createMainRunFetch(handlers: MainRunPageHandlers) {
  const primaryUrls: string[] = [];
  const fallbackUrls: string[] = [];
  const fetchImpl: typeof fetch = async (url) => {
    const target = String(url);
    if (
      target.includes(
        "/actions/workflows/pr-require-checks.yml/runs?branch=main&status=completed&per_page=100",
      )
    ) {
      primaryUrls.push(target);
      return handlers.onPrimaryPage(Number(new URL(target).searchParams.get("page")));
    }
    if (target.includes("/actions/runs?branch=")) {
      fallbackUrls.push(target);
      if (handlers.onFallbackPage) {
        return handlers.onFallbackPage(Number(new URL(target).searchParams.get("page")));
      }
      throw new Error(`unexpected fallback request: ${target}`);
    }
    if (target.includes("/actions/runs?per_page=")) return runsResponse([]);
    if (target.includes("/actions/artifacts?")) return Response.json({ artifacts: [] });
    if (target.endsWith("/graphql")) {
      return Response.json({ data: { repository: { issues: { nodes: [] } } } });
    }
    if (target.includes("/contents/automation.json")) {
      return new Response("not found", { status: 404 });
    }
    return Response.json([]);
  };
  return { fetchImpl, primaryUrls, fallbackUrls };
}

interface RunMainFetchCycleOpts extends MainRunPageHandlers {
  readonly observedAt: string;
  readonly repo: string;
}

export async function runMainFetchCycle(opts: RunMainFetchCycleOpts) {
  const { fetchImpl, primaryUrls, fallbackUrls } = createMainRunFetch(opts);
  const daemon = createMonitorDaemon({
    repos: [{ owner: "acme", repo: opts.repo, defaultBranch: "main" }],
    token: "ghs_main_red_fetch_test_token",
    nowMs: () => Date.parse(opts.observedAt),
    fetchImpl,
  });
  const state = await daemon.runCycle();
  daemon.stop();
  return { state, primaryUrls, fallbackUrls };
}

export function mergeQueueStatus(mainRedDurationMs: number | null, observedAt: string) {
  const bottlenecks = analyzeBottlenecks({
    observedAt,
    events: [{ kind: "merge-queue", evicted: false, residencyMs: 60_000 }],
  });
  const vm = buildDashboardViewModel(
    { bottlenecks, mainRedDurationMs },
    { generatedAt: observedAt },
  );
  return vm.dodScorecard.items.find((i) => i.id === "merge-queue-health")?.status;
}
