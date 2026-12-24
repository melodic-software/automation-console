import { trimTrailingSlashes } from "../../shared/guards.ts";
import type { PrSignalMetadata, WorkStatusIssueSignal } from "../../shared/needs-you-signals.ts";
import type { PrTimestampInput, RepoFleetStatus } from "../../shared/types.ts";
import { stripGraphqlNodeIds } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { attributedRepository, inScope, shortName } from "./evidence.ts";
import { buildSignalCoverage, type SignalCoverageEntry } from "./needs-you-coverage.ts";
import type { Query } from "./query.ts";
import { sanitizeExternalHref } from "./section-renderers.ts";

type NeedsYouCategory = "decision" | "review-response" | "ready-approval" | "drafts";
type Verdict = RepoFleetStatus["verdicts"][number];

/** Projected item waiting on operator review, decision, or approval. */
export interface NeedsYouItem {
  readonly id: string;
  readonly entityKind: "pr" | "issue";
  readonly repository: string;
  readonly shortRepo: string;
  readonly number: number;
  readonly title: string;
  readonly category: NeedsYouCategory;
  readonly priorityRank: number;
  readonly signalLabel: string;
  readonly signalTone: "ok" | "warn" | "danger" | "info" | "neutral";
  readonly reason: string;
  readonly reasons: readonly string[];
  readonly labels: readonly string[];
  readonly humanGateLabels: readonly string[];
  readonly reviewRequestedBy: readonly string[];
  readonly isDraft: boolean;
  readonly updatedAt: string;
  readonly url: string | null;
  readonly headSha?: string | undefined;
  readonly pendingChecks: readonly string[];
  readonly dossierBranch?: string | undefined;
  readonly checkpointSummary?: string | undefined;
  readonly runId?: string | undefined;
}

/** Full projection backing the Needs You view and Signal coverage popover. */
export interface NeedsYouProjectionView {
  readonly actionable: readonly NeedsYouItem[];
  readonly drafts: readonly NeedsYouItem[];
  readonly excludedDraftCount: number;
  readonly counts: Readonly<Record<"actionable" | NeedsYouCategory, number>>;
  readonly activeSignals: readonly SignalCoverageEntry[];
  readonly discoveredGateLabels: readonly string[];
  readonly uncollectedSignals: readonly SignalCoverageEntry[];
  readonly repoCount: number;
}

interface ClassifiedSignal {
  readonly category: NeedsYouCategory;
  readonly priorityRank: number;
  readonly label: string;
  readonly tone: NeedsYouItem["signalTone"];
  readonly reason: string;
}

function buildGithubUrl(
  repo: string,
  kind: "pull" | "issues",
  number: number,
  webBaseUrl?: string,
): string | null {
  if (!/^[^/\s]+\/[^/\s]+$/u.test(repo)) return null;
  const base = trimTrailingSlashes(webBaseUrl?.trim() || "https://github.com");
  return sanitizeExternalHref(`${base}/${repo}/${kind}/${number}`);
}

function isDraftVerdict(v: Verdict): boolean {
  if (v.status !== "BLOCKED") return false;
  return v.tier.toLowerCase().includes("draft") || v.reasons.some((r) => /\bdraft\b/iu.test(r));
}

/** Snapshots without draft metadata fall back to the verdict text. */
function isDraftPr(v: Verdict, draftNumbers: ReadonlySet<number> | undefined): boolean {
  return draftNumbers?.has(v.number) ?? isDraftVerdict(v);
}

function classifyGateOrDraft(
  v: Verdict,
  sig: PrSignalMetadata | undefined,
  draft: boolean,
): ClassifiedSignal | null {
  const gateLabels = sig?.humanGateLabels ?? [];
  if (gateLabels.length > 0) {
    return {
      category: "decision",
      priorityRank: 0,
      label: "Human gate",
      tone: "warn",
      reason: `Label: ${gateLabels.join(", ")}`,
    };
  }
  if (draft) {
    return {
      category: "drafts",
      priorityRank: 4,
      label: "Draft",
      tone: "neutral",
      reason: "Work in progress",
    };
  }
  if (v.status === "WAITING" && v.ownerGatePending) {
    return {
      category: "decision",
      priorityRank: 0,
      label: "Owner approval",
      tone: "warn",
      reason: "Owner approval required before merge",
    };
  }
  return null;
}

function classifyPrSignal(
  v: Verdict,
  sig: PrSignalMetadata | undefined,
  draft: boolean,
): ClassifiedSignal | null {
  const primary = classifyGateOrDraft(v, sig, draft);
  if (primary) return primary;
  if (v.status === "BLOCKED" && v.tier === "merge-gate") {
    return {
      category: "decision",
      priorityRank: 1,
      label: "Merge gate",
      tone: "warn",
      reason: stripGraphqlNodeIds(v.reasons[0] ?? "Merge gate policy requires decision"),
    };
  }
  if (sig?.hasDirectReviewRequest) {
    const reviewers = [...sig.reviewRequestedLogins, ...sig.reviewRequestedTeams].slice(0, 3);
    return {
      category: "review-response",
      priorityRank: 1,
      label: "Review requested",
      tone: "info",
      reason: reviewers.length > 0 ? `Requested: ${reviewers.join(", ")}` : "Direct review request",
    };
  }
  if (v.status === "BLOCKED" && v.tier === "threads") {
    return {
      category: "review-response",
      priorityRank: 2,
      label: "Review thread",
      tone: "warn",
      reason: stripGraphqlNodeIds(v.reasons[0] ?? "Unresolved review comments"),
    };
  }
  if (v.status === "READY") {
    return {
      category: "ready-approval",
      priorityRank: 3,
      label: "Ready to merge",
      tone: "ok",
      reason: "All required checks passing",
    };
  }
  return null;
}

function indexPrRunIds(vm: Model): ReadonlyMap<string, string> {
  const index = new Map<string, string>();
  for (const trace of vm.snapshot.traces.traces) {
    for (const span of trace.spans) {
      if (!span.runId || !span.entityId) continue;
      const repo = attributedRepository(vm, trace, span);
      if (!repo) continue;
      const key = `${repo}#${span.entityId}`;
      if (!index.has(key)) index.set(key, span.runId);
    }
  }
  return index;
}

function resolvePrTitle(num: number, ts: PrTimestampInput | undefined): string {
  const raw = ts?.title?.trim();
  if (!raw) return `Pull request #${num}`;
  return raw.replace(new RegExp(`^(?:PR\\s*)?#${num}\\b[:\\s-]*`, "iu"), "").trim() || raw;
}

interface PrBuildContext {
  readonly repo: RepoFleetStatus;
  readonly shortRepo: string;
  readonly webBase: string | undefined;
  readonly tsByNum: ReadonlyMap<number, PrTimestampInput>;
  readonly sigByNum: ReadonlyMap<number, PrSignalMetadata>;
  readonly runIds: ReadonlyMap<string, string>;
  readonly draftNumbers: ReadonlySet<number> | undefined;
}

function buildOnePrItem(v: Verdict, ctx: PrBuildContext): NeedsYouItem | null {
  if (!v || !Number.isInteger(v.number)) return null;
  const sig = ctx.sigByNum.get(v.number);
  const draft = isDraftPr(v, ctx.draftNumbers);
  const classified = classifyPrSignal(v, sig, draft);
  if (!classified) return null;
  const ts = ctx.tsByNum.get(v.number);
  const id = `${ctx.repo.repository}#${v.number}`;
  const rawReasons = v.status === "BLOCKED" ? v.reasons : [];
  const reasons = rawReasons.map(stripGraphqlNodeIds).filter(Boolean);
  return {
    id,
    entityKind: "pr",
    repository: ctx.repo.repository,
    shortRepo: ctx.shortRepo,
    number: v.number,
    title: resolvePrTitle(v.number, ts),
    category: classified.category,
    priorityRank: classified.priorityRank,
    signalLabel: classified.label,
    signalTone: classified.tone,
    reason: classified.reason,
    reasons: reasons.length > 0 ? reasons : [classified.reason],
    labels: (sig?.labels ?? []).map((l) => l.name),
    humanGateLabels: sig?.humanGateLabels ?? [],
    reviewRequestedBy: [
      ...(sig?.reviewRequestedLogins ?? []),
      ...(sig?.reviewRequestedTeams ?? []),
    ],
    isDraft: draft && classified.category === "drafts",
    updatedAt: ts?.updatedAt ?? ts?.createdAt ?? ctx.repo.observedAt,
    url:
      (ts?.url ? sanitizeExternalHref(ts.url) : null) ??
      buildGithubUrl(ctx.repo.repository, "pull", v.number, ctx.webBase),
    headSha: v.headSha,
    pendingChecks: v.status === "WAITING" ? (v.pendingChecks ?? []) : [],
    runId: ctx.runIds.get(id),
  };
}

function buildPrNeedsYouItems(
  vm: Model,
  repo: RepoFleetStatus,
  runIds: ReadonlyMap<string, string>,
): NeedsYouItem[] {
  const ctx: PrBuildContext = {
    repo,
    shortRepo: shortName(vm, repo.repository),
    webBase: vm.snapshot.collector?.webBaseUrl,
    tsByNum: new Map((repo.prTimestamps ?? []).map((t) => [t.number, t])),
    sigByNum: new Map((repo.prSignals ?? []).map((s) => [s.number, s])),
    runIds,
    draftNumbers: repo.draftPrNumbers && new Set(repo.draftPrNumbers),
  };
  return repo.verdicts.flatMap((v) => {
    const item = buildOnePrItem(v, ctx);
    return item ? [item] : [];
  });
}

function classifyIssueSignal(
  issue: WorkStatusIssueSignal,
): Omit<ClassifiedSignal, "category"> | null {
  if (issue.handoffCheckpoint) {
    const cp = issue.handoffCheckpoint;
    return {
      label: "Checkpoint",
      tone: "warn",
      reason: cp.requestedAction || cp.reason || `Waiting at ${cp.kind}`,
      priorityRank: 0,
    };
  }
  if (issue.workStatus === "needs-human" || issue.humanGateLabels.length > 0) {
    const labelList = issue.humanGateLabels.join(", ");
    return {
      label: "Human gate",
      tone: "warn",
      reason: labelList ? `Issue label: ${labelList}` : "Work status: needs-human",
      priorityRank: 0,
    };
  }
  if (issue.workStatus === "triaging" || issue.rawWorkStatus?.toLowerCase() === "needs-triage") {
    return {
      label: "Needs triage",
      tone: "info",
      reason: `Work status: ${issue.rawWorkStatus ?? "triaging"}`,
      priorityRank: 2,
    };
  }
  return null;
}

function buildIssueNeedsYouItems(vm: Model, repo: RepoFleetStatus): NeedsYouItem[] {
  const shortRepo = shortName(vm, repo.repository);
  const webBase = vm.snapshot.collector?.webBaseUrl;
  return (repo.workStatusIssues ?? []).flatMap((issue) => {
    const classified = classifyIssueSignal(issue);
    if (!classified) return [];
    const cp = issue.handoffCheckpoint;
    const cpSummary = cp
      ? [cp.kind, cp.phase, cp.requestedAction || cp.reason].filter(Boolean).join(" · ")
      : undefined;
    return [
      {
        id: `${repo.repository}#issue-${issue.number}`,
        entityKind: "issue" as const,
        repository: repo.repository,
        shortRepo,
        number: issue.number,
        title: issue.title,
        category: "decision" as const,
        priorityRank: classified.priorityRank,
        signalLabel: classified.label,
        signalTone: classified.tone,
        reason: classified.reason,
        reasons: [classified.reason],
        labels: issue.labels.map((l) => l.name),
        humanGateLabels: issue.humanGateLabels,
        reviewRequestedBy: [],
        isDraft: false,
        updatedAt: issue.updatedAt ?? repo.observedAt,
        url:
          (issue.url ? sanitizeExternalHref(issue.url) : null) ??
          buildGithubUrl(repo.repository, "issues", issue.number, webBase),
        pendingChecks: [],
        dossierBranch: issue.dossierBranch,
        checkpointSummary: cpSummary,
      },
    ];
  });
}

/** Build the complete Needs You projection for the current scope. */
export function buildNeedsYouProjection(vm: Model, q: Pick<Query, "repo">): NeedsYouProjectionView {
  const scopedRepos = vm.snapshot.status.repositories.filter((r) => inScope(q, r.repository));
  const runIds = indexPrRunIds(vm);
  const allItems = scopedRepos.flatMap((repo) => [
    ...buildPrNeedsYouItems(vm, repo, runIds),
    ...buildIssueNeedsYouItems(vm, repo),
  ]);
  const actionable = allItems.filter((item) => !item.isDraft);
  const drafts = allItems.filter((item) => item.isDraft);
  const openPrs = scopedRepos.reduce((n, r) => n + r.prCount, 0);
  const activeWip = scopedRepos.reduce((n, r) => n + r.activeWipSlots, 0);
  const excludedDraftCount = Math.max(drafts.length, Math.max(0, openPrs - activeWip));
  const coverage = buildSignalCoverage(scopedRepos, actionable);
  return {
    actionable,
    drafts,
    excludedDraftCount,
    counts: {
      actionable: actionable.length,
      decision: actionable.filter((i) => i.category === "decision").length,
      "review-response": actionable.filter((i) => i.category === "review-response").length,
      "ready-approval": actionable.filter((i) => i.category === "ready-approval").length,
      drafts: drafts.length,
    },
    activeSignals: coverage.activeSignals,
    discoveredGateLabels: coverage.discoveredGateLabels,
    uncollectedSignals: coverage.uncollectedSignals,
    repoCount: scopedRepos.length,
  };
}

/** Count actionable Needs You items (excluding Draft PRs) for the Left-Rail badge. */
export function countNeedsYouActionable(vm: Model, repoFilter = ""): number {
  return buildNeedsYouProjection(vm, { repo: repoFilter }).counts.actionable;
}
