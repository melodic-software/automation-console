import assert from "node:assert/strict";
import { test } from "node:test";

import { startDashboardServer } from "./dashboard-server.ts";
import type { HilExecFileImpl } from "./hil-validators.ts";
import { fetchGitHubEntityViaGh } from "./terminal/github-entity-fetch.ts";
import { emptySnapshot } from "./test-server.ts";

const REPOSITORY = "acme/demo";
const AUTOMATION = { login: "github-actions[bot]", id: 41898282 };
const LANES = { login: "melodic-automation-lanes[bot]", id: 337595936 };
const PAGES = { login: "cloudflare-workers-and-pages[bot]" };
const HUMAN = { login: "maintainer", type: "User" };
const EARLY = "2026-12-20T01:00:00Z";
const LATE = "2026-12-21T02:00:00Z";
const NATIVE = "https://native.demo.pages.dev/";
const HISTORICAL = "https://older.demo.pages.dev/";
const TUNNEL = "https://legacy.trycloudflare.com/";
const LOCAL = "http://127.0.0.1:4173/demo";
const VIEW = { number: 42, title: "Inspect this change", body: "", labels: [] };
const PR_ENDPOINT = "/repos/acme/demo/pulls/42/artifacts?commit_oid=all&per_page=100";
const ISSUE_ENDPOINT = "/repos/acme/demo/issues/42/artifacts?per_page=100";

function marker(url = NATIVE, sha = "abc1234") {
  return `<!-- automation-preview:v1 provider=web url=${url} sha=${sha} label=Build visibility=shared -->`;
}

function reply(value: unknown) {
  return { stdout: JSON.stringify(value) };
}

function attachment(body = marker()) {
  return { body, creator: AUTOMATION, updated_by_actor: null, created_at: EARLY };
}

function fetchWithArtifacts(artifacts: readonly unknown[]) {
  return fetchGitHubEntityViaGh("pull_request", REPOSITORY, 42, async (_, args) =>
    reply(args[1] === PR_ENDPOINT ? artifacts : VIEW),
  );
}

for (const [kind, endpoint] of [
  ["pull_request", PR_ENDPOINT],
  ["issue", ISSUE_ENDPOINT],
] as const) {
  test(`${kind} starts the bounded attachment GET alongside the pending view`, async () => {
    const view = Promise.withResolvers<ReturnType<typeof reply>>();
    const calls: string[][] = [];
    const request = fetchGitHubEntityViaGh(kind, REPOSITORY, 42, async (file, args, options) => {
      calls.push([file, ...args]);
      if (args[1] === "view") return view.promise;
      if (args[1] === "graphql") return reply({});
      assert.equal(options.shell, false);
      assert.ok(options.timeout && options.timeout > 0);
      return reply([attachment()]);
    });
    const started = calls.filter(([, command, path]) => command === "api" && path !== "graphql");
    view.resolve(reply(VIEW));
    const entity = await request;
    assert.deepEqual(started, [["gh", "api", endpoint]]);
    assert.equal(calls.length, kind === "issue" ? 3 : 2);
    assert.equal(entity.previews?.[0]?.url, NATIVE);
    assert.equal(entity.activity, undefined);
    assert.equal(entity.previewUrls, undefined);
  });
}

test("PR artifacts from different commits survive in newest update order", async () => {
  const entity = await fetchWithArtifacts([
    { ...attachment(marker(HISTORICAL, "2222222")), commit_oid: "2".repeat(40) },
    { ...attachment(marker(NATIVE, "3333333")), commit_oid: "3".repeat(40) },
    { ...attachment(marker(NATIVE, "1111111")), commit_oid: "1".repeat(40), updated_at: LATE },
  ]);
  assert.deepEqual(entity.previews?.map((preview) => preview.sha).sort(), [
    "1111111",
    "2222222",
    "3333333",
  ]);
  assert.equal(entity.previews?.[0]?.sha, "1111111");
  assert.equal(entity.previews?.[0]?.createdAt, EARLY);
});

for (const [scenario, provenance, trusted] of [
  ["bot with explicit null updater", { creator: AUTOMATION, updated_by_actor: null }, true],
  ["bot updated by another bot", { creator: LANES, updated_by_actor: AUTOMATION }, true],
  ["login-only bot", { creator: { login: LANES.login }, updated_by_actor: PAGES }, true],
  ["camel-case bot updater", { creator: PAGES, updatedByActor: LANES }, true],
  ["human REST editor", { creator: AUTOMATION, updated_by_actor: HUMAN }, false],
  ["human camel-case editor", { creator: AUTOMATION, updatedByActor: HUMAN }, false],
  ["human creator with bot editor", { creator: HUMAN, updated_by_actor: LANES }, false],
  ["human creator without edits", { creator: HUMAN, updated_by_actor: null }, false],
  ["missing creator", { updated_by_actor: null }, false],
  ["missing updater field", { creator: AUTOMATION }, false],
  ["malformed editor", { creator: AUTOMATION, updated_by_actor: {} }, false],
  ["bare login", { creator: { login: "github-actions" }, updated_by_actor: null }, false],
  [
    "contradictory actor type",
    { creator: { ...LANES, type: "User" }, updated_by_actor: null },
    false,
  ],
  ["invalid ID", { creator: { ...PAGES, id: -1 }, updated_by_actor: null }, false],
  ["pinned Cloudflare bot", { creator: { ...PAGES, id: 73139402 }, updated_by_actor: null }, true],
  ["wrong Cloudflare ID", { creator: { ...PAGES, id: 999 }, updated_by_actor: null }, false],
  [
    "unregistered Cloudflare login",
    { creator: { login: "cloudflare-pages[bot]", id: 999 }, updated_by_actor: null },
    false,
  ],
  ["unknown bot", { creator: { login: "other[bot]" }, updated_by_actor: null }, false],
  [
    "mismatched creator ID",
    { creator: { ...LANES, id: AUTOMATION.id }, updated_by_actor: null },
    false,
  ],
  [
    "mismatched editor ID",
    { creator: LANES, updated_by_actor: { ...AUTOMATION, id: LANES.id } },
    false,
  ],
  [
    "conflicting editor fields",
    { creator: LANES, updated_by_actor: HUMAN, updatedByActor: PAGES },
    false,
  ],
  [
    "null cannot mask an editor",
    { creator: LANES, updated_by_actor: null, updatedByActor: HUMAN },
    false,
  ],
] as const) {
  test(`attachment trust checks both actors for ${scenario}`, async () => {
    const entity = await fetchWithArtifacts([
      { ...provenance, body: marker(), trusted: true, authorAssociation: "OWNER" },
    ]);
    const preview = entity.previews?.[0];
    assert.equal(preview?.trusted, trusted);
    assert.equal(preview.label, trusted ? "Build" : undefined);
    assert.equal(preview.visibility, trusted ? "shared" : undefined);
    assert.equal(entity.previewUrls, undefined);
  });
}

test("only valid markers in attachment bodies reach the inspector", async () => {
  const entity = await fetchWithArtifacts([
    null,
    5,
    { ...attachment(), body: {}, description: marker() },
    attachment(`${LOCAL} ${TUNNEL} ${NATIVE}`),
    attachment(marker("https://attacker.invalid/")),
    attachment(marker("https://user@spoof.pages.dev/")),
    attachment(marker(NATIVE, "not-a-commit")),
    attachment(`Deployment\n${marker(HISTORICAL)}\n${marker()}`),
  ]);
  assert.deepEqual(
    entity.previews?.map((preview) => preview.url),
    [NATIVE, HISTORICAL],
  );
  assert.equal(entity.previewUrls, undefined);
});

const HISTORY = {
  author: { login: "github-actions" },
  body: `${marker(HISTORICAL)}\n${TUNNEL} ${LOCAL}`,
  createdAt: LATE,
};
const VIEW_WITH_HISTORY = { ...VIEW, comments: [HISTORY] };
const GRAPHQL_HISTORY = {
  data: {
    repository: {
      pullRequest: {
        comments: { nodes: [{ ...HISTORY, author: { ...HISTORY.author, __typename: "Bot" } }] },
      },
    },
  },
};

function inspectWithHistory(readAttachments: HilExecFileImpl) {
  return fetchGitHubEntityViaGh("pull_request", REPOSITORY, 42, async (file, args, options) => {
    if (args[1] === "view") return reply(VIEW_WITH_HISTORY);
    if (args[1] === "graphql") return reply(GRAPHQL_HISTORY);
    return readAttachments(file, args, options);
  });
}

test("trusted attachments precede newer comments and preserve historical fallback slots", async () => {
  const entity = await inspectWithHistory(async () => reply([attachment()]));
  assert.deepEqual(
    entity.previews?.map((item) => item.url),
    [NATIVE, HISTORICAL],
  );
  assert.equal(entity.previews?.[0]?.author, AUTOMATION.login);
  assert.deepEqual(entity.previewUrls, {
    hosted: HISTORICAL,
    hostedTrusted: true,
    tunnel: TUNNEL,
    tunnelTrusted: true,
    local: LOCAL,
    localTrusted: true,
  });
});

test("a trusted attachment supersedes a comment for the same preview URL", async () => {
  const entity = await inspectWithHistory(async () =>
    reply([attachment(marker(HISTORICAL, "deca123")), attachment(marker(HISTORICAL, "deca123"))]),
  );
  assert.deepEqual(
    entity.previews?.map((item) => item.sha),
    ["deca123"],
  );
});

test("an edited attachment cannot mask a trusted plain tunnel link", async () => {
  const entity = await inspectWithHistory(async () =>
    reply([{ ...attachment(marker(TUNNEL)), updated_by_actor: HUMAN }]),
  );
  assert.deepEqual(
    entity.previews?.map((item) => item.url),
    [HISTORICAL],
  );
  assert.equal(entity.previewUrls?.tunnel, TUNNEL);
  assert.equal(entity.previewUrls?.tunnelTrusted, true);
});

test("an edited attachment cannot displace a trusted comment or supply its metadata", async () => {
  const entity = await inspectWithHistory(async () =>
    reply([
      { ...attachment(marker(HISTORICAL, "bad1234")), updated_by_actor: HUMAN },
      { ...attachment(), updated_by_actor: HUMAN },
    ]),
  );
  assert.deepEqual(
    entity.previews?.map(({ url, sha, trusted }) => ({ url, sha, trusted })),
    [
      { url: HISTORICAL, sha: "abc1234", trusted: true },
      { url: NATIVE, sha: "abc1234", trusted: false },
    ],
  );
});

const failures: Record<string, HilExecFileImpl> = {
  "HTTP 404": async () => {
    throw new Error("HTTP 404");
  },
  "HTTP 403": async () => {
    throw new Error("HTTP 403");
  },
  timeout: async () => {
    throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
  },
  "non-array": async () => reply({ artifacts: [attachment()] }),
  "malformed JSON": async () => ({ stdout: "[" }),
  "empty reply": async () => undefined,
  "synchronous mock failure": () => {
    throw new Error("unexpected call");
  },
};
for (const [scenario, read] of Object.entries(failures)) {
  test(`attachment ${scenario} preserves the entity and comment previews`, async () => {
    const paths: string[] = [];
    const entity = await inspectWithHistory((file, args, options) => {
      paths.push(args[1] ?? "");
      return read(file, args, options);
    });
    assert.deepEqual(paths, [PR_ENDPOINT]);
    assert.equal(entity.title, VIEW.title);
    assert.equal(entity.previews?.length, 1);
    assert.equal(entity.previews?.[0]?.url, HISTORICAL);
    assert.equal(entity.previews?.[0]?.trusted, true);
    assert.equal(entity.previewUrls?.local, LOCAL);
    assert.equal(entity.previewUrls?.tunnel, TUNNEL);
  });
}

test("a single-response executor still supplies the required view", async () => {
  const replies = [reply(VIEW)];
  const entity = await fetchGitHubEntityViaGh("pull_request", REPOSITORY, 42, () => {
    const response = replies.shift();
    if (!response) throw new Error("no more responses");
    return Promise.resolve(response);
  });
  assert.equal(entity.title, VIEW.title);
  assert.equal(entity.previews, undefined);
});

test("the entity route reads attachments only for an authorized inspection", async (t) => {
  const calls: string[] = [];
  const server = await startDashboardServer({
    getSnapshot: () => emptySnapshot(EARLY),
    hil: {
      allowedRepositories: [REPOSITORY],
      execFileImpl: async (_, args) => {
        calls.push(args[1] ?? "");
        return reply(args[1] === ISSUE_ENDPOINT ? [attachment()] : VIEW);
      },
    },
  });
  t.after(() => server.close());
  const inspect = (repo: string) =>
    fetch(`${server.url}/api/entity/issue?repo=${encodeURIComponent(repo)}&number=42`);
  assert.equal((await inspect("other/demo")).status, 403);
  assert.deepEqual(calls, []);
  const response = await inspect(REPOSITORY);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.entity.previews[0].url, NATIVE);
  assert.equal(payload.entity.previews[0].trusted, true);
  assert.equal(calls.filter((path) => path === ISSUE_ENDPOINT).length, 1);
});
