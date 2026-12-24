import assert from "node:assert/strict";
import { test } from "node:test";

import { handleSetFieldSignal } from "./hil-field-signal.ts";
import { createTransportHilMutationClient } from "./hil-github-client.ts";
import type { HilRouteOptions } from "./hil-validators.ts";

const READY_FIELD = {
  id: "F_1",
  name: " work STATUS ",
  options: [{ id: "O_1", name: "Agent-Ready" }],
};
const UPDATED = { setIssueFieldValue: { issue: { id: "I_1" } } };

function lookupData(nodes: readonly unknown[], issue: unknown = { id: "I_1" }) {
  return { repository: { issue, issueFields: { nodes } } };
}

async function setField(hil: HilRouteOptions) {
  const responses: { status: number; payload: Record<string, unknown> }[] = [];
  await handleSetFieldSignal(
    {
      hil: { nowIso: () => "2026-04-10T00:00:00.000Z", ...hil },
      sseHub: { publishEvent: () => ({ data: { id: "published" } }) },
      sendJson: (status, payload) => responses.push({ status, payload }),
    },
    {
      repository: "acme/app",
      targetKind: "issue",
      targetNumber: 42,
      field: "Work status",
      value: "agent-ready",
    },
  );
  assert.equal(responses.length, 1);
  return { status: responses[0]?.status, payload: responses[0]?.payload ?? {} };
}

async function errorsFor(lookup: unknown, mutation: unknown) {
  const ghReplies = [lookup, mutation];
  const viaGh = await setField({
    execFileImpl: async () => ({ stdout: JSON.stringify({ data: ghReplies.shift() }) }),
  });
  const transportReplies = [lookup, mutation];
  const viaTransport = await setField({
    mutationClient: createTransportHilMutationClient({
      requestJson: async () => {
        throw new Error("unexpected REST call");
      },
      postGraphql: async <T>() => transportReplies.shift() as T,
    }),
  });
  assert.equal(viaGh.status, 502);
  assert.equal(viaGh.payload.code, "UPSTREAM_FAILED");
  assert.equal(viaTransport.status, 502);
  return [viaGh.payload.error, viaTransport.payload.error];
}

test("set-field through gh sends the lookup then the mutation and returns the ordered envelope", async () => {
  const calls: { file: string; args: readonly string[]; options: unknown }[] = [];
  const replies = [lookupData([null, READY_FIELD]), UPDATED];
  const { status, payload } = await setField({
    execFileImpl: async (file, args, options) => {
      calls.push({ file, args, options });
      return { stdout: JSON.stringify({ data: replies.shift() }) };
    },
  });
  assert.equal(status, 200);
  assert.equal(
    JSON.stringify(payload),
    '{"schemaVersion":1,"ok":true,"repository":"acme/app","targetKind":"issue","targetNumber":42,"action":"set-field","field":"Work status","value":"agent-ready","event":{"id":"published"}}',
  );
  assert.equal(calls.length, 2);
  const [lookup, mutation] = calls;
  assert.equal(lookup?.file, "gh");
  assert.deepEqual(lookup?.options, { shell: false, timeout: 15_000 });
  assert.match(lookup?.args[3] ?? "", /^query=query\(\$owner: String!.*issueFields\(first: 25\)/su);
  assert.equal(
    lookup?.args.toSpliced(3, 1).join(" "),
    "api graphql -f -f owner=acme -f repo=app -F number=42",
  );
  assert.match(mutation?.args[3] ?? "", /^query=mutation\(\$issueId: ID!.*setIssueFieldValue/su);
  assert.equal(
    mutation?.args.toSpliced(3, 1).join(" "),
    "api graphql -f -f issueId=I_1 -f fieldId=F_1 -f optionId=O_1",
  );
});

test("set-field reports the same lookup and update failures through gh and the transport", async () => {
  const both = (detail: string) => {
    const message = `gh issue field update failed: ${detail}`;
    return [message, message];
  };
  assert.deepEqual(
    await errorsFor(lookupData([], null), UPDATED),
    both("Could not resolve GitHub issue node ID for issue field update"),
  );
  assert.deepEqual(
    await errorsFor(lookupData([{ ...READY_FIELD, name: "Other" }]), UPDATED),
    both('Repository does not define single-select issue field "Work status"'),
  );
  assert.deepEqual(
    await errorsFor(lookupData([{ ...READY_FIELD, options: null }]), UPDATED),
    both('Issue field "Work status" does not define option "agent-ready"'),
  );
  assert.deepEqual(
    await errorsFor(lookupData([READY_FIELD]), { setIssueFieldValue: { issue: { id: " " } } }),
    both("GitHub issue field update did not return an updated issue ID"),
  );
});

test("set-field through gh reports the first GraphQL error", async () => {
  const { status, payload } = await setField({
    execFileImpl: async () => ({
      stdout: '{"errors":[{"message":" no access "},{"message":"x"}]}',
    }),
  });
  assert.equal(status, 502);
  assert.equal(payload.error, "gh issue field update failed: no access");
});

test("set-field through gh never quotes output that is not JSON", async () => {
  const { status, payload } = await setField({
    execFileImpl: async () => ({ stdout: "zq81-private-output" }),
  });
  assert.equal(status, 502);
  const message = String(payload.error);
  assert.match(
    message,
    /^gh issue field update failed: .+ is not valid JSON\. Fix: .+ Not a fix: /u,
  );
  assert.doesNotMatch(message, /zq81/u);
});
