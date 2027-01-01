import assert from "node:assert/strict";
import { test } from "node:test";

import {
  extractPrSignalMetadata,
  extractRawItemLabels,
  isTrustedIssueAuthor,
  projectWorkStatusIssueSignal,
} from "./needs-you-extractors.ts";
import {
  classifyHumanGateLabel,
  DEFAULT_HUMAN_GATE_TOKENS,
  extractHumanGateLabels,
  type HumanGateClassification,
  type ItemLabel,
  type NeedsYouProjection,
  type PrSignalMetadata,
  projectNeedsYouSignals,
  type WorkStatusIssueSignal,
} from "./needs-you-signals.ts";

test("classifyHumanGateLabel matches word boundaries without substring false positives", () => {
  assert.ok(DEFAULT_HUMAN_GATE_TOKENS.length > 0);

  const byName: HumanGateClassification = classifyHumanGateLabel({ name: "needs-human" });
  assert.equal(byName.isHumanGate, true);
  assert.equal(byName.matchedIn, "name");

  const byDesc = classifyHumanGateLabel({
    name: "gate:architecture",
    description: "Requires approval from repo maintainer before merge",
  });
  assert.equal(byDesc.isHumanGate, true);
  assert.equal(byDesc.matchedIn, "description");

  for (const label of [
    { name: "do-not-merge" },
    { name: "needs-session" },
    { name: "session-owned" },
    { name: "wayfinding" },
    { name: "break-glass" },
    { name: "area: security" },
    { name: "escalation" },
  ]) {
    assert.equal(
      classifyHumanGateLabel(label).isHumanGate,
      true,
      `expected gate for ${label.name}`,
    );
  }

  for (const benign of [
    { name: "child-issue", description: "Sub-task tracked under parent epic" },
    { name: "blocked", description: "Paused while upstream releases" },
    { name: "enhancement", description: "New feature or request" },
  ]) {
    assert.equal(
      classifyHumanGateLabel(benign).isHumanGate,
      false,
      `unexpected false positive for ${benign.name}`,
    );
  }

  const byExtra = classifyHumanGateLabel({ name: "release-signoff" }, ["release-signoff"]);
  assert.equal(byExtra.isHumanGate, true);

  const labels: readonly ItemLabel[] = [
    { name: "bug" },
    { name: "triage", description: "Awaiting human decision" },
  ];
  assert.deepEqual(extractHumanGateLabels(labels), ["triage"]);
});

test("projectWorkStatusIssueSignal gates body checkpoints on trusted authors", () => {
  const trustedActors = { bots: new Set(["automation-bot"]), humans: new Set(["maintainer"]) };
  assert.equal(
    isTrustedIssueAuthor({ __typename: "User", login: "maintainer" }, trustedActors),
    true,
  );
  assert.equal(
    isTrustedIssueAuthor({ __typename: "User", login: "outsider" }, trustedActors),
    false,
  );

  const body =
    'See PR #42\n<!-- automation-handoff:v1 checkpoint_id="cp-1" branch="feat/issue-9" linked_pr=42 -->';
  const untrusted = projectWorkStatusIssueSignal(
    {
      number: 9,
      title: "External report",
      body,
      author: { __typename: "User", login: "outsider" },
      labels: { nodes: [{ name: "needs-human" }] },
    },
    { trustedActors },
  );
  assert.ok(untrusted);
  assert.equal(untrusted.authorTrusted, false);
  assert.equal(untrusted.handoffCheckpoint, undefined);
  assert.equal(untrusted.linkedPrNumber, undefined);

  const trusted = projectWorkStatusIssueSignal(
    {
      number: 10,
      title: "Maintainer checkpoint",
      body,
      author: { __typename: "User", login: "maintainer" },
      labels: { nodes: [] },
    },
    { trustedActors },
  );
  assert.ok(trusted);
  assert.equal(trusted.authorTrusted, true);
  assert.equal(trusted.handoffCheckpoint?.checkpointId, "cp-1");
  assert.equal(trusted.handoffCheckpoint?.branch, "feat/issue-9");
  assert.equal(trusted.linkedPrNumber, 42);
});

test("projectWorkStatusIssueSignal keeps an issue for its trusted human assignees only", () => {
  const trustedActors = { bots: new Set(["automation-bot"]), humans: new Set(["maintainer"]) };
  const assignedTo = (...logins: string[]) =>
    projectWorkStatusIssueSignal(
      { number: 11, assignees: { nodes: logins.map((login) => ({ login })) } },
      { trustedActors },
    )?.trustedAssignees;

  assert.deepEqual(assignedTo("outsider", "Maintainer"), ["Maintainer"]);
  assert.equal(assignedTo("outsider", "automation-bot"), undefined);
  assert.equal(assignedTo(), undefined);
});

test("extractPrSignalMetadata projects GraphQL and REST labels and direct review requests", () => {
  const fromGql: PrSignalMetadata = extractPrSignalMetadata(17, {
    labels: {
      nodes: [
        { name: "size/M", description: "Medium diff" },
        { name: "review-gate", description: "Awaiting human approval" },
      ],
    },
    reviewRequests: {
      nodes: [
        { requestedReviewer: { __typename: "User", login: "alice" } },
        { requestedReviewer: { __typename: "Team", slug: "platform-owners" } },
      ],
    },
  });
  assert.equal(fromGql.number, 17);
  assert.deepEqual(fromGql.humanGateLabels, ["review-gate"]);
  assert.deepEqual(fromGql.reviewRequestedLogins, ["alice"]);
  assert.deepEqual(fromGql.reviewRequestedTeams, ["platform-owners"]);
  assert.equal(fromGql.hasDirectReviewRequest, true);

  const fromRest = extractPrSignalMetadata(18, undefined, {
    labels: [{ name: "needs-decision" }],
    requested_reviewers: [{ login: "bob" }],
    requested_teams: [{ name: "sec-team" }],
  });
  assert.deepEqual(fromRest.humanGateLabels, ["needs-decision"]);
  assert.deepEqual(fromRest.reviewRequestedLogins, ["bob"]);
  assert.deepEqual(fromRest.reviewRequestedTeams, ["sec-team"]);
  assert.equal(fromRest.hasDirectReviewRequest, true);

  assert.equal(extractRawItemLabels([{ name: "a" }, { name: "A" }]).length, 1);
});

test("projectNeedsYouSignals summarizes actionable PRs and issues, each issue once", () => {
  const issue: WorkStatusIssueSignal = {
    number: 99,
    title: "Confirm rollout plan",
    labels: [{ name: "needs-human" }],
    humanGateLabels: ["needs-human"],
    trustedAssignees: [],
    handoffCheckpoint: { version: "v1", kind: "automation-handoff", phase: "deploy" },
  };
  const assigned: WorkStatusIssueSignal = {
    number: 100,
    title: "Name the release",
    labels: [],
    humanGateLabels: [],
    trustedAssignees: ["carol"],
  };
  const pr: PrSignalMetadata = {
    number: 101,
    labels: [{ name: "hil" }],
    humanGateLabels: ["hil"],
    reviewRequestedLogins: ["carol"],
    reviewRequestedTeams: [],
    hasDirectReviewRequest: true,
  };

  const summary: NeedsYouProjection = projectNeedsYouSignals({
    prSignals: [pr],
    workStatusIssues: [issue, assigned],
  });
  assert.deepEqual(summary.humanGatePrNumbers, [101]);
  assert.deepEqual(summary.directReviewRequestedPrNumbers, [101]);
  assert.deepEqual(summary.humanGateIssueNumbers, [99]);
  assert.deepEqual(summary.checkpointedIssueNumbers, [99]);
  assert.deepEqual(summary.assignedIssueNumbers, [100]);
  assert.equal(summary.totalNeedsYouCount, 3);
});
