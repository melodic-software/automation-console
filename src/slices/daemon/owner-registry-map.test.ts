import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import { TRUSTED_ACTORS_PATH, VOCABULARY_PATH } from "../../shared/registry-file-paths.ts";
import { createGitHubEtagClient } from "./github-etag-client.ts";
import { createMonitorDaemon } from "./monitor-daemon.ts";
import { createOwnerRegistryProviderMap } from "./org-registry-provider.ts";

function encodeJson(value: unknown): string {
  return JSON.stringify({
    encoding: "base64",
    content: Buffer.from(JSON.stringify(value), "utf8").toString("base64"),
  });
}

test("createOwnerRegistryProviderMap keys providers by owner and skips standards lookup for User repos", async () => {
  const requestedUrls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes("/repos/org-a/standards/contents/components/trusted-actors/")) {
      return new Response(encodeJson({ bots: ["org-a-bot"] }), { status: 200 });
    }
    if (url.includes("/repos/org-b/custom-reg/contents/components/trusted-actors/")) {
      return new Response(encodeJson({ bots: ["org-b-bot"] }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };

  const client = createGitHubEtagClient({ fetchImpl, token: "tok" });
  const regMap = createOwnerRegistryProviderMap({
    client,
    registryReposByOwner: { "org-b": "org-b/custom-reg" },
  });

  await regMap.loadForTargets(
    [
      { owner: "org-a", repo: "svc", ownerType: "Organization" },
      { owner: "org-b", repo: "api", ownerType: "Organization" },
      { owner: "alice", repo: "dotfiles", ownerType: "User" },
      { owner: "org-missing", repo: "app", ownerType: "Organization" },
    ],
    "all",
  );

  assert.equal(regMap.getForOwner("org-a").source, "remote");
  assert.ok(regMap.getForOwner("org-a").trustedBotLogins.has("org-a-bot"));

  assert.equal(regMap.getForOwner("org-b").source, "remote");
  assert.ok(regMap.getForOwner("org-b").trustedBotLogins.has("org-b-bot"));

  assert.equal(regMap.getForOwner("alice"), DEFAULT_ORG_REGISTRY);
  assert.equal(regMap.getForOwner("org-missing"), DEFAULT_ORG_REGISTRY);
  assert.ok(!requestedUrls.some((u) => u.includes("/repos/alice/standards")));
});

test("createOwnerRegistryProviderMap preserves explicit registryRepo override when defaultOrg is unset", async () => {
  const requestedUrls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes("/repos/central/policies/contents/components/trusted-actors/")) {
      return new Response(encodeJson({ bots: ["central-bot"] }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };

  const client = createGitHubEtagClient({ fetchImpl, token: "tok" });
  const regMap = createOwnerRegistryProviderMap({
    client,
    registryRepo: "central/policies",
  });

  await regMap.loadForTargets([{ owner: "acme", repo: "app" }], "all");

  assert.equal(regMap.getForOwner("acme").source, "remote");
  assert.ok(regMap.getForOwner("acme").trustedBotLogins.has("central-bot"));
  assert.ok(!requestedUrls.some((u) => u.includes("/repos/acme/standards")));
});

const VOCABULARY = { stages: [{ name: "pr" }], functions: {} };
const ACTORS = { bots: ["ci-bot"] };

for (const [name, registryRepo, responses, expected] of [
  ["both files read", undefined, [() => encodeJson(VOCABULARY), () => encodeJson(ACTORS)], []],
  ["an organization without a registry repository", undefined, [null, null], []],
  [
    "a configured registry repository that is missing",
    "acme/registry",
    [null, null],
    [
      [VOCABULARY_PATH, /HTTP 404/u],
      [TRUSTED_ACTORS_PATH, /HTTP 404/u],
    ],
  ],
  [
    "a vocabulary file that moved",
    undefined,
    [null, () => encodeJson(ACTORS)],
    [[VOCABULARY_PATH, /HTTP 404/u]],
  ],
  [
    "a vocabulary file without stages and functions",
    undefined,
    [() => encodeJson({}), () => encodeJson(ACTORS)],
    [[VOCABULARY_PATH, /holds no stages or functions/u]],
  ],
  [
    "a trusted actors file without logins",
    undefined,
    [() => encodeJson(VOCABULARY), () => encodeJson({})],
    [[TRUSTED_ACTORS_PATH, /holds no login/u]],
  ],
  [
    "a trusted actors file that is not JSON",
    undefined,
    [() => encodeJson(VOCABULARY), () => JSON.stringify({ encoding: "utf-8", content: "{broken" })],
    [[TRUSTED_ACTORS_PATH, /JSON/u]],
  ],
] as const) {
  test(`loadForTargets warns once per registry file that failed: ${name}`, async () => {
    const [vocabulary, actors] = responses;
    const warnings: [string, string][] = [];
    const client = createGitHubEtagClient({
      token: "tok",
      fetchImpl: async (input) => {
        const body = String(input).endsWith("/vocabulary.json") ? vocabulary : actors;
        return body ? new Response(body()) : new Response("not found", { status: 404 });
      },
    });
    const regMap = createOwnerRegistryProviderMap({
      client,
      registryRepo,
      onWarning: (repository, message) => warnings.push([repository, message]),
    });

    await regMap.loadForTargets([{ owner: "acme", repo: "app", ownerType: "Organization" }], "all");

    assert.equal(warnings.length, expected.length);
    for (const [index, [file, reason]] of expected.entries()) {
      const [repository, message] = warnings[index] ?? [];
      assert.equal(repository, registryRepo ?? "acme/standards");
      assert.ok(message?.startsWith(`registry file ${file} read failed: `), message);
      assert.match(String(message), reason);
    }
  });
}

test("a vocabulary file from before status was removed still gives its names", async () => {
  const older = {
    ...VOCABULARY,
    functions: { pr: [{ name: "review", status: "in-use" }] },
    capabilities: [{ name: "explore", status: "reserved", purpose: "Explore a work item." }],
  };
  const regMap = createOwnerRegistryProviderMap({
    client: createGitHubEtagClient({
      token: "tok",
      fetchImpl: async (input) =>
        new Response(encodeJson(String(input).endsWith("/vocabulary.json") ? older : ACTORS)),
    }),
  });

  await regMap.loadForTargets([{ owner: "acme", repo: "app", ownerType: "Organization" }], "all");

  const { functions, capabilities } = regMap.getForOwner("acme").vocabulary;
  assert.deepEqual(functions, { pr: [{ name: "review" }] });
  assert.deepEqual(capabilities, [{ name: "explore", purpose: "Explore a work item." }]);
});

test("a registry file that fails later keeps the names loaded last", async () => {
  let isVocabularyMissing = false;
  const regMap = createOwnerRegistryProviderMap({
    client: createGitHubEtagClient({
      token: "tok",
      fetchImpl: async (input) => {
        if (!String(input).endsWith("/vocabulary.json")) return new Response(encodeJson(ACTORS));
        return isVocabularyMissing
          ? new Response("not found", { status: 404 })
          : new Response(encodeJson(VOCABULARY));
      },
    }),
  });
  const targets = [{ owner: "acme", repo: "app", ownerType: "Organization" }] as const;

  await regMap.loadForTargets(targets, "all");
  isVocabularyMissing = true;
  await regMap.loadForTargets(targets, "all");

  assert.deepEqual(regMap.getForOwner("acme").vocabulary.stages, VOCABULARY.stages);
});

test("the daemon reports an unreadable registry in every cycle until a read succeeds", async () => {
  let isReadable = false;
  let registryReads = 0;
  const daemon = createMonitorDaemon({
    repos: [{ owner: "acme", repo: "app" }],
    registryRepo: "acme/registry",
    token: "tok",
    fetchImpl: async (input) => {
      const url = String(input);
      if (!url.includes("/repos/acme/registry/")) return new Response("[]", { status: 404 });
      registryReads += 1;
      if (!isReadable) return new Response("not found", { status: 404 });
      return new Response(encodeJson(url.endsWith("/vocabulary.json") ? VOCABULARY : ACTORS));
    },
  });
  const countRegistryErrors = async () => {
    const { errors } = await daemon.runCycle();
    return errors.filter(({ repository }) => repository === "acme/registry").length;
  };

  assert.equal(await countRegistryErrors(), 2);
  assert.equal(await countRegistryErrors(), 2);
  isReadable = true;
  assert.equal(await countRegistryErrors(), 0);
  const readsUntilSuccess = registryReads;
  assert.equal(await countRegistryErrors(), 0);
  assert.equal(registryReads, readsUntilSuccess);
  daemon.stop();
});
