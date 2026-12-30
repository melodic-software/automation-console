import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  formatHilFieldHint,
  formatHilReadOnlyNotice,
  formatHilRepoAllowlistHint,
  HIL_CONFIG_FLAGS,
  HIL_REPO_NOT_ALLOWLISTED_MESSAGE,
} from "../../shared/hil-hints.ts";
import { type FakeEl, makeFakeEl, walkFakeEls } from "./test-dom.ts";

test("shared HIL hint helpers and client preview modules eliminate stale --hil-repo-only text and parser duplication", () => {
  assert.match(HIL_CONFIG_FLAGS, /--hil-org/u);
  assert.match(HIL_CONFIG_FLAGS, /AUTOMATION_CONSOLE_HIL_ORG/u);
  assert.match(HIL_CONFIG_FLAGS, /--hil-repo/u);
  assert.match(formatHilRepoAllowlistHint("acme/app"), /--hil-org acme/u);
  assert.match(formatHilRepoAllowlistHint("acme/app"), /AUTOMATION_CONSOLE_HIL_ORG/u);
  assert.match(formatHilRepoAllowlistHint("acme/app"), /--hil-repo acme\/app/u);
  assert.match(HIL_REPO_NOT_ALLOWLISTED_MESSAGE, /--hil-org/u);
  assert.match(formatHilFieldHint("a workflow"), /AUTOMATION_CONSOLE_HIL_ORG/u);
  assert.match(formatHilReadOnlyNotice("dispatch"), /--hil-org/u);

  const clientDir = path.resolve(import.meta.dirname, "client");
  const liveClientSrc = readFileSync(path.join(clientDir, "prototype-preview-live.js"), "utf8");
  assert.doesNotMatch(liveClientSrc, /automation-preview:v1/u);
  assert.doesNotMatch(liveClientSrc, /workers\.dev|pages\.dev|trycloudflare\.com/u);
  assert.doesNotMatch(liveClientSrc, /127\.0\.0\.1:4173/u);

  const previewClientSrc = readFileSync(path.join(clientDir, "prototype-preview.js"), "utf8");
  assert.match(previewClientSrc, /renderPreviewCard/u);
  assert.doesNotMatch(previewClientSrc, /id:\s*"pages"/u);
  assert.doesNotMatch(previewClientSrc, /--hil-repo required/u);
});

test("Preview Card renders 1..N artifacts, disables Share on untrusted links, gates Owner Actions per-repo, and routes notes vs decisions separately", async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNav = globalThis.navigator;
  const prevFetch = globalThis.fetch;

  const copiedTexts: string[] = [];
  const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const storage = new Map<string, string>();
  const bodyEl = makeFakeEl("body");
  bodyEl.dataset.hilEnabled = "false";

  (globalThis as Record<string, unknown>).document = {
    body: bodyEl,
    createElement: (tag: string) => makeFakeEl(tag),
    querySelector: () => null,
  };
  (globalThis as Record<string, unknown>).window = {
    location: { origin: "http://127.0.0.1:8775" },
    sessionStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    },
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (txt: string) => {
          copiedTexts.push(txt);
        },
      },
    },
  });
  (globalThis as Record<string, unknown>).fetch = async (url: string, init?: { body?: string }) => {
    fetchCalls.push({ url, body: init?.body ? JSON.parse(init.body) : {} });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  try {
    const mod = (await import(new URL("./client/prototype-preview.js", import.meta.url).href)) as {
      renderPrototypePreview: (
        host: FakeEl,
        entity: unknown,
        ctx: {
          csrf: string;
          allowedRepositories?: readonly string[];
          notify: (msg: string, tone: string) => void;
        },
      ) => void;
    };

    const entity = {
      kind: "pull_request",
      repository: "melodic-software/pr-pipeline-sandbox",
      number: 616,
      previews: [
        {
          provider: "cloudflare-workers-assets",
          url: "https://pr-616-melodic-previews-shared.melodic-software.workers.dev/",
          sha: "637db5512345",
          mode: "hosted",
          visibility: "shared",
          lifecycle: "ephemeral",
          trusted: true,
        },
        {
          provider: "cloudflare-workers-assets",
          url: "https://docs-melodic-previews-public.melodic-software.workers.dev/",
          sha: "637db5512345",
          mode: "hosted",
          visibility: "public",
          lifecycle: "persistent",
          label: "Docs",
          trusted: true,
        },
        {
          provider: "cloudflare-workers-assets",
          url: "https://phish-melodic-previews-private.attacker.workers.dev/",
          sha: "deadbeef1234",
          mode: "hosted",
          visibility: "private",
          label: "Fake-Official",
          trusted: false,
        },
      ],
    };

    const notifications: Array<{ msg: string; tone: string }> = [];
    const host = makeFakeEl("div");
    mod.renderPrototypePreview(host, entity, {
      csrf: "",
      notify: (msg, tone) => notifications.push({ msg, tone }),
    });

    assert.equal(walkFakeEls(host, (e) => e.tagName === "IFRAME").length, 0);
    assert.equal(walkFakeEls(host, (e) => e.tagName === "CANVAS").length, 0);
    const previewCards = walkFakeEls(host, (e) => e.className === "preview-card");
    assert.equal(previewCards.length, 1);
    assert.equal(previewCards[0]?.dataset.previewCount, "3");
    assert.equal(walkFakeEls(host, (e) => e.className === "owner-actions-card").length, 0);

    const openLinks = walkFakeEls(
      host,
      (e) => e.tagName === "A" && e.textContent === "Open preview ↗",
    );
    assert.equal(openLinks.length, 3);
    assert.equal(openLinks[0]?.target, "_blank");
    assert.equal(openLinks[0]?.rel, "noopener noreferrer");

    const texts = walkFakeEls(host, () => true).map((e) => e.textContent);
    assert.ok(texts.includes("Shared · Email OTP"));
    assert.ok(texts.includes("Ephemeral · 30d"));
    assert.ok(texts.includes("Public"));
    assert.ok(texts.includes("Persistent"));
    assert.ok(texts.includes("Unverified preview"));
    assert.ok(texts.includes("Unverified host"));
    assert.ok(!texts.includes("Fake-Official"));

    const shareBtns = walkFakeEls(host, (e) => e.tagName === "BUTTON" && e.textContent === "Share");
    const shareBoxes = walkFakeEls(host, (e) => e.className === "preview-share-box");
    assert.equal(shareBtns.length, 2);
    assert.equal(shareBtns[0]?.getAttribute("aria-expanded"), "false");
    assert.equal(shareBoxes[0]?.hidden, true);
    shareBtns[0]?.click();
    assert.equal(shareBtns[0]?.getAttribute("aria-expanded"), "true");
    assert.equal(shareBoxes[0]?.hidden, false);

    const firstShareBox = shareBoxes[0];
    assert.ok(firstShareBox);
    const copyInviteBtn = walkFakeEls(
      firstShareBox,
      (e) => e.tagName === "BUTTON" && e.textContent === "Copy invite text",
    )[0];
    assert.ok(copyInviteBtn);
    copyInviteBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.match(copiedTexts[0] ?? "", /Shared · Email OTP.*workers\.dev/u);

    bodyEl.dataset.hilEnabled = "true";
    const wrongRepoHost = makeFakeEl("div");
    mod.renderPrototypePreview(wrongRepoHost, entity, {
      csrf: "csrf-token-123",
      allowedRepositories: ["melodic-software/other-repo"],
      notify: (msg, tone) => notifications.push({ msg, tone }),
    });
    assert.equal(walkFakeEls(wrongRepoHost, (e) => e.className === "preview-card").length, 1);
    assert.equal(walkFakeEls(wrongRepoHost, (e) => e.className === "owner-actions-card").length, 0);

    const hilHost = makeFakeEl("div");
    mod.renderPrototypePreview(hilHost, entity, {
      csrf: "csrf-token-123",
      allowedRepositories: ["melodic-software/pr-pipeline-sandbox"],
      notify: (msg, tone) => notifications.push({ msg, tone }),
    });
    const ownerCard = walkFakeEls(hilHost, (e) => e.className === "owner-actions-card")[0];
    assert.ok(ownerCard);
    const drawer = walkFakeEls(ownerCard, (e) => e.className === "owner-note-drawer")[0];
    assert.ok(drawer);
    assert.equal(drawer.hidden, true);

    const noteBtn = walkFakeEls(
      ownerCard,
      (e) => e.tagName === "BUTTON" && e.textContent === "+ Add note / issue",
    )[0];
    const approveBtn = walkFakeEls(
      ownerCard,
      (e) => e.tagName === "BUTTON" && e.textContent === "Approve",
    )[0];
    const textarea = walkFakeEls(drawer, (e) => e.tagName === "TEXTAREA")[0];
    const asIssueCheckbox = walkFakeEls(drawer, (e) => e.tagName === "INPUT")[0];
    const asIssueLabel = walkFakeEls(drawer, (e) => e.className === "owner-as-issue-toggle")[0];
    const submitBtn = walkFakeEls(drawer, (e) => e.tagName === "BUTTON" && e.type === "submit")[0];
    assert.ok(noteBtn && approveBtn && textarea && asIssueCheckbox && asIssueLabel && submitBtn);

    noteBtn.click();
    assert.equal(drawer.hidden, false);
    assert.equal(asIssueLabel.hidden, false);
    assert.equal(submitBtn.textContent, "Post note");
    textarea.value = "Why is this padding 4px?";
    for (const fn of drawer.listeners.get("submit") ?? []) fn({ preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0]?.url, "/api/hil/comment");
    assert.equal(fetchCalls[0]?.body.targetKind, "pull_request");
    assert.equal(fetchCalls[0]?.body.decision, undefined);

    noteBtn.click();
    asIssueCheckbox.checked = true;
    for (const fn of asIssueCheckbox.listeners.get("change") ?? []) fn({});
    assert.equal(submitBtn.textContent, "File new issue");
    textarea.value = "Follow-up mobile padding issue";
    for (const fn of drawer.listeners.get("submit") ?? []) fn({ preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(fetchCalls.length, 2);
    assert.equal(fetchCalls[1]?.url, "/api/hil/issue");
    assert.equal(fetchCalls[1]?.body.wrapUntrustedFeedback, true);

    noteBtn.click();
    asIssueCheckbox.checked = true;
    approveBtn.click();
    assert.equal(asIssueCheckbox.checked, false);
    assert.equal(asIssueLabel.hidden, true);
    assert.equal(submitBtn.textContent, "Submit approve");
    for (const fn of drawer.listeners.get("submit") ?? []) fn({ preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(fetchCalls.length, 3);
    assert.equal(fetchCalls[2]?.url, "/api/hil/async-resume");
    assert.equal(fetchCalls[2]?.body.decision, "approve");
    assert.equal(fetchCalls[2]?.body.targetKind, "pull_request");
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
    (globalThis as Record<string, unknown>).fetch = prevFetch;
  }
});
