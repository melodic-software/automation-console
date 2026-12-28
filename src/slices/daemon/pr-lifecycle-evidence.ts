import { compactObject } from "../../shared/guards.ts";
import { REVIEW_ROUND_LANES } from "../../shared/kpi-devex-review-rounds.ts";
import {
  GATE_SCOPE,
  type GateEvidence,
  type MainHealthEvidence,
  type RunRef,
} from "../../shared/main-health.ts";
import { normalizeWorkflowStem } from "../../shared/taxonomy-resolver.ts";
import { asObj, readTrimmedStr } from "../../shared/telemetry-usage.ts";
import { type PrLifecycle, projectPrLifecycle } from "../trace/index.ts";
import {
  COMPLETED,
  DEFAULT_BRANCH,
  GATE_EVENT,
  QUEUE_REF_PREFIX,
  toGateEvidence,
} from "./ci-gate.ts";
import { readPrNum } from "./closed-pr-collector.ts";
import { COVERAGE_EVENT, MAIN_CI_EVENT } from "./main-branch-red.ts";
import { indexLifecycleSpans } from "./pr-lifecycle-spans.ts";
import { extractWorkflowStem } from "./telemetry-mappers.ts";
import { parseIsoMs } from "./telemetry-since.ts";

const LIFECYCLE = Symbol("pr-lifecycle");

export function collectPrLifecycles(
  records: readonly (Record<string, unknown> & { readonly [LIFECYCLE]?: PrLifecycle })[],
) {
  const projections = records.flatMap((record) => record[LIFECYCLE] ?? []);
  return Object.freeze(
    projections.sort((a, b) => a.repository.localeCompare(b.repository) || a.pr - b.pr),
  );
}

export interface RepositoryHealthContext {
  readonly tipSha?: string;
  readonly bypassedShas?: ReadonlySet<string>;
  readonly cron?: MainHealthEvidence["cron"];
}

interface Collection {
  readonly repoKey: string;
  readonly defaultBranch: string | undefined;
  readonly primaryWorkflowFile: string;
  readonly observedAt: string;
  readonly context: RepositoryHealthContext | undefined;
  readonly prEvents: readonly Record<string, unknown>[];
  readonly mainEvents: readonly Record<string, unknown>[];
  readonly rawRuns: readonly Record<string, unknown>[];
  readonly artifactRecords: readonly Record<string, unknown>[];
}

interface Stage extends RunRef {
  readonly completedMs: number;
  readonly sha: string | undefined;
  readonly prs: readonly number[];
  readonly parentRun: RunRef | null;
}

function stageEvidence(
  run: Record<string, unknown>,
  spans: ReturnType<typeof indexLifecycleSpans>,
) {
  const id = readPrNum(run.id);
  const attempt = readPrNum(run.run_attempt);
  const completedMs = parseIsoMs(run.updated_at);
  if (!id || !attempt || completedMs === null || run.status !== COMPLETED) return null;
  const ref = { run: id, attempt };
  const { traceId, pr, origin, parentRun } = spans(ref);
  const prs = Array.isArray(run.pull_requests)
    ? run.pull_requests.flatMap((item) => readPrNum(asObj(item)?.number) ?? [])
    : [];
  if (pr && !prs.length) prs.push(pr);
  const sha = run.event === GATE_EVENT.pullRequest ? readTrimmedStr(run.head_sha) : origin;
  return { ...ref, ...(traceId ? { traceId } : {}), completedMs, sha, prs, parentRun };
}

function latestStage(
  stages: readonly Stage[],
  pr: number,
  headSha: string | undefined,
  merged: number,
) {
  return stages.find((stage) => {
    if (stage.completedMs > merged || (stage.sha && headSha && stage.sha !== headSha)) return false;
    if (stage.prs.length) return stage.prs.includes(pr);
    return Boolean(headSha && stage.sha === headSha);
  });
}

function compareStages(a: Stage, b: Stage): number {
  return b.completedMs - a.completedMs || b.run - a.run || b.attempt - a.attempt;
}

function mainGates(
  collection: Collection,
  stem: string,
  spans: ReturnType<typeof indexLifecycleSpans>,
) {
  return collection.mainEvents.flatMap((event) => {
    if (event.kind !== MAIN_CI_EVENT || event.workflow !== stem) return [];
    const gate = toGateEvidence({
      id: event.runId,
      attempt: event.runAttempt,
      event: event.event,
      sha: event.headSha,
      conclusion: event.conclusion,
      completedAt: event.recordedAt,
    });
    return gate ? [{ ...gate, ...compactObject({ traceId: spans(gate).traceId }) }] : [];
  });
}

function collectStages(collection: Collection, branch: string) {
  const stem = normalizeWorkflowStem(collection.primaryWorkflowFile);
  const spans = indexLifecycleSpans(collection.artifactRecords);
  const checks: Stage[] = [];
  const reviews: Stage[] = [];
  const gates: GateEvidence[] = mainGates(collection, stem, spans);
  const queuePrefix = `${QUEUE_REF_PREFIX}${branch}/`;
  for (const run of collection.rawRuns) {
    const workflow = extractWorkflowStem(run);
    const stage = stageEvidence(run, spans);
    if (!stage) continue;
    if (REVIEW_ROUND_LANES.has(workflow)) reviews.push(stage);
    if (workflow !== stem) continue;
    if (run.event === GATE_EVENT.pullRequest) checks.push(stage);
    if (run.event !== GATE_EVENT.queue || !readTrimmedStr(run.head_branch)?.startsWith(queuePrefix))
      continue;
    const gate = toGateEvidence({
      id: run.id,
      attempt: run.run_attempt,
      event: run.event,
      sha: run.head_sha,
      conclusion: run.conclusion,
      completedAt: run.updated_at,
    });
    if (gate)
      gates.push({
        ...gate,
        ...compactObject({ traceId: stage.traceId, cacheRestoreOutcome: spans(stage).cache }),
      });
  }
  return {
    checks: checks.sort(compareStages),
    reviews: reviews.sort(compareStages),
    gatesBySha: Map.groupBy(gates, (gate) => gate.sha),
  };
}

export function enrichPrLifecycles(collection: Collection): readonly Record<string, unknown>[] {
  const { context, repoKey, prEvents, observedAt } = collection;
  const branch = collection.defaultBranch?.trim() || DEFAULT_BRANCH;
  const isLanding = (event: Record<string, unknown>) =>
    event.kind === "pr-merge" && event.repository === repoKey && event.baseBranch === branch;
  if (!prEvents.some(isLanding)) return prEvents;
  const stages = collectStages(collection, branch);
  const incompleteMainCoverage = collection.mainEvents.some(
    (event) =>
      event.kind === COVERAGE_EVENT &&
      event.repository === repoKey &&
      event.branch === branch &&
      typeof event.complete === "boolean" &&
      !event.complete,
  );
  return prEvents.map((event) => {
    if (!isLanding(event)) return event;
    const pr = readPrNum(event.prNumber);
    const merged = parseIsoMs(event.mergedAt);
    if (!pr || merged === null || merged > Date.parse(observedAt)) return event;
    const landedSha = readTrimmedStr(event.mergeCommitSha) ?? null;
    const headSha = readTrimmedStr(event.headSha);
    const checks = latestStage(stages.checks, pr, headSha, merged);
    const review = latestStage(stages.reviews, pr, headSha, merged);
    const lifecycle = projectPrLifecycle({
      asOf: observedAt,
      repository: repoKey,
      pr,
      landedSha,
      gates:
        stages.gatesBySha
          .get(landedSha ?? "")
          ?.filter((gate) =>
            gate.scope === GATE_SCOPE.queue
              ? Date.parse(gate.completedAt) <= merged
              : Date.parse(gate.completedAt) >= merged,
          ) ?? [],
      ...compactObject({
        checks,
        review,
        tipSha: context?.tipSha,
        cron: context?.cron,
        bypassed: landedSha ? context?.bypassedShas?.has(landedSha) : undefined,
        incompleteMainCoverage: incompleteMainCoverage || undefined,
      }),
    });
    return Object.freeze({ ...event, [LIFECYCLE]: lifecycle });
  });
}
