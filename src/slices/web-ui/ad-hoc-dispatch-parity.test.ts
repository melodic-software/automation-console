import assert from "node:assert/strict";
import test from "node:test";

import {
  isValidAdHocBaseBranch,
  MAX_PREFETCH_URLS_LEN,
  parseAndValidateExcludePaths,
  parseAndValidatePrefetchUrls,
} from "./ad-hoc-context-resolve.ts";
import { AD_HOC_DISPATCH_INPUT_KEYS } from "./ad-hoc-dispatch-route.ts";
import { type DashboardSnapshot, startDashboardServer } from "./dashboard-server.ts";
import { MAX_AD_HOC_PROMPT_LEN, validateDispatchInputs } from "./hil-dispatch-inputs.ts";
import { createTransportHilMutationClient } from "./hil-github-client.ts";
import { ALLOWED_DISPATCH_INPUT_KEYS } from "./hil-validators.ts";

function makeSnapshot(repos: readonly string[]): DashboardSnapshot {
  return {
    status: {
      observedAt: "2026-12-27T02:00:00Z",
      repositories: repos.map((repository) => ({
        repository,
        pullRequests: [],
        issues: [],
        workflowRuns: [],
        labels: [],
      })),
      summary: { repoCount: repos.length, totalPrs: 0, totalIssues: 0, totalRuns: 0 },
    },
    bottlenecks: { items: [], summary: { total: 0 } },
    traces: { traces: [] },
    worktrees: null,
    budget: { totalRequests: 0, conditionalHits: 0, limit: 5000, remaining: 5000 },
    history: { snapshots: [] },
    repoConventions: [],
  } as unknown as DashboardSnapshot;
}

async function startParityServer() {
  const dispatched: Array<{
    readonly repository: string;
    readonly workflow: string;
    readonly ref: string;
    readonly inputs: Readonly<Record<string, string>>;
  }> = [];
  const repoMeta: Record<
    string,
    { id: number; full_name: string; private: boolean; visibility: string }
  > = {
    "acme/app": { id: 100, full_name: "acme/app", private: true, visibility: "private" },
    "acme/docs": { id: 201, full_name: "acme/docs", private: false, visibility: "public" },
  };
  const mutationClient = createTransportHilMutationClient({
    async requestJson({ routePath, method, body }) {
      if (method === "GET" && routePath.startsWith("/repos/")) {
        const slug = routePath.slice("/repos/".length).toLowerCase();
        const found = repoMeta[slug];
        if (!found) throw new Error(`HTTP 404 for ${slug}`);
        return { status: 200, data: found as never };
      }
      if (method === "POST" && routePath.endsWith("/dispatches")) {
        const m = /^\/repos\/([^/]+\/[^/]+)\/actions\/workflows\/([^/]+)\/dispatches$/u.exec(
          routePath,
        );
        const payload = body as { ref: string; inputs: Record<string, string> };
        dispatched.push({
          repository: decodeURIComponent(m?.[1] ?? ""),
          workflow: decodeURIComponent(m?.[2] ?? ""),
          ref: payload.ref,
          inputs: payload.inputs,
        });
        return {
          status: 204,
          data: {
            workflow_run_id: 555001,
            html_url: "https://github.com/acme/app/actions/runs/555001",
          } as never,
        };
      }
      throw new Error(`Unexpected ${method} ${routePath}`);
    },
    async postGraphql() {
      throw new Error("GraphQL not expected");
    },
  });

  const server = await startDashboardServer({
    getSnapshot: () => makeSnapshot(["acme/app"]),
    hil: {
      enabled: true,
      allowDispatch: true,
      allowedRepositories: ["acme/app"],
      allowedWorkflows: ["on-ad-hoc-agent.yml", "ad-hoc-agent.yml"],
      mutationClient,
    },
  });
  const post = (routePath: string, body: unknown) =>
    fetch(`${server.url}${routePath}`, {
      method: "POST",
      headers: {
        Origin: server.url,
        "Content-Type": "application/json",
        "X-Console-Token": server.csrfToken,
      },
      body: JSON.stringify(body),
    });
  return { server, post, dispatched };
}

test("allowlists and validators cover hold, exclude_paths, base_branch, 4000-char prompts, and 4096-char newline prefetch_urls", () => {
  const allowed = new Set<string>(ALLOWED_DISPATCH_INPUT_KEYS);
  for (const key of ["hold", "exclude_paths", "base_branch"]) {
    assert.equal(allowed.has(key), true, `ALLOWED_DISPATCH_INPUT_KEYS must include ${key}`);
    assert.equal(
      AD_HOC_DISPATCH_INPUT_KEYS.has(key),
      true,
      `AD_HOC_DISPATCH_INPUT_KEYS must include ${key}`,
    );
  }
  assert.equal(MAX_AD_HOC_PROMPT_LEN, 4000);
  assert.equal(MAX_PREFETCH_URLS_LEN, 4096);

  for (const goodBranch of ["main", "Release/1.0", "feat/sub_dir-2", "v1.2.3"]) {
    assert.equal(isValidAdHocBaseBranch(goodBranch), true, `expected valid branch ${goodBranch}`);
  }
  for (const badBranch of [
    "",
    "   ",
    "-u",
    "--upload-pack=evil",
    "../main",
    "a..b",
    "a//b",
    ".hidden",
    "foo/.bar",
    "main.lock",
    "main/",
    "main.",
    "refs/heads/main",
    "main branch",
    "main\nnext",
  ]) {
    assert.equal(
      isValidAdHocBaseBranch(badBranch),
      false,
      `expected rejected branch ${JSON.stringify(badBranch)}`,
    );
  }

  const okExcludes = parseAndValidateExcludePaths("./dist/**, generated/**\nvendor/pkg/**");
  assert.deepEqual(okExcludes, {
    ok: true,
    paths: ["dist/**", "generated/**", "vendor/pkg/**"],
  });
  for (const badExclude of [
    "/etc/passwd",
    "!src/**",
    "-evil",
    "src\\win",
    "../secret",
    "src/../secret",
    "src/{a,b}",
    "src/[ab]",
    "a".repeat(201),
    "src/\u202eevil",
  ]) {
    assert.equal(
      parseAndValidateExcludePaths(badExclude).ok,
      false,
      `expected rejected exclude_paths ${JSON.stringify(badExclude)}`,
    );
  }
  assert.equal(
    parseAndValidateExcludePaths(Array.from({ length: 51 }, (_, i) => `dir-${i}/**`)).ok,
    false,
  );

  const tenPinnedUrls = Array.from(
    { length: 10 },
    (_, i) =>
      `https://raw.githubusercontent.com/acme/repo-with-long-name/0123456789abcdef0123456789abcdef01234567/docs/architecture/section-${i}-overview-specification-guide.md`,
  );
  const joinedBatch = tenPinnedUrls.join("\n");
  assert.ok(
    joinedBatch.length > 1000,
    "10 commit-pinned raw URLs must exceed legacy 1000-char cap",
  );
  assert.ok(joinedBatch.length <= MAX_PREFETCH_URLS_LEN);

  const parsedBatch = parseAndValidatePrefetchUrls(joinedBatch);
  assert.equal(parsedBatch.ok, true);
  if (parsedBatch.ok) assert.equal(parsedBatch.urls.length, 10);

  const parsedComma = parseAndValidatePrefetchUrls(
    "https://docs.github.com/en/actions, https://nodejs.org/api/fs.html",
  );
  assert.deepEqual(parsedComma, {
    ok: true,
    urls: ["https://docs.github.com/en/actions", "https://nodejs.org/api/fs.html"],
  });
  assert.equal(parseAndValidatePrefetchUrls(["https://docs.github.com/a,b"]).ok, false);
  assert.equal(parseAndValidatePrefetchUrls("https://docs.github.com/a, not-a-url").ok, false);

  const overCapUrls = Array.from(
    { length: 10 },
    (_, i) => `https://docs.github.com/en/${"x".repeat(420)}-${i}`,
  );
  assert.equal(parseAndValidatePrefetchUrls(overCapUrls).ok, false);

  assert.equal(validateDispatchInputs({ hold: "true" }, allowed, "on-ad-hoc-agent.yml").ok, true);
  assert.equal(validateDispatchInputs({ hold: false }, allowed, "on-ad-hoc-agent.yml").ok, true);
  for (const badHold of ["True", "yes", "1", "", 1, 0]) {
    assert.equal(
      validateDispatchInputs({ hold: badHold }, allowed, "on-ad-hoc-agent.yml").ok,
      false,
      `expected rejected hold=${JSON.stringify(badHold)}`,
    );
  }
  assert.equal(
    validateDispatchInputs(
      { task_instructions: "a".repeat(MAX_AD_HOC_PROMPT_LEN) },
      allowed,
      "on-ad-hoc-agent.yml",
    ).ok,
    true,
  );
  assert.equal(
    validateDispatchInputs(
      { task_instructions: "a".repeat(MAX_AD_HOC_PROMPT_LEN + 1) },
      allowed,
      "on-ad-hoc-agent.yml",
    ).ok,
    false,
  );
});

test("POST /api/ad-hoc/dispatch and /api/hil/dispatch support mode=pr, hold, exclude_paths, base_branch, auto-hold on external context, and 4096-char newline prefetch_urls", async () => {
  const { server, post, dispatched } = await startParityServer();
  try {
    const cleanPr = await post("/api/ad-hoc/dispatch", {
      repository: "acme/app",
      mode: "pr",
      capability: "simplify-code",
      hold: false,
      excludePaths: ["dist/**", "docs/generated/**"],
      baseBranch: "Release/1.0",
      taskInstructions: "a".repeat(4000),
    });
    assert.equal(cleanPr.status, 202);
    assert.equal(dispatched[0]?.inputs.mode, "pr");
    assert.equal(dispatched[0]?.inputs.hold, "false");
    assert.equal(dispatched[0]?.inputs.exclude_paths, "dist/**\ndocs/generated/**");
    assert.equal(dispatched[0]?.inputs.base_branch, "Release/1.0");
    assert.equal(dispatched[0]?.inputs.task_instructions?.length, 4000);

    const prWithContextRepos = await post("/api/ad-hoc/dispatch", {
      repository: "acme/app",
      mode: "pr",
      capability: "tidy-code",
      hold: false,
      contextRepos: ["acme/docs"],
    });
    assert.equal(prWithContextRepos.status, 202);
    assert.equal(dispatched[1]?.inputs.mode, "pr");
    assert.equal(dispatched[1]?.inputs.hold, "true");

    const prWithArtifactRef = await post("/api/ad-hoc/dispatch", {
      repository: "acme/app",
      mode: "pr",
      capability: "tidy-code",
      issueArtifactRef: "#42",
    });
    assert.equal(prWithArtifactRef.status, 202);
    assert.equal(dispatched[2]?.inputs.hold, "true");

    const tenUrls = Array.from(
      { length: 10 },
      (_, i) =>
        `https://raw.githubusercontent.com/acme/repo-long-name/0123456789abcdef0123456789abcdef01234567/docs/part-${i}-detailed-reference.md`,
    );
    const prWithPrefetch = await post("/api/ad-hoc/dispatch", {
      repository: "acme/app",
      mode: "pr",
      capability: "scan-architecture",
      hold: "false",
      prefetchUrls: tenUrls.join(", "),
    });
    assert.equal(prWithPrefetch.status, 202);
    assert.equal(dispatched[3]?.inputs.hold, "true");
    assert.equal(dispatched[3]?.inputs.prefetch_urls, tenUrls.join("\n"));

    const hilPrWithPrefetch = await post("/api/hil/dispatch", {
      repository: "acme/app",
      workflow: "on-ad-hoc-agent.yml",
      ref: "main",
      inputs: {
        mode: "pr",
        capability: "tidy-code",
        hold: "false",
        exclude_paths: "dist/**, vendor/**",
        base_branch: "main",
        prefetch_urls: tenUrls.join("\n"),
      },
    });
    assert.equal(hilPrWithPrefetch.status, 202);
    assert.equal(dispatched[4]?.inputs.hold, "true");
    assert.equal(dispatched[4]?.inputs.exclude_paths, "dist/**\nvendor/**");
    assert.equal(dispatched[4]?.inputs.base_branch, "main");
    assert.equal(dispatched[4]?.inputs.prefetch_urls, tenUrls.join("\n"));

    for (const badBody of [
      { repository: "acme/app", mode: "pr", capability: "tidy-code", hold: "yes" },
      { repository: "acme/app", mode: "pr", capability: "tidy-code", baseBranch: "--flag" },
      { repository: "acme/app", mode: "pr", capability: "tidy-code", baseBranch: 123 },
      { repository: "acme/app", mode: "pr", capability: "tidy-code", excludePaths: ["../secret"] },
      { repository: "acme/app", mode: "readonly", taskInstructions: "x".repeat(4001) },
      { repository: "acme/app", mode: "invalid", capability: "tidy-code" },
    ]) {
      const res = await post("/api/ad-hoc/dispatch", badBody);
      assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(badBody)}`);
    }
  } finally {
    await server.close();
  }
});

test("ad-hoc-modal-sections and buildAdHocPayload support progressive-disclosure Advanced options and 4000/4096 caps", async () => {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  type FakeNode = {
    tagName: string;
    id: string;
    type: string;
    className: string;
    textContent: string;
    value: string;
    checked: boolean;
    hidden: boolean;
    maxLength: number;
    placeholder: string;
    attrs: Map<string, string>;
    listeners: Map<string, Array<() => void>>;
    children: unknown[];
    setAttribute: (k: string, v: string) => void;
    getAttribute: (k: string) => string | null;
    addEventListener: (ev: string, fn: () => void) => void;
    dispatch: (ev: string) => void;
    append: (...kids: unknown[]) => void;
    appendChild: (kid: unknown) => unknown;
    replaceChildren: (...kids: unknown[]) => void;
  };
  const makeNode = (tag: string): FakeNode => {
    const node: FakeNode = {
      tagName: tag.toUpperCase(),
      id: "",
      type: "",
      className: "",
      textContent: "",
      value: "",
      checked: false,
      hidden: false,
      maxLength: 0,
      placeholder: "",
      attrs: new Map(),
      listeners: new Map(),
      children: [],
      setAttribute(k, v) {
        node.attrs.set(k, v);
      },
      getAttribute(k) {
        return node.attrs.get(k) ?? null;
      },
      addEventListener(ev, fn) {
        const list = node.listeners.get(ev) ?? [];
        list.push(fn);
        node.listeners.set(ev, list);
      },
      dispatch(ev) {
        for (const fn of node.listeners.get(ev) ?? []) fn();
      },
      append(...kids) {
        node.children.push(...kids);
      },
      appendChild(kid) {
        node.children.push(kid);
        return kid;
      },
      replaceChildren(...kids) {
        node.children = [...kids];
      },
    };
    return node;
  };
  g.document = { createElement: makeNode };
  try {
    const sections = (await import(
      new URL("./client/ad-hoc-modal-sections.js", import.meta.url).href
    )) as {
      MAX_PROMPT_CHARS: number;
      MAX_PREFETCH_URLS_LEN: number;
      parseClientPrefetchLines: (raw: string) => { ok: boolean; urls: string[]; error: string };
      buildAdvancedOptionsSection: (
        getCtx: () => { mode: string; hasExternalContext: boolean },
      ) => {
        toggleBtn: FakeNode;
        panel: FakeNode;
        holdCheck: FakeNode;
        excludeArea: FakeNode;
        baseBranchInput: FakeNode;
        syncSummary: () => void;
        collect: () => {
          ok: boolean;
          hold: boolean;
          excludePaths: string[];
          baseBranch: string;
          error: string;
        };
      };
    };
    const modal = (await import(new URL("./client/ad-hoc-modal.js", import.meta.url).href)) as {
      buildAdHocPayload: (p: Record<string, unknown>) => Record<string, unknown>;
    };

    assert.equal(sections.MAX_PROMPT_CHARS, 4000);
    assert.equal(sections.MAX_PREFETCH_URLS_LEN, 4096);

    const longBatch = Array.from(
      { length: 10 },
      (_, i) =>
        `https://raw.githubusercontent.com/acme/repo-long-name/0123456789abcdef0123456789abcdef01234567/docs/part-${i}-guide.md`,
    );
    const parsedClientUrls = sections.parseClientPrefetchLines(longBatch.join(", "));
    assert.equal(parsedClientUrls.ok, true);
    assert.equal(parsedClientUrls.urls.length, 10);

    let modeState = { mode: "readonly", hasExternalContext: false };
    const adv = sections.buildAdvancedOptionsSection(() => modeState);
    assert.equal(adv.toggleBtn.getAttribute("aria-expanded"), "false");
    assert.equal(adv.panel.hidden, true);

    adv.toggleBtn.dispatch("click");
    assert.equal(adv.toggleBtn.getAttribute("aria-expanded"), "true");
    assert.equal(adv.panel.hidden, false);

    adv.holdCheck.checked = true;
    adv.excludeArea.value = "dist/**, generated/**";
    adv.baseBranchInput.value = "Release/2.0";
    assert.deepEqual(adv.collect(), {
      ok: true,
      hold: true,
      excludePaths: ["dist/**", "generated/**"],
      baseBranch: "Release/2.0",
      error: "",
    });

    adv.baseBranchInput.value = "--inject";
    assert.equal(adv.collect().ok, false);
    adv.baseBranchInput.value = "main";
    adv.excludeArea.value = "../escape";
    assert.equal(adv.collect().ok, false);

    modeState = { mode: "pr", hasExternalContext: true };
    adv.syncSummary();
    const holdHint = adv.panel.children[1] as FakeNode;
    assert.equal(holdHint.hidden, false);

    const payload = modal.buildAdHocPayload({
      repo: "acme/app",
      workflow: "on-ad-hoc-agent.yml",
      ref: "main",
      mode: "pr",
      capability: "simplify-code",
      instructions: "Tidy helper",
      artifactRef: "",
      contextRepos: [],
      prefetchUrls: [],
      hold: true,
      excludePaths: ["dist/**"],
      baseBranch: "Release/2.0",
    });
    assert.deepEqual(payload, {
      repository: "acme/app",
      workflow: "on-ad-hoc-agent.yml",
      ref: "main",
      mode: "pr",
      capability: "simplify-code",
      taskInstructions: "Tidy helper",
      hold: true,
      excludePaths: ["dist/**"],
      baseBranch: "Release/2.0",
    });
  } finally {
    g.document = prevDoc;
  }
});
