/** Parsed input descriptor from a GitHub Actions `on.workflow_dispatch.inputs` block. */
export interface WorkflowDispatchInputSchema {
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
  readonly type: "string" | "boolean" | "choice" | "environment" | "number";
  readonly defaultValue?: string | undefined;
  readonly options?: readonly string[] | undefined;
}

type WorkflowTriggerKind =
  | "pr-gate"
  | "ci"
  | "incident"
  | "automation"
  | "security"
  | "release"
  | "maintenance"
  | "github-managed"
  | "reusable"
  | "disabled"
  | "other";

/** Normalized dispatchable workflow descriptor returned by GET /api/inventory/:repo. */
export interface NormalizedInventoryWorkflow {
  readonly id: number | string | null;
  readonly name: string;
  readonly path: string;
  readonly fileName: string;
  readonly state: string;
  readonly htmlUrl: string;
  readonly dispatchable: boolean;
  readonly triggerKind: WorkflowTriggerKind;
  readonly triggerPriority: number;
  readonly summary: string;
  readonly inputs: readonly WorkflowDispatchInputSchema[];
}

/** Dynamic role classification for a GitHub repository label. */
export type InventoryLabelRole = "command" | "human-gate" | "event" | "taxonomy";

/** Normalized repository label entry returned by GET /api/inventory/:repo. */
export interface NormalizedInventoryLabel {
  readonly id: number | string | null;
  readonly name: string;
  readonly color: string;
  readonly description: string;
  readonly isDefault: boolean;
  readonly role: InventoryLabelRole;
  readonly roleLabel: string;
  readonly roleHint: string;
}

const VALID_INPUT_TYPES = new Set(["string", "boolean", "choice", "environment", "number"]);
const BLOCKED_RERUN_JOB_RE =
  /(?<![a-z0-9])(?:deploy|deploys|deployed|deploying|deployment|deployments|publish|publishes|published|publishing|publisher|release|releases|released|releasing|migrate|migrates|migrated|migrating|migration|migrations|terraform(?:[-_\s]?apply)?|rollout|rollouts|rollback|rollbacks|promote|promotes|promoted|promoting|production[-_\s]?push|npm[-_\s]?publish)(?![a-z0-9])/iu;

const TRIGGER_PRIORITY: Readonly<Record<WorkflowTriggerKind, number>> = Object.freeze({
  "pr-gate": 1,
  ci: 2,
  incident: 3,
  automation: 4,
  security: 5,
  release: 6,
  maintenance: 7,
  "github-managed": 90,
  reusable: 91,
  disabled: 92,
  other: 93,
});

function indentOf(line: string): number {
  return /^(\s*)/u.exec(line)?.[1]?.length ?? 0;
}

function unquoteYaml(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      const parsed = JSON.parse(s) as unknown;
      return typeof parsed === "string" ? parsed : s.slice(1, -1);
    } catch {
      return s.slice(1, -1);
    }
  }
  return s.length >= 2 && s.startsWith("'") && s.endsWith("'")
    ? s.slice(1, -1).replaceAll("''", "'")
    : s;
}

function stripComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== "\\") inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/u.test(line[i - 1] ?? ""))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function findBlock(
  lines: readonly string[],
  keyPattern: RegExp,
  startIdx: number,
  endIdx: number,
): { readonly start: number; readonly end: number } | null {
  for (let i = startIdx; i < endIdx; i += 1) {
    const clean = stripComment(lines[i] ?? "").trimEnd();
    if (!clean.trim() || !keyPattern.test(clean.trim())) continue;
    const ind = indentOf(clean);
    let end = i + 1;
    while (end < endIdx) {
      const next = stripComment(lines[end] ?? "").trimEnd();
      if (next.trim() && indentOf(next) <= ind) break;
      end += 1;
    }
    return { start: i + 1, end };
  }
  return null;
}

interface MutableInput {
  readonly name: string;
  description: string;
  required: boolean;
  type: WorkflowDispatchInputSchema["type"];
  defaultValue?: string;
  options: string[];
}

function applyProp(acc: MutableInput, prop: string, rawVal: string): boolean {
  const val = unquoteYaml(rawVal);
  if (prop === "description") acc.description = val;
  else if (prop === "required") acc.required = val.toLowerCase() === "true";
  else if (prop === "default" && val !== "") acc.defaultValue = val;
  else if (prop === "type" && VALID_INPUT_TYPES.has(val.toLowerCase())) {
    acc.type = val.toLowerCase() as WorkflowDispatchInputSchema["type"];
  } else if (prop === "options") {
    if (rawVal.trim().startsWith("[") && rawVal.trim().endsWith("]")) {
      acc.options.push(...rawVal.trim().slice(1, -1).split(",").map(unquoteYaml).filter(Boolean));
      return false;
    }
    return true;
  }
  return false;
}

function parseSingleInput(
  name: string,
  lines: readonly string[],
  start: number,
  end: number,
): WorkflowDispatchInputSchema {
  const acc: MutableInput = { name, description: "", required: false, type: "string", options: [] };
  let readingOptions = false;
  for (let i = start; i < end; i += 1) {
    const clean = stripComment(lines[i] ?? "").trimEnd();
    if (!clean.trim()) continue;
    const opt = /^\s*-\s+(.+)$/u.exec(clean);
    if (readingOptions && opt?.[1]) {
      acc.options.push(unquoteYaml(opt[1]));
      continue;
    }
    readingOptions = false;
    const kv = /^([a-z0-9_-]+)\s*:\s*(.*)$/iu.exec(clean.trim());
    if (kv?.[1]) readingOptions = applyProp(acc, kv[1].toLowerCase(), kv[2] ?? "");
  }
  return Object.freeze({
    name: acc.name,
    description: acc.description,
    required: acc.required,
    type: acc.type,
    ...(acc.defaultValue === undefined ? {} : { defaultValue: acc.defaultValue }),
    ...(acc.options.length > 0 ? { options: Object.freeze(acc.options) } : {}),
  });
}

/** Parse `on.workflow_dispatch.inputs` schemas from a GitHub Actions workflow YAML file. */
export function parseWorkflowDispatchInputs(
  yamlText: string,
): readonly WorkflowDispatchInputSchema[] {
  const lines = yamlText.split(/\r?\n/u);
  const onBlock = findBlock(lines, /^(?:"on"|'on'|on)\s*:/u, 0, lines.length);
  if (!onBlock) return Object.freeze([]);
  const dispatchBlock = findBlock(lines, /^workflow_dispatch\s*:/u, onBlock.start, onBlock.end);
  if (!dispatchBlock) return Object.freeze([]);
  const inputsBlock = findBlock(lines, /^inputs\s*:/u, dispatchBlock.start, dispatchBlock.end);
  if (!inputsBlock) return Object.freeze([]);

  let itemIndent: number | null = null;
  const spans: Array<{ readonly name: string; readonly start: number; end: number }> = [];
  for (let i = inputsBlock.start; i < inputsBlock.end; i += 1) {
    const clean = stripComment(lines[i] ?? "").trimEnd();
    if (!clean.trim()) continue;
    const ind = indentOf(clean);
    if (itemIndent === null) itemIndent = ind;
    if (ind !== itemIndent) continue;
    const match = /^([A-Za-z0-9._-]+)\s*:/u.exec(clean.trim());
    if (!match?.[1]) continue;
    const prev = spans.at(-1);
    if (prev) prev.end = i;
    spans.push({ name: match[1], start: i + 1, end: inputsBlock.end });
  }
  return Object.freeze(spans.map((s) => parseSingleInput(s.name, lines, s.start, s.end)));
}

function classifyDispatchable(file: string): {
  readonly triggerKind: WorkflowTriggerKind;
  readonly summary: string;
} {
  if (/review|unblock/u.test(file) || (file.includes("merge") && !file.includes("post-merge"))) {
    return {
      triggerKind: "pr-gate",
      summary: "Runs pull request review, unblock, or merge gates.",
    };
  }
  if (/check-contract|require-checks|run-checks|(?:^|[-_])ci(?:[-_.]|$)/u.test(file)) {
    return { triggerKind: "ci", summary: "Runs repository CI checks and required status gates." };
  }
  if (/red-main|incident/u.test(file)) {
    return { triggerKind: "incident", summary: "Runs incident or red-main recovery diagnostics." };
  }
  if (/codeql|scan|security|secret/u.test(file)) {
    return { triggerKind: "security", summary: "Runs security, secret, or vulnerability scans." };
  }
  if (/release|deploy|publish/u.test(file)) {
    return { triggerKind: "release", summary: "Builds, publishes, or deploys release artifacts." };
  }
  if (/maintenance|drift|telemetry|sync/u.test(file)) {
    return { triggerKind: "maintenance", summary: "Runs scheduled maintenance or telemetry sync." };
  }
  return {
    triggerKind: "automation",
    summary: "Dispatches an automated workflow on GitHub Actions.",
  };
}

/** Classify and prioritize a GitHub Actions workflow, excluding dynamic/* and _* reusable files. */
export function normalizeInventoryWorkflow(raw: {
  readonly id?: number | string | null;
  readonly name?: string;
  readonly path?: string;
  readonly fileName?: string;
  readonly state?: string;
  readonly html_url?: string;
  readonly htmlUrl?: string;
  readonly inputs?: readonly WorkflowDispatchInputSchema[];
}): NormalizedInventoryWorkflow {
  const wfPath = String(raw.path ?? "");
  const fileName = String(raw.fileName ?? "").trim() || wfPath.split("/").at(-1) || wfPath;
  const name = String(raw.name ?? fileName);
  const state = String(raw.state ?? "active");
  const lowerFile = fileName.toLowerCase();
  const lowerPath = wfPath.toLowerCase();

  let dispatchable = false;
  let triggerKind: WorkflowTriggerKind = "other";
  let summary = "Non-standard workflow path; manual dispatch unavailable.";

  if (lowerPath.startsWith("dynamic/")) {
    triggerKind = "github-managed";
    summary = "GitHub-managed automatic service workflow (cannot be manually dispatched).";
  } else if (lowerFile.startsWith("_")) {
    triggerKind = "reusable";
    summary = "Internal reusable workflow invoked via workflow_call.";
  } else if (state !== "active") {
    triggerKind = "disabled";
    summary = "Workflow is currently disabled in this repository.";
  } else if (
    (lowerPath.startsWith(".github/workflows/") || !wfPath.includes("/")) &&
    /\.ya?ml$/u.test(lowerFile)
  ) {
    dispatchable = true;
    const c = classifyDispatchable(lowerFile);
    triggerKind = c.triggerKind;
    summary = c.summary;
  }

  return Object.freeze({
    id: raw.id ?? null,
    name,
    path: wfPath || `.github/workflows/${fileName}`,
    fileName,
    state,
    htmlUrl: String(raw.htmlUrl ?? raw.html_url ?? ""),
    dispatchable,
    triggerKind,
    triggerPriority: TRIGGER_PRIORITY[triggerKind],
    summary,
    inputs: Object.freeze(raw.inputs ?? []),
  });
}

/** Sort normalized workflows by dispatchability, trigger priority, then name. */
export function sortInventoryWorkflows(
  workflows: readonly NormalizedInventoryWorkflow[],
): readonly NormalizedInventoryWorkflow[] {
  return Object.freeze(
    [...workflows].sort(
      (a, b) =>
        Number(b.dispatchable) - Number(a.dispatchable) ||
        a.triggerPriority - b.triggerPriority ||
        a.name.localeCompare(b.name),
    ),
  );
}

function deterministicHexColor(seed: string): string {
  const palette = ["6366f1", "0ea5e9", "10b981", "f59e0b", "ec4899", "8b5cf6", "14b8a6", "f97316"];
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  return palette[Math.abs(hash) % palette.length] ?? "6366f1";
}

/** Dynamically classify a GitHub label role from its description and semantic name tokens. */
export function classifyInventoryLabelRole(
  name: string,
  description: string,
): { readonly role: InventoryLabelRole; readonly roleLabel: string; readonly roleHint: string } {
  const lowerName = name.trim().toLowerCase();
  const lower = description.trim().toLowerCase();
  if (/^\s*command label\b|\btriggers\b|^\s*runs\s+/u.test(lower)) {
    return {
      role: "command",
      roleLabel: "Command (triggers workflow)",
      roleHint: "Adding this label triggers an automated GitHub workflow.",
    };
  }
  const autonomous = /\bautonomous-capable\b|\bnot a person\b/u.test(lower);
  const humanDesc =
    /\b(?:human[- ]in[- ]the[- ]loop|hard merge gate|do not merge|needs the owner|owner decision|waiting on (?:human|owner|decision)|automation lanes skip it|security-relevant)\b/u.test(
      lower,
    );
  const humanName =
    /\b(?:needs[- ]?(?:human|decision|triage|session|review|approval|owner)|do[- ]?not[- ]?merge|human[- ]?gate|awaiting[- ]?(?:human|decision|review|owner)|hold)\b/u.test(
      lowerName,
    );
  if (!autonomous && (humanDesc || humanName)) {
    return {
      role: "human-gate",
      roleLabel: "Human gate / hold",
      roleHint: "Flags work waiting on a human decision, review, or local session.",
    };
  }
  if (/^\s*event label\b|\bcompleted\b|\breverted\b|\bfailed for the head\b/u.test(lower)) {
    return {
      role: "event",
      roleLabel: "Event / outcome",
      roleHint: "Recorded by automation to show an automated step completed or failed.",
    };
  }
  return {
    role: "taxonomy",
    roleLabel: "Status / taxonomy",
    roleHint: "Classifies ownership, scope, or provenance without triggering a workflow.",
  };
}

/** Normalize a raw GitHub label record with dynamic role classification. */
export function normalizeInventoryLabel(raw: {
  readonly id?: number | string | null;
  readonly name?: string;
  readonly color?: string;
  readonly description?: string | null;
  readonly default?: boolean;
}): NormalizedInventoryLabel {
  const name = String(raw.name ?? "").trim();
  const description = typeof raw.description === "string" ? raw.description : "";
  const color =
    typeof raw.color === "string" && raw.color.trim()
      ? raw.color.trim().replace(/^#/u, "").toLowerCase()
      : deterministicHexColor(name);
  return Object.freeze({
    id: raw.id ?? null,
    name,
    color,
    description,
    isDefault: Boolean(raw.default),
    ...classifyInventoryLabelRole(name, description),
  });
}

/** Return true if a CI job name matches deployment/publish/release/migration safety blocks. */
export function isBlockedRerunJobName(jobName: string): boolean {
  return BLOCKED_RERUN_JOB_RE.test(jobName.trim());
}
