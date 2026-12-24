import {
  resolveWorkflowClassification,
  type WorkflowTriggerKind,
} from "./terminal/inventory-labels.ts";

export {
  classifyInventoryLabelRole,
  type NormalizedInventoryLabel,
  normalizeInventoryLabel,
} from "./terminal/inventory-labels.ts";

/** Parsed input descriptor from a GitHub Actions `on.workflow_dispatch.inputs` block. */
export interface WorkflowDispatchInputSchema {
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
  readonly type: "string" | "boolean" | "choice" | "environment" | "number";
  readonly defaultValue?: string | undefined;
  readonly options?: readonly string[] | undefined;
}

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

const VALID_INPUT_TYPES = new Set(["string", "boolean", "choice", "environment", "number"]);
const BLOCKED_RERUN_JOB_RE =
  /(?<![a-z])(?:re|pre|post)?(?:deploy|deploys|deployed|deploying|deployment|deployments|publish|publishes|published|publishing|publisher|release|releases|released|releasing|releaser|goreleaser|migrate|migrates|migrated|migrating|migration|migrations|terraform|rollout|rollouts|rollback|rollbacks|promote|promotes|promoted|promoting|production|prod|apply|upgrade|upgrades|helm)(?![a-z])/iu;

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

export function unquoteYaml(raw: string): string {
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

export function stripComment(line: string): string {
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

function findBlockEnd(
  lines: readonly string[],
  start: number,
  endIdx: number,
  ind: number,
  allowSeq: boolean,
): number {
  let end = start;
  while (end < endIdx) {
    const next = stripComment(lines[end] ?? "").trimEnd();
    const nt = next.trim();
    if (nt) {
      const nInd = indentOf(next);
      if (nInd < ind || (nInd === ind && (!allowSeq || !nt.startsWith("-")))) break;
    }
    end += 1;
  }
  return end;
}

function findBlock(
  lines: readonly string[],
  keyPattern: RegExp,
  startIdx: number,
  endIdx: number,
  allowSameIndentSeq = false,
): { readonly start: number; readonly end: number } | null {
  for (let i = startIdx; i < endIdx; i += 1) {
    const clean = stripComment(lines[i] ?? "").trimEnd();
    const trimmed = clean.trim();
    if (!trimmed) continue;
    const ind = indentOf(clean);
    if (keyPattern.test(trimmed)) {
      return { start: i + 1, end: findBlockEnd(lines, i + 1, endIdx, ind, allowSameIndentSeq) };
    }
    if (/:\s*[|>][+-]?\d*$/u.test(trimmed)) {
      i = findBlockEnd(lines, i + 1, endIdx, ind, false) - 1;
    }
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

function readBlockScalar(
  lines: readonly string[],
  startIdx: number,
  endIdx: number,
  parentIndent: number,
): { readonly text: string; readonly nextIndex: number } {
  const parts: string[] = [];
  let i = startIdx;
  while (i < endIdx) {
    const raw = lines[i] ?? "";
    if (raw.trim() && indentOf(raw) <= parentIndent) break;
    parts.push(raw.trim());
    i += 1;
  }
  return { text: parts.filter(Boolean).join(" "), nextIndex: i - 1 };
}

function parseInputKvLine(
  acc: MutableInput,
  lines: readonly string[],
  i: number,
  end: number,
  clean: string,
): { readonly readingOptions: boolean; readonly nextIndex: number } {
  const kv = /^([a-z0-9_-]+)\s*:\s*(.*)$/iu.exec(clean.trim());
  if (!kv?.[1]) return { readingOptions: false, nextIndex: i };
  const prop = kv[1].toLowerCase();
  const rawVal = (kv[2] ?? "").trim();
  if (/^[|>][+-]?\d*$/u.test(rawVal)) {
    const scalar = readBlockScalar(lines, i + 1, end, indentOf(clean));
    if (prop === "description") acc.description = scalar.text;
    return { readingOptions: false, nextIndex: scalar.nextIndex };
  }
  return { readingOptions: applyProp(acc, prop, rawVal), nextIndex: i };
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
    const step = parseInputKvLine(acc, lines, i, end, clean);
    readingOptions = step.readingOptions;
    i = step.nextIndex;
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

function blockContainsWorkflowDispatch(
  lines: readonly string[],
  start: number,
  end: number,
): boolean {
  for (let j = start; j < end; j += 1) {
    const t = stripComment(lines[j] ?? "").trim();
    if (
      /^(?:-\s+)?(?:"workflow_dispatch"|'workflow_dispatch'|workflow_dispatch)(?:\s*:|$)/u.test(t)
    ) {
      return true;
    }
  }
  return false;
}

/** Return true if a workflow YAML document declares an `on.workflow_dispatch` trigger. */
export function hasWorkflowDispatchTrigger(yamlText: string): boolean {
  const lines = yamlText.split(/\r?\n/u);
  const block = findBlock(lines, /^(?:"on"|'on'|on)\s*:/u, 0, lines.length, true);
  if (!block) return false;
  const headerLine = stripComment(lines[block.start - 1] ?? "").trim();
  const inline = /^(?:"on"|'on'|on)\s*:\s*(.*)$/u.exec(headerLine)?.[1]?.trim() ?? "";
  if (inline) return /\bworkflow_dispatch\b/u.test(inline);
  return blockContainsWorkflowDispatch(lines, block.start, block.end);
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
  readonly yaml?: string | undefined;
  readonly hasWorkflowDispatch?: boolean | undefined;
  readonly inputs?: readonly WorkflowDispatchInputSchema[];
}): NormalizedInventoryWorkflow {
  const wfPath = String(raw.path ?? "");
  const fileName = String(raw.fileName ?? "").trim() || wfPath.split("/").at(-1) || wfPath;
  const name = String(raw.name ?? fileName);
  const state = String(raw.state ?? "active");
  const hasYaml = typeof raw.yaml === "string";
  const hasDispatch =
    raw.hasWorkflowDispatch ?? (hasYaml ? hasWorkflowDispatchTrigger(raw.yaml ?? "") : true);
  const { dispatchable, triggerKind, summary } = resolveWorkflowClassification(
    wfPath,
    fileName,
    state,
    hasDispatch,
  );
  const inputs = raw.inputs ?? (hasYaml ? parseWorkflowDispatchInputs(raw.yaml ?? "") : []);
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
    inputs: Object.freeze(inputs),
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

/** Return true if a CI job name matches deployment/publish/release/migration safety blocks. */
export function isBlockedRerunJobName(jobName: string): boolean {
  const spaced = jobName
    .trim()
    .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")
    .replace(/([a-z])([A-Z])/gu, "$1 $2")
    .replace(/([A-Za-z])(\d)/gu, "$1 $2")
    .replace(/(\d)([A-Za-z])/gu, "$1 $2");
  return BLOCKED_RERUN_JOB_RE.test(spaced);
}
