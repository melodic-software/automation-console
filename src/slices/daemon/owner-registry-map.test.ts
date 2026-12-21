import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import { createGitHubEtagClient } from "./github-etag-client.ts";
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

  await regMap.loadForTargets([
    { owner: "org-a", repo: "svc", ownerType: "Organization" },
    { owner: "org-b", repo: "api", ownerType: "Organization" },
    { owner: "alice", repo: "dotfiles", ownerType: "User" },
    { owner: "org-missing", repo: "app", ownerType: "Organization" },
  ]);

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

  await regMap.loadForTargets([{ owner: "acme", repo: "app" }]);

  assert.equal(regMap.getForOwner("acme").source, "remote");
  assert.ok(regMap.getForOwner("acme").trustedBotLogins.has("central-bot"));
  assert.ok(!requestedUrls.some((u) => u.includes("/repos/acme/standards")));
});
