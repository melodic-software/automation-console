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

test("set-field through gh runs without a shell, sends the resolved IDs, and returns the event", async () => {
  const calls: { file: string; args: readonly string[]; options: unknown }[] = [];
  const replies = [lookupData([null, READY_FIELD]), UPDATED];
  const { status, payload } = await setField({
    execFileImpl: async (file, args, options) => {
      calls.push({ file, args, options });
      return { stdout: JSON.stringify({ data: replies.shift() }) };
    },
  });
  assert.equal(status, 200);
  assert.deepEqual(payload, {
    schemaVersion: 1,
    ok: true,
    repository: "acme/app",
    targetKind: "issue",
    targetNumber: 42,
    action: "set-field",
    field: "Work status",
    value: "agent-ready",
    event: { id: "published" },
  });
  assert.deepEqual(
    calls.map(({ file, options }) => [file, options]),
    Array.from({ length: 2 }, () => ["gh", { shell: false, timeout: 15_000 }]),
  );
  for (const id of ["issueId=I_1", "fieldId=F_1", "optionId=O_1"]) {
    assert.ok(calls[1]?.args.includes(id), id);
  }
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

test("set-field through gh reports every GraphQL error", async () => {
  const { status, payload } = await setField({
    execFileImpl: async () => ({
      stdout: '{"errors":[{"message":" no access "},{"message":"x"}]}',
    }),
  });
  assert.equal(status, 502);
  assert.equal(payload.error, "gh issue field update failed: GitHub GraphQL error: no access; x");
});

test("set-field through gh names an answer without data as the cause", async () => {
  for (const stdout of ['{"status":"ok"}', '{"data":null}', "[]", ""]) {
    const { status, payload } = await setField({ execFileImpl: async () => ({ stdout }) });
    assert.equal(status, 502);
    assert.match(
      String(payload.error),
      stdout
        ? /^gh issue field update failed: GitHub GraphQL answer has no data object\. Fix: set GH_HOST /u
        : /is not valid JSON\. Fix: /u,
    );
  }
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
