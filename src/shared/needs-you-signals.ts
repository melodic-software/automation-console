import { escapeRegexLiteral } from "./guards.ts";
import type { HandoffCheckpoint } from "./work-lifecycle.ts";

export interface ItemLabel {
  readonly name: string;
  readonly description?: string;
}

export interface HumanGateClassification {
  readonly isHumanGate: boolean;
  readonly matchedTokens: readonly string[];
  readonly matchedIn: "none" | "name" | "description" | "both";
}

export interface WorkStatusIssueSignal {
  readonly number: number;
  readonly title: string;
  readonly labels: readonly ItemLabel[];
  readonly humanGateLabels: readonly string[];
  readonly trustedAssignees: readonly string[];
  readonly authorTrusted?: boolean;
  readonly handoffCheckpoint?: HandoffCheckpoint;
  readonly linkedPrNumber?: number;
  readonly url?: string;
  readonly updatedAt?: string;
}

export interface PrSignalMetadata {
  readonly number: number;
  readonly labels: readonly ItemLabel[];
  readonly humanGateLabels: readonly string[];
  readonly reviewRequestedLogins: readonly string[];
  readonly reviewRequestedTeams: readonly string[];
  readonly hasDirectReviewRequest: boolean;
}

export interface NeedsYouProjection {
  readonly humanGatePrNumbers: readonly number[];
  readonly directReviewRequestedPrNumbers: readonly number[];
  readonly humanGateIssueNumbers: readonly number[];
  readonly checkpointedIssueNumbers: readonly number[];
  readonly assignedIssueNumbers: readonly number[];
  readonly totalNeedsYouCount: number;
}

export const HOLD_LABEL = "needs-human";

export const IMPLEMENT_LABEL = "run:implement";

export const DEFAULT_HUMAN_GATE_TOKENS: readonly string[] = Object.freeze([
  HOLD_LABEL,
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

type TokenMatcher = readonly [string, RegExp];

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

function compileMatchers(tokens: readonly string[]): readonly TokenMatcher[] {
  return tokens.flatMap((token) => {
    const regex = buildTokenBoundaryRegex(token);
    return regex ? [Object.freeze([token, regex] as const)] : [];
  });
}

const DEFAULT_TOKEN_MATCHERS = Object.freeze(compileMatchers(DEFAULT_HUMAN_GATE_TOKENS));

function buildMatchers(extraTokens: readonly string[]): readonly TokenMatcher[] {
  if (extraTokens.length === 0) return DEFAULT_TOKEN_MATCHERS;
  return [...DEFAULT_TOKEN_MATCHERS, ...compileMatchers(extraTokens)];
}

function collectMatchedTokens(text: string, matchers: readonly TokenMatcher[]): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const matched: string[] = [];
  for (const [token, regex] of matchers) {
    if (regex.test(trimmed)) matched.push(token);
  }
  return matched;
}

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
    .filter((issue) => issue.humanGateLabels.length > 0)
    .map((issue) => issue.number);
  const checkpointedIssueNumbers = workStatusIssues
    .filter((issue) => issue.handoffCheckpoint !== undefined)
    .map((issue) => issue.number);
  const assignedIssueNumbers = workStatusIssues
    .filter((issue) => issue.trustedAssignees.length > 0)
    .map((issue) => issue.number);

  const uniquePrs = new Set([...humanGatePrNumbers, ...directReviewRequestedPrNumbers]);
  const uniqueIssues = new Set([
    ...humanGateIssueNumbers,
    ...checkpointedIssueNumbers,
    ...assignedIssueNumbers,
  ]);

  return Object.freeze({
    humanGatePrNumbers: Object.freeze(humanGatePrNumbers),
    directReviewRequestedPrNumbers: Object.freeze(directReviewRequestedPrNumbers),
    humanGateIssueNumbers: Object.freeze(humanGateIssueNumbers),
    checkpointedIssueNumbers: Object.freeze(checkpointedIssueNumbers),
    assignedIssueNumbers: Object.freeze(assignedIssueNumbers),
    totalNeedsYouCount: uniquePrs.size + uniqueIssues.size,
  });
}
