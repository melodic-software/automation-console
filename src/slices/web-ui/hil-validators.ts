import { randomBytes, randomUUID } from "node:crypto";

import { isPlainObject } from "../../shared/guards.ts";
import {
  resolveLifecycleStage,
  resolveWorkflowClassification,
} from "../../shared/taxonomy-resolver.ts";
import type { RepoConventionSummary } from "../../shared/types.ts";
import type { LifecycleEvent } from "./console-types.ts";
import type { HilExecFileImpl, HilExecFileResult, HilMutationClient } from "./hil-github-client.ts";

export type { HilExecFileImpl, HilExecFileResult };

const REPOSITORY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
const GIT_REF_PATTERN = /^(?:refs\/heads\/)?[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u;
const WORKFLOW_FILE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}\.ya?ml$/iu;
const MAX_DISPATCH_INPUTS = 20;
const MAX_INPUT_VALUE_LEN = 1000;

export const ALLOWED_HIL_WORKFLOWS = Object.freeze([
  "explore.yml",
  "research.yml",
  "triage-work-item.yml",
  "implement-work-item.yml",
  "review-pull-request.yml",
  "unblock-pull-request.yml",
  "simplify-code.yml",
  "tidy-code.yml",
  "scan-architecture.yml",
  "run-mutation-tests.yml",
  "admit-work-items.yml",
  "analyze-telemetry.yml",
  "merge-pull-request.yml",
  "run-checks.yml",
] as const);

interface HilLabelPolicy {
  readonly name: string;
  readonly allowedTargets: readonly ("issue" | "pull_request")[];
}

const BOTH_TARGETS = Object.freeze(["issue", "pull_request"] as const);
const PR_ONLY_TARGETS = Object.freeze(["pull_request"] as const);
const lp = (name: string, allowedTargets: readonly ("issue" | "pull_request")[]): HilLabelPolicy =>
  Object.freeze({ name, allowedTargets });

const DEFAULT_HIL_LABEL_POLICIES: readonly HilLabelPolicy[] = Object.freeze([
  lp("needs-exploration", BOTH_TARGETS),
  lp("needs-research", BOTH_TARGETS),
  lp("needs-simplification", BOTH_TARGETS),
  lp("session-owned", BOTH_TARGETS),
  lp("needs-human", PR_ONLY_TARGETS),
  lp("do-not-merge", PR_ONLY_TARGETS),
]);

export const ALLOWED_HIL_LABELS = Object.freeze(
  DEFAULT_HIL_LABEL_POLICIES.map((p) => p.name),
) as readonly string[];

export const ALLOWED_DISPATCH_INPUT_KEYS = Object.freeze([
  "issue-number",
  "pr-number",
  "work-item-id",
  "targets",
  "scope",
  "command-label",
  "stage",
  "engines",
  "provider",
  "model",
  "capability-tier",
  "effort",
  "harness",
  "head-sha",
  "lookback-days",
  "max-concurrent",
  "pipeline-outcome",
  "verify-hold",
  "config-path",
  "traceparent",
  "preamble",
  "dry-run",
  "reason",
  "target-tier",
  "override-reason",
  "simulated-spend",
  "tier-usage-json",
] as const);

export interface HilRouteOptions {
  readonly enabled?: boolean | undefined;
  readonly allowDispatch?: boolean | undefined;
  readonly allowSignal?: boolean | undefined;
  readonly allowedRepositories?: readonly string[] | undefined;
  readonly allowedWorkflows?: readonly string[] | undefined;
  readonly failoverWorkflow?: string | undefined;
  readonly failoverRepository?: string | undefined;
  readonly failoverTargetTiers?: readonly string[] | undefined;
  readonly failoverRollbackTier?: string | undefined;
  readonly allowedLabels?: readonly (string | HilLabelPolicy)[] | undefined;
  readonly allowedIssueFields?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly allowedRefs?: readonly string[] | undefined;
  readonly allowedDispatchInputs?: readonly string[] | undefined;
  readonly getRepoConventions?: (() => readonly RepoConventionSummary[]) | undefined;
  readonly mutationClient?: HilMutationClient | undefined;
  readonly webBaseUrl?: string | undefined;
  readonly execFileImpl?: HilExecFileImpl | undefined;
  readonly nowIso?: (() => string) | undefined;
}

export function isValidRepositoryName(value: unknown): value is string {
  return typeof value === "string" && REPOSITORY_PATTERN.test(value) && !value.includes("..");
}

function isValidWorkflowFileName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !value.includes("..") &&
    !/[/\\]/u.test(value) &&
    WORKFLOW_FILE_PATTERN.test(value)
  );
}

export function isValidGitRef(
  value: unknown,
  allowedRefs: readonly string[] | undefined,
): value is string {
  if (typeof value !== "string" || !GIT_REF_PATTERN.test(value)) return false;
  if (/^-|\.\.|\/\/|\/$|\.lock$/u.test(value)) return false;
  return !allowedRefs?.length || allowedRefs.includes(value);
}

export function resolveAllowedSet(
  canonical: readonly string[],
  override: readonly string[] | undefined,
): ReadonlySet<string> {
  if (!override?.length) return new Set(canonical);
  const canonicalSet = new Set(canonical);
  return new Set(override.filter((item) => canonicalSet.has(item)));
}

export function resolveWorkflowsForRepo(
  repository: string,
  hil: HilRouteOptions | undefined,
  conventions: readonly RepoConventionSummary[] = [],
): readonly string[] {
  if (hil?.allowedWorkflows && hil.allowedWorkflows.length > 0) {
    return Object.freeze(
      [...new Set(hil.allowedWorkflows.filter(isValidWorkflowFileName))].sort((a, b) =>
        a.localeCompare(b),
      ),
    );
  }
  const merged = new Set<string>(ALLOWED_HIL_WORKFLOWS);
  if (isValidWorkflowFileName(hil?.failoverWorkflow)) merged.add(hil.failoverWorkflow);
  const match = conventions.find((c) => c.repository.toLowerCase() === repository.toLowerCase());
  for (const wf of match?.discoveredWorkflows ?? []) {
    if (wf.state !== "active" || !isValidWorkflowFileName(wf.fileName)) continue;
    if (merged.has(wf.fileName)) continue;
    if (resolveWorkflowClassification({ stem: wf.stem })?.lifecycleStage) merged.add(wf.fileName);
  }
  return Object.freeze([...merged].sort((a, b) => a.localeCompare(b)));
}

function parseCustomLabelPolicy(
  entry: string | HilLabelPolicy,
  defaultByName: ReadonlyMap<string, HilLabelPolicy>,
): HilLabelPolicy | null {
  if (typeof entry === "string") {
    const clean = entry.trim();
    if (!clean) return null;
    return defaultByName.get(clean) ?? { name: clean, allowedTargets: ["issue", "pull_request"] };
  }
  const clean = entry.name.trim();
  return clean ? { name: clean, allowedTargets: [...entry.allowedTargets] } : null;
}

export function resolveLabelPoliciesForRepo(
  repository: string,
  hil: HilRouteOptions | undefined,
  conventions: readonly RepoConventionSummary[] = [],
): readonly HilLabelPolicy[] {
  if (hil?.allowedLabels && hil.allowedLabels.length > 0) {
    const defaultByName = new Map(DEFAULT_HIL_LABEL_POLICIES.map((p) => [p.name, p] as const));
    const out: HilLabelPolicy[] = [];
    for (const entry of hil.allowedLabels) {
      const parsed = parseCustomLabelPolicy(entry, defaultByName);
      if (parsed) out.push(parsed);
    }
    return Object.freeze(out);
  }
  const match = conventions.find((c) => c.repository.toLowerCase() === repository.toLowerCase());
  const discovered = match?.discoveredLabels;
  if (discovered && discovered.length > 0) {
    const liveNames = new Set(discovered.map((l) => l.name.toLowerCase()));
    const filtered = DEFAULT_HIL_LABEL_POLICIES.filter((p) => liveNames.has(p.name.toLowerCase()));
    if (filtered.length > 0) return Object.freeze(filtered);
  }
  return DEFAULT_HIL_LABEL_POLICIES;
}

function isScalarValue(val: unknown): boolean {
  return (
    typeof val === "string" ||
    typeof val === "boolean" ||
    (typeof val === "number" && Number.isFinite(val))
  );
}

function validateSingleDispatchInput(
  key: string,
  val: unknown,
  allowedKeys: ReadonlySet<string>,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  if (!allowedKeys.has(key)) return { ok: false, error: `Input key "${key}" is not allowlisted` };
  if (!isScalarValue(val)) return { ok: false, error: `Input "${key}" must be a scalar value` };
  const strVal = String(val);
  if (strVal.length > MAX_INPUT_VALUE_LEN || /[\0\r\n]/u.test(strVal)) {
    return { ok: false, error: `Input "${key}" contains invalid characters or length` };
  }
  if (
    (key === "issue-number" || key === "pr-number") &&
    strVal !== "" &&
    !/^[1-9]\d{0,7}$/u.test(strVal)
  ) {
    return { ok: false, error: `Input "${key}" must be a positive integer` };
  }
  if (key === "head-sha" && strVal !== "" && !/^[0-9a-f]{40}$/u.test(strVal)) {
    return { ok: false, error: 'Input "head-sha" must be a 40-hex commit SHA' };
  }
  return { ok: true, value: strVal };
}

export function validateDispatchInputs(
  raw: unknown,
  allowedKeys: ReadonlySet<string>,
):
  | { readonly ok: true; readonly inputs: Record<string, string> }
  | { readonly ok: false; readonly error: string } {
  if (raw === undefined) return { ok: true, inputs: {} };
  if (!isPlainObject(raw)) return { ok: false, error: "inputs must be a JSON object" };
  const entries = Object.entries(raw);
  if (entries.length > MAX_DISPATCH_INPUTS) return { ok: false, error: "Too many dispatch inputs" };
  const out: Record<string, string> = {};
  for (const [key, val] of entries) {
    const check = validateSingleDispatchInput(key, val, allowedKeys);
    if (!check.ok) return check;
    out[key] = check.value;
  }
  return { ok: true, inputs: out };
}

function collectAllowedLabelsUnion(
  allowedLabelsByRepo: Readonly<Record<string, readonly HilLabelPolicy[]>>,
  hil: HilRouteOptions | undefined,
  conventions: readonly RepoConventionSummary[],
): readonly string[] {
  const unionLabels = new Set<string>();
  for (const policies of Object.values(allowedLabelsByRepo)) {
    for (const policy of policies) unionLabels.add(policy.name);
  }
  if (unionLabels.size === 0) {
    for (const policy of resolveLabelPoliciesForRepo("", hil, conventions)) {
      unionLabels.add(policy.name);
    }
  }
  return [...unionLabels];
}

export function resolveHilAccess(hil: HilRouteOptions | undefined) {
  const allowedRepos = (hil?.allowedRepositories ?? []).filter(isValidRepositoryName);
  const enabled = (hil?.enabled ?? true) && allowedRepos.length > 0;
  return {
    dispatch: enabled && (hil?.allowDispatch ?? true),
    signal: enabled && (hil?.allowSignal ?? true),
    allowedRepos,
  };
}

export function buildHilCapabilities(
  hil: HilRouteOptions | undefined,
  conventions: readonly RepoConventionSummary[] = [],
) {
  const access = resolveHilAccess(hil);
  const allowedWorkflowsByRepo: Record<string, readonly string[]> = {};
  const allowedLabelsByRepo: Record<string, readonly HilLabelPolicy[]> = {};
  const baseWorkflows = hil?.allowedWorkflows?.length
    ? hil.allowedWorkflows.filter(isValidWorkflowFileName)
    : ALLOWED_HIL_WORKFLOWS;
  const unionWorkflows = new Set<string>(baseWorkflows);
  if (isValidWorkflowFileName(hil?.failoverWorkflow)) unionWorkflows.add(hil.failoverWorkflow);
  for (const repo of access.allowedRepos) {
    const repoWfs = resolveWorkflowsForRepo(repo, hil, conventions);
    allowedWorkflowsByRepo[repo] = repoWfs;
    for (const wf of repoWfs) unionWorkflows.add(wf);
    allowedLabelsByRepo[repo] = resolveLabelPoliciesForRepo(repo, hil, conventions);
  }
  return {
    ...access,
    allowedWorkflows: [...unionWorkflows].sort((a, b) => a.localeCompare(b)),
    allowedWorkflowsByRepo,
    allowedLabels: collectAllowedLabelsUnion(allowedLabelsByRepo, hil, conventions),
    allowedLabelsByRepo,
  };
}

export function createTraceparent(): string {
  return `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`;
}

function repositoryWebUrl(webBaseUrl: string | undefined, repository: string): string {
  const base = (webBaseUrl?.trim() || "https://github.com").replace(/\/+$/u, "");
  return `${base}/${repository}`;
}

export function buildDispatchLifecycleEvent(params: {
  readonly repository: string;
  readonly workflow: string;
  readonly ref: string;
  readonly inputs: Record<string, string>;
  readonly nowIso: string;
  readonly webBaseUrl?: string | undefined;
}): LifecycleEvent {
  const eventId = `dispatch-${randomUUID()}`;
  const repoUrl = repositoryWebUrl(params.webBaseUrl, params.repository);
  const prNum = params.inputs["pr-number"];
  const issueNum = params.inputs["issue-number"];
  const itemPath = prNum ? `pull/${prNum}` : issueNum ? `issues/${issueNum}` : "actions";
  const wfUrl = `${repoUrl}/actions/workflows/${params.workflow}`;
  const resolvedStage =
    resolveLifecycleStage("", params.workflow) ?? params.workflow.replace(/\.ya?ml$/iu, "");
  return {
    schemaVersion: 1,
    eventId,
    eventType: "stage.queued",
    timestamp: params.nowIso,
    traceparent: createTraceparent(),
    repository: params.repository,
    stage: resolvedStage,
    status: "queued",
    workItemRef: {
      provider: "github",
      id: prNum || issueNum || params.inputs["work-item-id"] || params.repository,
      url: `${repoUrl}/${itemPath}`,
    },
    runRef: { id: eventId, url: wfUrl, runner: "hil-console", attempt: 1 },
    deepLinks: [{ label: `Workflow ${params.workflow}`, url: wfUrl }],
    dispatchMetadata: {
      source: "hil-console",
      workflow: params.workflow,
      ref: params.ref,
      inputs: params.inputs,
    },
  };
}

export function buildSignalLifecycleEvent(params: {
  readonly repository: string;
  readonly targetKind: "issue" | "pull_request";
  readonly targetNumber: number;
  readonly action: "add-label" | "remove-label" | "set-field";
  readonly label?: string;
  readonly field?: string;
  readonly value?: string;
  readonly nowIso: string;
  readonly webBaseUrl?: string | undefined;
}): LifecycleEvent {
  const eventId = `signal-${randomUUID()}`;
  const repoUrl = repositoryWebUrl(params.webBaseUrl, params.repository);
  const pathKind = params.targetKind === "issue" ? "issues" : "pull";
  const targetUrl = `${repoUrl}/${pathKind}/${params.targetNumber}`;
  return {
    schemaVersion: 1,
    eventId,
    eventType: params.action === "remove-label" ? "signal.removed" : "signal.applied",
    timestamp: params.nowIso,
    traceparent: createTraceparent(),
    repository: params.repository,
    stage: "signal",
    status: "completed",
    workItemRef: {
      provider: "github",
      id: `${params.targetKind}#${params.targetNumber}`,
      url: targetUrl,
    },
    runRef: { id: eventId, url: targetUrl, runner: "hil-console", attempt: 1 },
    deepLinks: [{ label: `${params.targetKind} #${params.targetNumber}`, url: targetUrl }],
    dispatchMetadata: {
      source: "hil-console",
      targetKind: params.targetKind,
      targetNumber: params.targetNumber,
      action: params.action,
      ...(params.label ? { label: params.label } : {}),
      ...(params.field ? { field: params.field, value: params.value } : {}),
    },
  };
}
