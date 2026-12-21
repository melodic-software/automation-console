/**
 * On-demand cached GitHub Actions run-jobs fetcher for the loopback Run Inspector.
 * Uses the daemon's existing ETag client (token + rate-limit reserve) and caches
 * responses in memory so tab switches or repeat opens consume zero extra API calls.
 */

import type { GitHubEtagClient } from "./github-etag-client.ts";

export interface RemoteRunStep {
  readonly number: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

export interface RemoteRunJob {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly runnerName: string | null;
  readonly htmlUrl: string | null;
  readonly steps: readonly RemoteRunStep[];
}

export type FetchRunJobsFn = (
  repository: string,
  runId: string,
) => Promise<readonly RemoteRunJob[] | null>;

const REPO_SLUG_RE = /^(?!\.{1,2}\/)[A-Za-z0-9_.-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/u;
const NUMERIC_RUN_ID_RE = /^\d{1,20}$/u;
const COMPLETED_TTL_MS = 5 * 60_000;
const ACTIVE_TTL_MS = 15_000;
const NEGATIVE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 100;
const MAX_JOB_PAGES = 10;

interface CacheEntry {
  readonly expiresAtMs: number;
  readonly jobs: readonly RemoteRunJob[] | null;
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function normalizeStep(raw: unknown, idx: number): RemoteRunStep | null {
  const obj = asObj(raw);
  if (!obj) return null;
  const name = strOrNull(obj.name);
  if (!name) return null;
  return Object.freeze({
    number: typeof obj.number === "number" && Number.isFinite(obj.number) ? obj.number : idx + 1,
    name,
    status: strOrNull(obj.status) ?? "unknown",
    conclusion: strOrNull(obj.conclusion),
    startedAt: strOrNull(obj.started_at),
    completedAt: strOrNull(obj.completed_at),
  });
}

function normalizeJob(raw: unknown): RemoteRunJob | null {
  const obj = asObj(raw);
  if (!obj) return null;
  const id = typeof obj.id === "number" && Number.isFinite(obj.id) ? obj.id : null;
  const name = strOrNull(obj.name);
  if (id === null || !name) return null;
  const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
  const steps: RemoteRunStep[] = [];
  for (let i = 0; i < rawSteps.length; i += 1) {
    const step = normalizeStep(rawSteps[i], i);
    if (step) steps.push(step);
  }
  return Object.freeze({
    id,
    name,
    status: strOrNull(obj.status) ?? "unknown",
    conclusion: strOrNull(obj.conclusion),
    startedAt: strOrNull(obj.started_at),
    completedAt: strOrNull(obj.completed_at),
    runnerName: strOrNull(obj.runner_name),
    htmlUrl: strOrNull(obj.html_url),
    steps: Object.freeze(steps),
  });
}

function setBoundedCache(cache: Map<string, CacheEntry>, key: string, entry: CacheEntry): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function appendPageJobs(rawJobs: readonly unknown[], byId: Map<number, RemoteRunJob>): void {
  for (const raw of rawJobs) {
    const job = normalizeJob(raw);
    if (job) byId.set(job.id, job);
  }
}

async function fetchNormalizedJobs(
  client: Pick<GitHubEtagClient, "getJson">,
  owner: string,
  name: string,
  id: string,
): Promise<readonly RemoteRunJob[] | null> {
  const byId = new Map<number, RemoteRunJob>();
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/actions/runs/${encodeURIComponent(id)}/jobs?per_page=100`;
  try {
    for (let page = 1; page <= MAX_JOB_PAGES; page += 1) {
      const resp = await client.getJson<Record<string, unknown>>(`${base}&page=${page}`);
      if (!asObj(resp.data)) return page === 1 ? null : Object.freeze([...byId.values()]);
      const rawJobs = Array.isArray(resp.data.jobs) ? resp.data.jobs : [];
      appendPageJobs(rawJobs, byId);
      if (!resp.hasNextPage || rawJobs.length === 0) break;
    }
    return Object.freeze([...byId.values()]);
  } catch {
    return null;
  }
}

/**
 * Create a bounded, ETag-backed fetcher for GitHub Actions workflow run jobs and steps.
 */
export function createGitHubRunJobsFetcher(
  client: Pick<GitHubEtagClient, "getJson">,
  nowMs: () => number = Date.now,
): FetchRunJobsFn {
  const cache = new Map<string, CacheEntry>();

  return async (repository: string, runId: string): Promise<readonly RemoteRunJob[] | null> => {
    const repo = repository.trim();
    const id = runId.trim();
    if (!REPO_SLUG_RE.test(repo) || !NUMERIC_RUN_ID_RE.test(id)) return null;

    const cacheKey = `${repo}#${id}`;
    const now = nowMs();
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAtMs > now) return cached.jobs;

    const [owner, name] = repo.split("/");
    if (!owner || !name) return null;
    const jobs = await fetchNormalizedJobs(client, owner, name, id);
    if (!jobs) {
      setBoundedCache(cache, cacheKey, { expiresAtMs: now + NEGATIVE_TTL_MS, jobs: null });
      return null;
    }
    const allDone = jobs.length > 0 && jobs.every((j) => j.status === "completed");
    setBoundedCache(cache, cacheKey, {
      expiresAtMs: now + (allDone ? COMPLETED_TTL_MS : ACTIVE_TTL_MS),
      jobs,
    });
    return jobs;
  };
}
