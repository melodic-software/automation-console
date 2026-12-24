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

/** Semantic trigger category assigned to a repository workflow. */
export type WorkflowTriggerKind =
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

const DISPATCH_CLASSIFIERS: readonly (readonly [RegExp, WorkflowTriggerKind, string])[] = [
  [/review|unblock/u, "pr-gate", "Runs pull request review, unblock, or merge gates."],
  [
    /check-contract|require-checks|run-checks|(?:^|[-_])ci(?:[-_.]|$)/u,
    "ci",
    "Runs repository CI checks and required status gates.",
  ],
  [/red-main|incident/u, "incident", "Runs incident or red-main recovery diagnostics."],
  [/codeql|scan|security|secret/u, "security", "Runs security, secret, or vulnerability scans."],
  [/release|deploy|publish/u, "release", "Builds, publishes, or deploys release artifacts."],
  [
    /maintenance|drift|telemetry|sync/u,
    "maintenance",
    "Runs scheduled maintenance or telemetry sync.",
  ],
];

function classifyDispatchable(file: string): {
  readonly triggerKind: WorkflowTriggerKind;
  readonly summary: string;
} {
  if (file.includes("merge") && !file.includes("post-merge")) {
    return {
      triggerKind: "pr-gate",
      summary: "Runs pull request review, unblock, or merge gates.",
    };
  }
  const hit = DISPATCH_CLASSIFIERS.find(([re]) => re.test(file));
  if (hit) return { triggerKind: hit[1], summary: hit[2] };
  return {
    triggerKind: "automation",
    summary: "Dispatches an automated workflow on GitHub Actions.",
  };
}

/** Classify workflow dispatchability and semantic trigger kind. */
export function resolveWorkflowClassification(
  wfPath: string,
  fileName: string,
  state: string,
  hasDispatch: boolean,
): {
  readonly dispatchable: boolean;
  readonly triggerKind: WorkflowTriggerKind;
  readonly summary: string;
} {
  const lowerFile = fileName.toLowerCase();
  const lowerPath = wfPath.toLowerCase();
  if (lowerPath.startsWith("dynamic/")) {
    return {
      dispatchable: false,
      triggerKind: "github-managed",
      summary: "GitHub-managed automatic service workflow (cannot be manually dispatched).",
    };
  }
  if (lowerFile.startsWith("_")) {
    return {
      dispatchable: false,
      triggerKind: "reusable",
      summary: "Internal reusable workflow invoked via workflow_call.",
    };
  }
  if (state !== "active") {
    return {
      dispatchable: false,
      triggerKind: "disabled",
      summary: "Workflow is currently disabled in this repository.",
    };
  }
  if (!hasDispatch) {
    return {
      dispatchable: false,
      triggerKind: "other",
      summary: "Workflow does not declare an on.workflow_dispatch trigger.",
    };
  }
  const isWorkflowFile =
    (lowerPath.startsWith(".github/workflows/") || !wfPath.includes("/")) &&
    /\.ya?ml$/u.test(lowerFile);
  if (!isWorkflowFile) {
    return {
      dispatchable: false,
      triggerKind: "other",
      summary: "Non-standard workflow path; manual dispatch unavailable.",
    };
  }
  return { dispatchable: true, ...classifyDispatchable(lowerFile) };
}
