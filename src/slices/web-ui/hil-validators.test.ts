import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import { resolveWorkflowClassification } from "../../shared/taxonomy-resolver.ts";
import {
  ALLOWED_HIL_WORKFLOWS,
  buildDispatchLifecycleEvent,
  buildSignalLifecycleEvent,
  resolveWorkflowsForRepo,
} from "./hil-validators.ts";

const shared = { repository: "o/r", nowIso: "2026-12-23T00:00:00Z" };

for (const [name, path, read] of [
  [
    "a dispatch event",
    "/o/r/actions",
    (webBaseUrl: string) =>
      buildDispatchLifecycleEvent({
        ...shared,
        workflow: "w.yml",
        ref: "main",
        inputs: {},
        webBaseUrl,
      }),
  ],
  [
    "a signal event",
    "/o/r/issues/1",
    (webBaseUrl: string) =>
      buildSignalLifecycleEvent({
        ...shared,
        targetKind: "issue",
        targetNumber: 1,
        action: "add-label",
        label: "needs-research",
        webBaseUrl,
      }),
  ],
] as const) {
  test(`${name} drops the slashes at the end of the web address in linear time`, () => {
    assert.equal(read("https://example.test///").workItemRef?.url, `https://example.test${path}`);

    const longUrl = `https://example.test${"/".repeat(100_000)}a`;
    const started = performance.now();
    assert.equal(read(longUrl).workItemRef?.url, `${longUrl}${path}`);
    const elapsedMs = performance.now() - started;
    assert.ok(elapsedMs < 1000, `took ${elapsedMs.toFixed(0)} ms`);
  });
}

const BUILT_IN_WORKFLOWS: readonly string[] = ALLOWED_HIL_WORKFLOWS;
const { functions } = DEFAULT_ORG_REGISTRY.vocabulary;
const DISPATCHABLE_VOCABULARY_NAMES = [
  "automerge",
  "check-managed-files",
  "check-spelling",
  "label",
  "lint-dockerfile",
  "merge",
  "prototype-issue",
  "rate-merge-risk",
  "reenter",
  "require-checks",
  "resolve-issue",
  "respond-mention",
  "review",
  "review-security",
  "run-checks",
  "scan-dependencies",
  "test-platforms",
  "triage",
  "unblock",
];

function isDispatchable(stem: string, state = "active"): boolean {
  const fileName = `${stem}.yml`;
  const workflow = { path: `.github/workflows/${fileName}`, fileName, stem, name: stem, state };
  return resolveWorkflowsForRepo("o/r", undefined, [
    {
      repository: "o/r",
      hasAutomationConfig: true,
      configValid: true,
      configError: null,
      enabledStages: [],
      disabledStages: [],
      discoveredWorkflows: [workflow],
      conwipEnabled: false,
      conwipLowWater: 1,
      conwipHighWater: 1,
      defaultAdapter: "claude",
      configuredReviewers: [],
      executionMode: "auto",
    },
  ]).includes(fileName);
}

for (const callerPrefix of ["", "on-"]) {
  for (const [accepted, stems] of [
    [
      true,
      [
        ...DISPATCHABLE_VOCABULARY_NAMES,
        "ci",
        "intake-anything",
        "pr-anything",
        "security-review",
        "work-anything",
      ],
    ],
    [
      false,
      [
        "deploy",
        "maintenance-scan-secrets",
        "post-merge-verify",
        "pr-audit-workflows",
        "pr-bump-versions",
        "pr-run-evals",
        "recover-red-main",
        "release-tag",
        "rotate-secrets",
        "run-mutation-tests",
      ],
    ],
  ] as const) {
    test(`workflows named "${callerPrefix}<name>" are ${accepted ? "" : "not "}dispatchable: ${stems.join(", ")}`, () => {
      for (const stem of stems) {
        assert.equal(isDispatchable(`${callerPrefix}${stem}`), accepted, stem);
      }
    });
  }

  test(`the synced vocabulary adds no dispatchable "${callerPrefix}<name>" beyond the pinned names`, () => {
    const added = Object.values(functions)
      .flat()
      .map(({ name }) => name)
      .filter((name) => !DISPATCHABLE_VOCABULARY_NAMES.includes(name))
      .filter((name) => !BUILT_IN_WORKFLOWS.includes(`${name}.yml`));
    assert.ok(added.includes("check-contract"));
    assert.deepEqual(
      added.filter((name) => isDispatchable(`${callerPrefix}${name}`)),
      [],
    );
  });
}

test("a discovered workflow that is not active is not dispatchable", () => {
  assert.equal(isDispatchable("pr-anything", "disabled_manually"), false);
});

test("a pull request function that a later sync adds is classified but not dispatchable", (t) => {
  const pr = functions.pr ?? [];
  Object.assign(functions, { pr: [...pr, { name: "added-later" }] });
  t.after(() => Object.assign(functions, { pr }));

  assert.equal(
    resolveWorkflowClassification({ stem: "added-later" })?.lifecycleStage,
    "pr-pipeline",
  );
  assert.equal(isDispatchable("added-later"), false);
  assert.equal(isDispatchable("on-added-later"), false);
});

test("buildDispatchLifecycleEvent trims whitespace-only work-item-id and falls back to repository", () => {
  const ev = buildDispatchLifecycleEvent({
    ...shared,
    workflow: "w.yml",
    ref: "main",
    inputs: { "work-item-id": "   " },
  });
  assert.equal(ev.workItemRef?.id, shared.repository);
});
