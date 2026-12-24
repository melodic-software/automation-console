import {
  extractDossierBranch,
  type HandoffCheckpoint,
  normalizeWorkStatus,
  parseHandoffCheckpoint,
} from "./dossier-lifecycle.ts";
import { isPlainObject } from "./guards.ts";
import {
  extractHumanGateLabels,
  type ItemLabel,
  type PrSignalMetadata,
  type WorkStatusIssueSignal,
} from "./needs-you-signals.ts";
import { DEFAULT_ORG_REGISTRY } from "./registry-defaults.ts";
import { readTrimmedStr } from "./telemetry-usage.ts";

/** Trusted bot and human actor sets used to validate body-derived issue signals. */
export interface TrustedIssueActors {
  readonly bots: ReadonlySet<string>;
  readonly humans: ReadonlySet<string>;
}

/** Shape of a GraphQL issue node projected into Work status signals. */
export interface RawGraphqlIssueNode {
  readonly number?: unknown;
  readonly title?: unknown;
  readonly url?: unknown;
  readonly createdAt?: unknown;
  readonly updatedAt?: unknown;
  readonly body?: unknown;
  readonly author?: { readonly __typename?: unknown; readonly login?: unknown } | null;
  readonly labels?: unknown;
  readonly issueFieldValues?: {
    readonly pageInfo?: { readonly hasNextPage?: unknown } | null;
    readonly nodes?: readonly ({
      readonly name?: unknown;
      readonly field?: { readonly name?: unknown } | null;
    } | null)[];
  } | null;
}

const LINKED_PR_REF_RE = /(?:\/pull\/(\d+)|\bPR\s*#(\d+))/iu;

function readLabelNode(entry: unknown): ItemLabel | null {
  const fields = isPlainObject(entry) ? entry : { name: entry };
  const name = readTrimmedStr(fields.name);
  if (!name) return null;
  const description = readTrimmedStr(fields.description);
  return Object.freeze({ name, ...(description ? { description } : {}) });
}

/** Extract normalized ItemLabel entries from GraphQL (`{ nodes }`) or REST label arrays. */
export function extractRawItemLabels(raw: unknown): readonly ItemLabel[] {
  const list = Array.isArray(raw)
    ? raw
    : isPlainObject(raw) && Array.isArray(raw.nodes)
      ? raw.nodes
      : [];
  const seen = new Set<string>();
  const out: ItemLabel[] = [];
  for (const entry of list) {
    const label = readLabelNode(entry);
    if (!label) continue;
    const key = label.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return Object.freeze(out);
}

function readTeamName(team: Record<string, unknown>): string | undefined {
  return readTrimmedStr(team.slug, team.name);
}

function recordReviewerObj(
  reviewer: Record<string, unknown>,
  logins: Set<string>,
  teams: Set<string>,
): void {
  const login = readTrimmedStr(reviewer.login);
  if (login) {
    logins.add(login);
    return;
  }
  const team = readTeamName(reviewer);
  if (team) teams.add(team);
}

function collectGraphqlReviewRequests(
  connection: Record<string, unknown>,
  logins: Set<string>,
  teams: Set<string>,
): void {
  const nodes = Array.isArray(connection.nodes) ? connection.nodes : [];
  for (const entry of nodes) {
    if (isPlainObject(entry) && isPlainObject(entry.requestedReviewer)) {
      recordReviewerObj(entry.requestedReviewer, logins, teams);
    }
  }
}

function collectRestReviewRequests(
  rawRestPr: Record<string, unknown> | undefined,
  logins: Set<string>,
  teams: Set<string>,
): void {
  const users = Array.isArray(rawRestPr?.requested_reviewers) ? rawRestPr.requested_reviewers : [];
  for (const user of users) {
    const login = isPlainObject(user) ? readTrimmedStr(user.login) : undefined;
    if (login) logins.add(login);
  }
  const restTeams = Array.isArray(rawRestPr?.requested_teams) ? rawRestPr.requested_teams : [];
  for (const team of restTeams) {
    if (!isPlainObject(team)) continue;
    const label = readTeamName(team);
    if (label) teams.add(label);
  }
}

/** Extract live PR labels, human-gate classifications, and direct review requests from GraphQL/REST nodes. */
export function extractPrSignalMetadata(
  prNumber: number,
  graphqlNode?: Record<string, unknown>,
  rawRestPr?: Record<string, unknown>,
  extraHumanGateTokens: readonly string[] = [],
): PrSignalMetadata {
  const gqlLabels = extractRawItemLabels(graphqlNode?.labels);
  const labels = gqlLabels.length > 0 ? gqlLabels : extractRawItemLabels(rawRestPr?.labels);
  const humanGateLabels = extractHumanGateLabels(labels, extraHumanGateTokens);

  const logins = new Set<string>();
  const teams = new Set<string>();
  if (graphqlNode && isPlainObject(graphqlNode.reviewRequests)) {
    collectGraphqlReviewRequests(graphqlNode.reviewRequests, logins, teams);
  } else {
    collectRestReviewRequests(rawRestPr, logins, teams);
  }

  const reviewRequestedLogins = Object.freeze([...logins].sort((a, b) => a.localeCompare(b)));
  const reviewRequestedTeams = Object.freeze([...teams].sort((a, b) => a.localeCompare(b)));
  return Object.freeze({
    number: prNumber,
    labels,
    humanGateLabels,
    reviewRequestedLogins,
    reviewRequestedTeams,
    hasDirectReviewRequest: reviewRequestedLogins.length > 0 || reviewRequestedTeams.length > 0,
  });
}

function readOptHttpUrl(value: unknown): string | undefined {
  const trimmed = readTrimmedStr(value);
  return trimmed && /^https?:\/\//iu.test(trimmed) ? trimmed : undefined;
}

function extractBodyLinkedPr(body: string): number | undefined {
  const match = LINKED_PR_REF_RE.exec(body);
  const digits = match?.[1] ?? match?.[2];
  if (!digits) return undefined;
  const parsed = Number.parseInt(digits, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** Return whether an issue author belongs to the trusted bot or human allowlist. */
export function isTrustedIssueAuthor(
  rawAuthor: RawGraphqlIssueNode["author"],
  trustedActors?: TrustedIssueActors,
): boolean {
  if (!rawAuthor || typeof rawAuthor !== "object") return false;
  const login = typeof rawAuthor.login === "string" ? rawAuthor.login.trim().toLowerCase() : "";
  const typename = typeof rawAuthor.__typename === "string" ? rawAuthor.__typename.trim() : "";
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
  return typename === "User" && humans.has(login);
}

/** Read the raw single-select Work status option value from a GraphQL issue node. */
export function readRawIssueWorkStatus(
  node: RawGraphqlIssueNode | null,
  statusField: string,
): string | undefined {
  if (!node || typeof node !== "object") return undefined;
  const wantedField = statusField.trim().toLowerCase() || "work status";
  for (const fieldVal of node.issueFieldValues?.nodes ?? []) {
    const fieldName =
      typeof fieldVal?.field?.name === "string" ? fieldVal.field.name.trim().toLowerCase() : "";
    const optionName = typeof fieldVal?.name === "string" ? fieldVal.name.trim() : "";
    if (fieldName === wantedField && optionName) return optionName;
  }
  return undefined;
}

function extractTrustedBodySignals(
  body: string,
  authorTrusted: boolean,
): {
  readonly handoffCheckpoint?: HandoffCheckpoint;
  readonly dossierBranch?: string;
  readonly linkedPrNumber?: number;
} {
  if (!authorTrusted || body.length === 0) return {};
  const handoffCheckpoint = parseHandoffCheckpoint(body) ?? undefined;
  const dossierBranch = handoffCheckpoint?.branch ?? extractDossierBranch(body) ?? undefined;
  const linkedPrNumber = handoffCheckpoint?.linkedPrNumber ?? extractBodyLinkedPr(body);
  return {
    ...(handoffCheckpoint ? { handoffCheckpoint } : {}),
    ...(dossierBranch ? { dossierBranch } : {}),
    ...(linkedPrNumber === undefined ? {} : { linkedPrNumber }),
  };
}

/** Project a single open GraphQL issue node into a WorkStatusIssueSignal when relevant. */
export function projectWorkStatusIssueSignal(
  node: RawGraphqlIssueNode | null,
  options: {
    readonly statusField: string;
    readonly supportsIssueFields: boolean;
    readonly extraHumanGateTokens?: readonly string[];
    readonly trustedActors?: TrustedIssueActors | undefined;
  },
): WorkStatusIssueSignal | null {
  if (!node || typeof node.number !== "number") return null;
  const labels = extractRawItemLabels(node.labels);
  const humanGateLabels = extractHumanGateLabels(labels, options.extraHumanGateTokens);
  const rawWorkStatus = options.supportsIssueFields
    ? readRawIssueWorkStatus(node, options.statusField)
    : undefined;
  const workStatus = normalizeWorkStatus(rawWorkStatus);
  const authorTrusted = isTrustedIssueAuthor(node.author, options.trustedActors);
  const body = typeof node.body === "string" ? node.body : "";
  const bodySignals = extractTrustedBodySignals(body, authorTrusted);

  if (
    !workStatus &&
    humanGateLabels.length === 0 &&
    !bodySignals.handoffCheckpoint &&
    !bodySignals.dossierBranch
  ) {
    return null;
  }

  const url = readOptHttpUrl(node.url);
  const updatedAt = readTrimmedStr(node.updatedAt) ?? readTrimmedStr(node.createdAt);
  return Object.freeze({
    number: node.number,
    title: readTrimmedStr(node.title) ?? `Issue #${node.number}`,
    labels,
    humanGateLabels,
    workStatus,
    authorTrusted,
    ...(rawWorkStatus ? { rawWorkStatus } : {}),
    ...bodySignals,
    ...(url ? { url } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  });
}
