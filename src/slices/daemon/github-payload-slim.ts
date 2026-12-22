/**
 * Pure field projectors that strip bulky unused GitHub REST JSON fields before
 * storing conditional-ETag payloads in memory (reducing retained heap by >90%).
 */

import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import { ALLOWED_DEMOTION_SIGNALS } from "../../shared/thresholds.ts";
import type { UnattendedMergeDemotion } from "../../shared/types.ts";

const DEMOTION_MARKER_RE =
  /^<!--\s*(?:babysit-merge-demotion|post-merge-failure)\s+sha=([0-9a-f]{40})\s+signal=([a-z-]+)\s*-->/iu;

export interface TrustedDemotionActors {
  readonly bots: ReadonlySet<string>;
  readonly humans: ReadonlySet<string>;
}

function isTrustedDemotionAuthor(
  rawAuthor: unknown,
  trustedActors?: TrustedDemotionActors,
): boolean {
  const authorObj = asObj(rawAuthor);
  const login = typeof authorObj?.login === "string" ? authorObj.login.trim().toLowerCase() : "";
  const typename = typeof authorObj?.__typename === "string" ? authorObj.__typename.trim() : "";
  if (!login || !typename) return false;
  const bots = trustedActors?.bots ?? DEFAULT_ORG_REGISTRY.trustedBotLogins;
  const humans = trustedActors?.humans ?? DEFAULT_ORG_REGISTRY.trustedHumanLogins;
  if (typename === "Bot") {
    return (
      login === "github-actions" ||
      login === "github-actions[bot]" ||
      bots.has(login) ||
      bots.has(`${login}[bot]`)
    );
  }
  if (typename === "User") {
    return humans.has(login);
  }
  return false;
}

function readOptionalHttpUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return /^https?:\/\//iu.test(trimmed) ? trimmed : undefined;
}

function readOptionalTrimmed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

export function extractUnattendedMergeDemotion(
  node: {
    readonly number?: unknown;
    readonly title?: unknown;
    readonly url?: unknown;
    readonly createdAt?: unknown;
    readonly body?: unknown;
    readonly author?: unknown;
  } | null,
  trustedActors?: TrustedDemotionActors,
): UnattendedMergeDemotion | null {
  if (!node || typeof node !== "object" || typeof node.number !== "number") return null;
  if (!isTrustedDemotionAuthor(node.author, trustedActors)) return null;
  const body = typeof node.body === "string" ? node.body : "";
  const firstLine = body.trimStart().split(/\r?\n/u, 1)[0]?.trim() ?? "";
  const match = DEMOTION_MARKER_RE.exec(firstLine);
  const signal = match?.[2]?.toLowerCase() ?? "";
  if (!match?.[1] || !ALLOWED_DEMOTION_SIGNALS.has(signal)) return null;
  const title = readOptionalTrimmed(node.title) ?? `Demotion record #${node.number}`;
  const url = readOptionalHttpUrl(node.url);
  const createdAt = readOptionalTrimmed(node.createdAt);
  return Object.freeze({
    number: node.number,
    signal,
    sha: match[1].slice(0, 12).toLowerCase(),
    title,
    ...(url ? { url } : {}),
    ...(createdAt ? { createdAt } : {}),
  });
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function slimOrgRepos(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  const out: Record<string, unknown>[] = [];
  for (const item of raw) {
    const rec = asObj(item);
    if (!rec) continue;
    const owner = asObj(rec.owner);
    out.push({
      name: rec.name,
      owner: owner
        ? {
            login: owner.login,
            ...(typeof owner.type === "string" ? { type: owner.type } : {}),
          }
        : null,
      private: rec.private,
      visibility: rec.visibility,
      archived: rec.archived,
      disabled: rec.disabled,
      default_branch: rec.default_branch,
    });
  }
  return out;
}

export function slimRepoContents(raw: unknown): Record<string, unknown> {
  const rec = asObj(raw);
  if (!rec) return {};
  return {
    content: rec.content,
    encoding: rec.encoding,
  };
}

export function slimOpenPulls(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) throw new Error("Open PR list unavailable");
  const out: Record<string, unknown>[] = [];
  for (const item of raw) {
    const pr = asObj(item);
    if (!pr) continue;
    const head = asObj(pr.head);
    const base = asObj(pr.base);
    out.push({
      number: pr.number,
      title: pr.title,
      html_url: pr.html_url,
      draft: pr.draft,
      mergeable: pr.mergeable,
      mergeable_state: pr.mergeable_state,
      created_at: pr.created_at,
      updated_at: pr.updated_at,
      head: head ? { sha: head.sha, ref: head.ref } : undefined,
      base: base ? { ref: base.ref } : undefined,
    });
  }
  return out;
}

export function slimPullDetail(raw: unknown): Record<string, unknown> {
  const pr = asObj(raw);
  if (!pr) return {};
  return {
    mergeable: pr.mergeable,
    mergeable_state: pr.mergeable_state,
    requested_reviewers: Array.isArray(pr.requested_reviewers)
      ? pr.requested_reviewers.map(() => null)
      : [],
    requested_teams: Array.isArray(pr.requested_teams) ? pr.requested_teams.map(() => null) : [],
  };
}

export function slimPullReviews(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  const out: Record<string, unknown>[] = [];
  for (const item of raw) {
    const rev = asObj(item);
    if (!rev) continue;
    const user = asObj(rev.user);
    out.push({
      user: user ? { login: user.login } : null,
      state: rev.state,
    });
  }
  return out;
}

export function slimCheckRunsResponse(raw: unknown): {
  total_count?: number;
  check_runs?: Record<string, unknown>[];
} {
  const rec = asObj(raw);
  if (!rec || !Array.isArray(rec.check_runs)) return {};
  const check_runs: Record<string, unknown>[] = [];
  for (const entry of rec.check_runs) {
    const run = asObj(entry);
    if (!run) continue;
    const app = asObj(run.app);
    check_runs.push({
      id: run.id,
      name: run.name,
      status: run.status,
      conclusion: run.conclusion,
      started_at: run.started_at,
      completed_at: run.completed_at,
      ...(app ? { app: { id: app.id, slug: app.slug } } : {}),
    });
  }
  return {
    check_runs,
    ...(typeof rec.total_count === "number" ? { total_count: rec.total_count } : {}),
  };
}

function slimPullLabels(raw: unknown): unknown[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    if (typeof entry === "string") return entry;
    const labelRec = asObj(entry);
    return labelRec ? { name: labelRec.name } : null;
  });
}

function slimSingleClosedPull(pr: Record<string, unknown>): Record<string, unknown> {
  const head = asObj(pr.head);
  const base = asObj(pr.base);
  const user = asObj(pr.user);
  return {
    number: pr.number,
    title: pr.title,
    created_at: pr.created_at,
    updated_at: pr.updated_at,
    merged_at: pr.merged_at,
    ...(typeof pr.merge_commit_sha === "string" ? { merge_commit_sha: pr.merge_commit_sha } : {}),
    ...(typeof pr.approved_at === "string" ? { approved_at: pr.approved_at } : {}),
    ...(typeof pr.first_green_review_at === "string"
      ? { first_green_review_at: pr.first_green_review_at }
      : {}),
    ...(typeof pr.released_at === "string" ? { released_at: pr.released_at } : {}),
    ...(typeof pr.review_rounds === "number" ? { review_rounds: pr.review_rounds } : {}),
    manual_intervention: pr.manual_intervention,
    head: head ? { ref: head.ref } : undefined,
    base: base ? { ref: base.ref } : undefined,
    user: user ? { type: user.type, login: user.login } : undefined,
    labels: slimPullLabels(pr.labels),
  };
}

export function slimClosedPulls(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  const out: Record<string, unknown>[] = [];
  for (const item of raw) {
    const pr = asObj(item);
    if (pr) out.push(slimSingleClosedPull(pr));
  }
  return out;
}

export function slimWorkflowRunsResponse(raw: unknown): {
  workflow_runs?: Record<string, unknown>[];
} {
  const rec = asObj(raw);
  if (!rec || !Array.isArray(rec.workflow_runs)) return { workflow_runs: [] };
  const workflow_runs: Record<string, unknown>[] = [];
  for (const entry of rec.workflow_runs) {
    const run = asObj(entry);
    if (!run) continue;
    const prs = Array.isArray(run.pull_requests)
      ? run.pull_requests.map((p) => {
          const prObj = asObj(p);
          return prObj ? { number: prObj.number } : null;
        })
      : undefined;
    workflow_runs.push({
      id: run.id,
      name: run.name,
      path: run.path,
      status: run.status,
      conclusion: run.conclusion,
      event: run.event,
      head_branch: run.head_branch,
      head_sha: run.head_sha,
      display_title: run.display_title,
      html_url: run.html_url,
      run_attempt: run.run_attempt,
      created_at: run.created_at,
      run_started_at: run.run_started_at,
      updated_at: run.updated_at,
      ...(prs ? { pull_requests: prs } : {}),
    });
  }
  return { workflow_runs };
}

export function slimArtifactsResponse(raw: unknown): {
  total_count?: number;
  artifacts?: Record<string, unknown>[];
} {
  const rec = asObj(raw);
  if (!rec) return { artifacts: [] };
  const artifacts: Record<string, unknown>[] = [];
  if (Array.isArray(rec.artifacts)) {
    for (const entry of rec.artifacts) {
      const art = asObj(entry);
      if (!art) continue;
      const wfRun = asObj(art.workflow_run);
      artifacts.push({
        id: art.id,
        name: art.name,
        expired: art.expired,
        created_at: art.created_at,
        updated_at: art.updated_at,
        ...(wfRun
          ? {
              workflow_run: {
                id: wfRun.id,
                ...(typeof wfRun.run_attempt === "number"
                  ? { run_attempt: wfRun.run_attempt }
                  : {}),
              },
            }
          : {}),
      });
    }
  }
  return {
    ...(typeof rec.total_count === "number" ? { total_count: rec.total_count } : {}),
    artifacts,
  };
}

export function slimCommitStatusResponse(raw: unknown): {
  state?: string;
  statuses?: Record<string, unknown>[];
} {
  const rec = asObj(raw);
  if (!rec) return {};
  const statuses: Record<string, unknown>[] = [];
  if (Array.isArray(rec.statuses)) {
    for (const entry of rec.statuses) {
      const st = asObj(entry);
      if (!st) continue;
      statuses.push({
        context: st.context,
        state: st.state,
        ...(typeof st.target_url === "string" ? { target_url: st.target_url } : {}),
      });
    }
  }
  return {
    ...(typeof rec.state === "string" ? { state: rec.state } : {}),
    ...(Array.isArray(rec.statuses) ? { statuses } : {}),
  };
}
