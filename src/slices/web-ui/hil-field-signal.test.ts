import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

import { createCredentialRouter, createGitHubInstanceTransport } from "../daemon/index.ts";
import { handleSetFieldSignal } from "./hil-field-signal.ts";
import { createTransportHilMutationClient } from "./hil-github-client.ts";
import { SET_FIELD_MUTATION } from "./hil-github-field-helpers.ts";
import type { HilRouteOptions } from "./hil-validators.ts";
import introspection from "./set-issue-field-input.schema.json" with { type: "json" };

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

interface TypeRef {
  readonly kind: string;
  readonly name: string | null;
  readonly ofType?: TypeRef | null;
}

function schemaProblems(type: TypeRef, value: unknown, at: string): string[] {
  if (type.kind === "NON_NULL" && type.ofType) {
    if (value === undefined) return [`${at} is missing`];
    if (typeof value === "string" && !value.endsWith("!")) return [`${at} may be null`];
    return schemaProblems(type.ofType, value, at);
  }
  if (value === undefined) return [];
  if (type.kind === "LIST" && type.ofType) {
    const { ofType } = type;
    if (!Array.isArray(value)) return [`${at} is not a list`];
    return value.flatMap((item, index) => schemaProblems(ofType, item, `${at}[${index}]`));
  }
  if (type.kind !== "INPUT_OBJECT") {
    const declared = String(value).replace(/!$/u, "");
    return declared === type.name ? [] : [`${at} is ${declared} and not ${type.name}`];
  }
  const fields = Object.values(introspection.answer.data).find(
    ({ name }) => name === type.name,
  )?.inputFields;
  assert.ok(fields, `${type.name} is not in the schema excerpt`);
  const sent = new Map(Object.entries(value as Record<string, unknown>));
  const known = new Set(fields.map(({ name }) => name));
  return [
    ...[...sent.keys()].filter((key) => !known.has(key)).map((key) => `${at}.${key} is unknown`),
    ...fields.flatMap((f) => schemaProblems(f.type, sent.get(f.name), `${at}.${f.name}`)),
  ];
}

function readInput(mutation: string, variables: Readonly<Record<string, unknown>>): unknown {
  const literal = /input:\s*(\{[\s\S]*\})\s*\)/u.exec(mutation)?.[1] ?? "";
  return JSON.parse(
    literal
      .replace(/(\w+):/gu, '"$1":')
      .replace(/\$(\w+)/gu, (_match, name: string) => JSON.stringify(variables[name]))
      .replace(/(["\]}])\s+(?=")/gu, "$1,"),
  );
}

function mutationProblems(mutation: string): string[] {
  const declarations = mutation.matchAll(/\$(\w+):\s*([\w![\]]+)/gu);
  const types = Object.fromEntries([...declarations].map(([, name, type]) => [name, type]));
  const inputType = { kind: "INPUT_OBJECT", name: "SetIssueFieldValueInput" };
  return schemaProblems(inputType, readInput(mutation, types), "input");
}

test("set-field sends the input that GitHub's schema asks for through gh and the transport", async () => {
  const sent: { mutation: string; input: unknown }[] = [];
  const answer = (query: string, variables: Readonly<Record<string, unknown>>) => {
    if (!query.startsWith("mutation")) return lookupData([READY_FIELD]);
    sent.push({ mutation: query, input: readInput(query, variables) });
    return UPDATED;
  };
  await setField({
    execFileImpl: async (_file, args) => {
      const pairs = args.filter((arg) => arg.includes("=")).map((arg) => arg.split(/=(.*)/su));
      const { query = "", ...variables } = Object.fromEntries(pairs) as Record<string, string>;
      return { stdout: JSON.stringify({ data: answer(query, variables) }) };
    },
  });
  await setField({
    mutationClient: createTransportHilMutationClient({
      requestJson: async () => {
        throw new Error("unexpected REST call");
      },
      postGraphql: async (query, variables) => answer(query, variables),
    }),
  });
  assert.equal(sent.length, 2);
  for (const { mutation, input } of sent) {
    assert.deepEqual(mutationProblems(mutation), []);
    assert.deepEqual(input, {
      issueId: "I_1",
      issueFields: [{ fieldId: "F_1", singleSelectOptionId: "O_1" }],
    });
  }
});

test("the schema check refuses a variable with another type than the schema has", () => {
  const optionAt = "input.issueFields[0].singleSelectOptionId";
  assert.deepEqual(
    mutationProblems(SET_FIELD_MUTATION.replace("$optionId: ID!", "$optionId: String!")),
    [`${optionAt} is String and not ID`],
  );
  assert.deepEqual(mutationProblems(SET_FIELD_MUTATION.replace("$issueId: ID!", "$issueId: ID")), [
    "input.issueId may be null",
  ]);
});

const REFUSED = { data: { setIssueFieldValue: null }, errors: [{ message: "field is locked" }] };

test("set-field shows the reason when GitHub refuses the update through the transport", async () => {
  const replies = [{ data: lookupData([READY_FIELD]) }, REFUSED];
  const transport = createGitHubInstanceTransport({
    credentials: createCredentialRouter({ defaultToken: { token: "tok", source: "explicit" } }),
    fetchImpl: async () => Response.json(replies.shift()),
  });
  const { status, payload } = await setField({
    mutationClient: createTransportHilMutationClient(transport),
  });
  assert.equal(status, 502);
  assert.equal(
    payload.error,
    "gh issue field update failed: GitHub GraphQL error: field is locked",
  );
});

function useEmptyPath(t: TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-fake-gh-"));
  const previous = process.env.PATH;
  process.env.PATH = dir;
  t.after(() => {
    process.env.PATH = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("set-field says plainly that gh was not found", async (t) => {
  useEmptyPath(t);
  const { status, payload } = await setField({});
  assert.equal(status, 502);
  assert.equal(
    payload.error,
    "gh issue field update failed: gh was not found. Fix: install the GitHub CLI and start the console with its folder in PATH. Not a fix: sending the same request again",
  );
});

test("set-field shows the reason and not the command when gh exits with a GraphQL error", async (t) => {
  const script = `const refused = process.argv.some((arg) => arg.startsWith("query=mutation"));
console.log(refused ? ${JSON.stringify(JSON.stringify(REFUSED))} : ${JSON.stringify(JSON.stringify({ data: lookupData([READY_FIELD]) }))});
if (refused) console.error("gh: field is locked");
process.exitCode = refused ? 1 : 0;`;
  writeFileSync(path.join(useEmptyPath(t), "gh"), `#!${process.execPath}\n${script}`, {
    mode: 0o755,
  });
  const { status, payload } = await setField({});
  assert.equal(status, 502);
  assert.equal(
    payload.error,
    "gh issue field update failed: gh api graphql (set field of acme/app#42) failed (code 1): gh: field is locked",
  );
});
