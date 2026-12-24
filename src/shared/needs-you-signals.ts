import type { HandoffCheckpoint, WorkStatus } from "./dossier-lifecycle.ts";

/** Live label attached to a pull request or issue, including optional repository description. */
export interface ItemLabel {
  readonly name: string;
  readonly description?: string;
}

/** Result of dynamically classifying whether a label denotes a human-in-the-loop gate. */
export interface HumanGateClassification {
  readonly isHumanGate: boolean;
  readonly matchedTokens: readonly string[];
  readonly matchedIn: "none" | "name" | "description" | "both";
}

/** Live signal projection for an open issue carrying Work status, labels, or handoff metadata. */
export interface WorkStatusIssueSignal {
  readonly number: number;
  readonly title: string;
  readonly labels: readonly ItemLabel[];
  readonly humanGateLabels: readonly string[];
  readonly workStatus: WorkStatus | null;
  readonly authorTrusted?: boolean;
  readonly rawWorkStatus?: string;
  readonly dossierBranch?: string;
  readonly handoffCheckpoint?: HandoffCheckpoint;
  readonly linkedPrNumber?: number;
  readonly url?: string;
  readonly updatedAt?: string;
}

/** Live label and direct review-request signals projected for an open pull request. */
export interface PrSignalMetadata {
  readonly number: number;
  readonly labels: readonly ItemLabel[];
  readonly humanGateLabels: readonly string[];
  readonly reviewRequestedLogins: readonly string[];
  readonly reviewRequestedTeams: readonly string[];
  readonly hasDirectReviewRequest: boolean;
}

/** Summary of actionable items requiring human attention within a repository snapshot. */
export interface NeedsYouProjection {
  readonly humanGatePrNumbers: readonly number[];
  readonly directReviewRequestedPrNumbers: readonly number[];
  readonly humanGateIssueNumbers: readonly number[];
  readonly checkpointedIssueNumbers: readonly number[];
  readonly totalNeedsYouCount: number;
}

/** Generic semantic tokens indicating a label gates on human intervention or approval. */
export const DEFAULT_HUMAN_GATE_TOKENS: readonly string[] = Object.freeze([
  "needs-human",
  "needs-you",
  "human-in-the-loop",
  "human-review",
  "human-approval",
  "owner-gate",
  "owner-approval",
  "requires-approval",
  "awaiting-approval",
  "awaiting-human",
  "awaiting-decision",
  "needs-decision",
  "needs-input",
  "manual-intervention",
  "manual-action",
  "do-not-merge",
  "needs-session",
  "session-owned",
  "wayfind",
  "break-glass",
  "area: security",
  "handoff",
  "escalat",
  "blocked-on-owner",
  "hil",
]);

const PREFIX_STEM_TOKENS: ReadonlySet<string> = new Set(["escalat", "wayfind"]);

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function buildTokenBoundaryRegex(rawToken: string): RegExp | null {
  const cleaned = rawToken.trim().toLowerCase();
  if (!cleaned) return null;
  const isStem = PREFIX_STEM_TOKENS.has(cleaned);
  const pattern = cleaned
    .split(/[\s_-]+/u)
    .filter((part) => part.length > 0)
    .map((part) => escapeRegexLiteral(part).replaceAll(":", ":\\s*"))
    .join("[\\s_-]+");
  if (!pattern) return null;
  const suffix = isStem ? "" : "(?![a-z0-9])";
  return new RegExp(`(?<![a-z0-9])${pattern}${suffix}`, "iu");
}

const DEFAULT_TOKEN_MATCHERS: readonly (readonly [string, RegExp])[] = Object.freeze(
  DEFAULT_HUMAN_GATE_TOKENS.flatMap((token) => {
    const regex = buildTokenBoundaryRegex(token);
    return regex ? [Object.freeze([token, regex] as const)] : [];
  }),
);

function buildMatchers(extraTokens: readonly string[]): readonly (readonly [string, RegExp])[] {
  if (extraTokens.length === 0) return DEFAULT_TOKEN_MATCHERS;
  const extras = extraTokens.flatMap((token) => {
    const regex = buildTokenBoundaryRegex(token);
    return regex ? [Object.freeze([token, regex] as const)] : [];
  });
  return [...DEFAULT_TOKEN_MATCHERS, ...extras];
}

function collectMatchedTokens(
  text: string,
  matchers: readonly (readonly [string, RegExp])[],
): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const matched: string[] = [];
  for (const [token, regex] of matchers) {
    if (regex.test(trimmed)) matched.push(token);
  }
  return matched;
}

/** Classify dynamically whether a label indicates a human gate via name and description tokens. */
export function classifyHumanGateLabel(
  label: ItemLabel,
  extraTokens: readonly string[] = [],
): HumanGateClassification {
  const matchers = buildMatchers(extraTokens);
  const nameHits = collectMatchedTokens(label.name, matchers);
  const descHits = label.description ? collectMatchedTokens(label.description, matchers) : [];
  const uniqueHits = [...new Set([...nameHits, ...descHits])];
  const matchedIn: HumanGateClassification["matchedIn"] =
    nameHits.length > 0 && descHits.length > 0
      ? "both"
      : nameHits.length > 0
        ? "name"
        : descHits.length > 0
          ? "description"
          : "none";

  return Object.freeze({
    isHumanGate: uniqueHits.length > 0,
    matchedTokens: Object.freeze(uniqueHits),
    matchedIn,
  });
}

/** Return the list of label names classified as human-gate signals. */
export function extractHumanGateLabels(
  labels: readonly ItemLabel[],
  extraTokens: readonly string[] = [],
): readonly string[] {
  const out: string[] = [];
  for (const label of labels) {
    if (classifyHumanGateLabel(label, extraTokens).isHumanGate) {
      out.push(label.name);
    }
  }
  return Object.freeze(out);
}

/** Project a consolidated Needs You summary from repository PR and issue signals. */
export function projectNeedsYouSignals(input: {
  readonly prSignals?: readonly PrSignalMetadata[];
  readonly workStatusIssues?: readonly WorkStatusIssueSignal[];
}): NeedsYouProjection {
  const prSignals = input.prSignals ?? [];
  const workStatusIssues = input.workStatusIssues ?? [];

  const humanGatePrNumbers = prSignals
    .filter((pr) => pr.humanGateLabels.length > 0)
    .map((pr) => pr.number);
  const directReviewRequestedPrNumbers = prSignals
    .filter((pr) => pr.hasDirectReviewRequest)
    .map((pr) => pr.number);
  const humanGateIssueNumbers = workStatusIssues
    .filter((issue) => issue.workStatus === "needs-human" || issue.humanGateLabels.length > 0)
    .map((issue) => issue.number);
  const checkpointedIssueNumbers = workStatusIssues
    .filter((issue) => issue.handoffCheckpoint !== undefined)
    .map((issue) => issue.number);

  const uniquePrs = new Set([...humanGatePrNumbers, ...directReviewRequestedPrNumbers]);
  const uniqueIssues = new Set([...humanGateIssueNumbers, ...checkpointedIssueNumbers]);

  return Object.freeze({
    humanGatePrNumbers: Object.freeze(humanGatePrNumbers),
    directReviewRequestedPrNumbers: Object.freeze(directReviewRequestedPrNumbers),
    humanGateIssueNumbers: Object.freeze(humanGateIssueNumbers),
    checkpointedIssueNumbers: Object.freeze(checkpointedIssueNumbers),
    totalNeedsYouCount: uniquePrs.size + uniqueIssues.size,
  });
}
