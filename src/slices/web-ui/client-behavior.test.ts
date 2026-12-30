import assert from "node:assert/strict";
import test from "node:test";

import { RUN_STATUS_TOKENS } from "../../shared/run-status.ts";

interface HilValidationModule {
  readonly normalizePositiveInt: (raw: unknown) => number | null;
  readonly operatorFormWorkflows: (names: readonly string[]) => readonly string[];
  readonly workflowDescription: (workflowId: unknown) => string;
  readonly signalLabelDescription: (label: unknown) => string;
  readonly isCsrfRejection: (
    res: { readonly status: number },
    data: { readonly code?: string; readonly error?: string } | null,
  ) => boolean;
  readonly validateOptionalIntInput: (input: unknown, label: string) => IntInputCheck;
  readonly validateRequiredIntInput: (input: unknown, label: string) => IntInputCheck;
  readonly renderSessionError: (el: FakeDomNode, err: unknown, onRetry: () => void) => void;
  readonly renderFeedbackBanner: (
    el: FakeDomNode,
    text: string,
    tone: string,
    opts: { readonly action: { readonly label: string; readonly onClick: () => void } },
  ) => void;
}

interface IntInputCheck {
  readonly ok: boolean;
  readonly value: number | null;
}

interface OverlaysModule {
  readonly initOverlays: () => void;
  readonly openOverlay: (entry: {
    readonly id: string;
    readonly el: FakeElement;
    readonly modal?: boolean;
    readonly trigger?: FakeElement;
  }) => void;
  readonly closeOverlay: (id: string, options?: { readonly immediate?: boolean }) => boolean;
  readonly closeTopOverlay: (options?: { readonly immediate?: boolean }) => boolean;
  readonly closeAllPopovers: (options?: { readonly immediate?: boolean }) => boolean;
  readonly handleOverlayTriggerClick: (
    target: FakeElement,
    ev: { preventDefault: () => void },
  ) => boolean;
  readonly isOverlayOpen: (id: string) => boolean;
  readonly hasModalOverlay: () => boolean;
  readonly setMobileNavOpen: (open: boolean) => void;
}

interface EntityInspectorModule {
  readonly initEntityInspector: () => void;
}

interface ShortcutsModule {
  readonly isSameCanonicalRoute: (a: URL, b: URL) => boolean;
}

interface SparklineTooltipModule {
  readonly parseSparklinePoints: (raw: string | null) => readonly number[] | null;
}

interface LiveCardsModule {
  readonly normalizeRunStatusBucket: (status: unknown) => string;
  readonly statusTone: (status: unknown) => string;
  readonly buildInspectorResultSummary: (resObj: Record<string, unknown>) => {
    readonly summary: FakeDomNode;
    readonly links: FakeDomNode;
  };
  readonly describeTransitionBadge: (
    ev: { readonly status?: string; readonly timestamp?: string },
    nowMs?: number,
  ) => { readonly tone: string; readonly label: string; readonly stale: boolean };
  readonly buildEventCard: (
    ev: Record<string, unknown>,
    opts: { readonly visible: boolean; readonly onPrefillHil?: (p: unknown) => void },
  ) => FakeDomNode;
  readonly populateRunCard: (
    card: FakeDomNode,
    run: Record<string, unknown>,
    formatTimes?: (root: FakeDomNode) => void,
  ) => void;
}

const hilMod = (await import(
  new URL("./client/hil-validation.js", import.meta.url).href
)) as HilValidationModule;
const overlaysMod = (await import(
  new URL("./client/overlays.js", import.meta.url).href
)) as OverlaysModule;
const sparkMod = (await import(
  new URL("./client/sparkline-tooltip.js", import.meta.url).href
)) as SparklineTooltipModule;
const liveCardsMod = (await import(
  new URL("./client/live-cards.js", import.meta.url).href
)) as LiveCardsModule;
const entityInspectorMod = (await import(
  new URL("./client/entity-inspector.js", import.meta.url).href
)) as EntityInspectorModule;
const shortcutsMod = (await import(
  new URL("./client/shortcuts.js", import.meta.url).href
)) as ShortcutsModule;

class FakeClassList {
  #set = new Set<string>();
  add(name: string): void {
    this.#set.add(name);
  }
  remove(name: string): void {
    this.#set.delete(name);
  }
  toggle(name: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.#set.has(name)) {
        this.#set.delete(name);
        return false;
      }
      this.#set.add(name);
      return true;
    }
    if (force) this.#set.add(name);
    else this.#set.delete(name);
    return force;
  }
  contains(name: string): boolean {
    return this.#set.has(name);
  }
}

class FakeElement {
  id = "";
  hidden = false;
  inert = false;
  isConnected = true;
  focused = false;
  dataset: Record<string, string | undefined> = {};
  attrs = new Map<string, string>();
  classList = new FakeClassList();
  #listeners = new Map<string, Set<() => void>>();

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  focus(): void {
    this.focused = true;
  }
  closest(): FakeElement | null {
    return null;
  }
  querySelectorAll(): FakeElement[] {
    return [];
  }
  addEventListener(type: string, fn: () => void, opts?: { signal?: AbortSignal }): void {
    let set = this.#listeners.get(type);
    if (!set) {
      set = new Set();
      this.#listeners.set(type, set);
    }
    set.add(fn);
    opts?.signal?.addEventListener("abort", () => set?.delete(fn), { once: true });
  }
  dispatchEvent(type: string): void {
    for (const fn of [...(this.#listeners.get(type) ?? [])]) fn();
  }
}

class FakeDialogElement extends FakeElement {
  open = false;
  showModal(): void {
    this.open = true;
  }
  close(): void {
    this.open = false;
  }
}

function withFakeDom(
  fn: (env: {
    byIdMap: Map<string, FakeElement>;
    backdrop: FakeElement;
    shell: FakeElement;
  }) => void,
): void {
  const g = globalThis as Record<string, unknown>;
  const saved = {
    HTMLElement: g.HTMLElement,
    HTMLDialogElement: g.HTMLDialogElement,
    document: g.document,
    window: g.window,
  };
  const byIdMap = new Map<string, FakeElement>();
  const backdrop = new FakeElement();
  const shell = new FakeElement();
  const docEl = new FakeElement();
  g.HTMLElement = FakeElement;
  g.HTMLDialogElement = FakeDialogElement;
  g.window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    matchMedia: () => ({ matches: false }),
  };
  g.document = {
    documentElement: docEl,
    activeElement: null,
    getElementById: (id: string) => byIdMap.get(id) ?? null,
    querySelector: (sel: string) => (sel === ".rail-backdrop" ? backdrop : null),
    querySelectorAll: (sel: string) => (sel.includes(".shell") ? [shell] : []),
  };
  try {
    fn({ byIdMap, backdrop, shell });
  } finally {
    g.HTMLElement = saved.HTMLElement;
    g.HTMLDialogElement = saved.HTMLDialogElement;
    g.document = saved.document;
    g.window = saved.window;
  }
}

test("hil-validation helpers normalize integers, describe workflows/labels, and detect CSRF rejections", () => {
  const { isCsrfRejection, normalizePositiveInt, signalLabelDescription, workflowDescription } =
    hilMod;
  assert.equal(normalizePositiveInt("42"), 42);
  assert.equal(normalizePositiveInt("  #184 "), 184);
  assert.equal(normalizePositiveInt("0"), null);
  assert.equal(normalizePositiveInt("-5"), null);
  assert.equal(normalizePositiveInt("12.3"), null);
  assert.equal(normalizePositiveInt("abc"), null);
  assert.equal(normalizePositiveInt(""), null);

  assert.match(workflowDescription(".github/workflows/on-pull-request-review.yml"), /verdict/iu);
  assert.match(workflowDescription(".github/workflows/research.yml"), /research/iu);
  assert.equal(workflowDescription("custom.yml"), "Dispatch custom.yml via GitHub Actions.");
  assert.equal(workflowDescription(""), "");
  assert.deepEqual(
    hilMod.operatorFormWorkflows(["on-automation-event.yml", "on-ad-hoc-agent.yml"]),
    ["on-ad-hoc-agent.yml"],
  );

  assert.match(signalLabelDescription("owner-approved"), /owner approval/iu);
  assert.match(signalLabelDescription("needs-human"), /human intervenes/iu);
  assert.equal(signalLabelDescription("custom-tag"), "Apply or remove label custom-tag.");
  assert.equal(signalLabelDescription(""), "");

  assert.equal(isCsrfRejection({ status: 403 }, { code: "FORBIDDEN_CSRF" }), true);
  assert.equal(isCsrfRejection({ status: 403 }, { error: "Invalid CSRF token" }), true);
  assert.equal(isCsrfRejection({ status: 403 }, { error: "Repository not allowed" }), false);
  assert.equal(isCsrfRejection({ status: 400 }, { code: "FORBIDDEN_CSRF" }), false);
});

test("parseSparklinePoints rejects invalid or partial non-finite arrays instead of shifting indices", () => {
  const { parseSparklinePoints } = sparkMod;
  assert.deepEqual(parseSparklinePoints("[1, 2.5, 4]"), [1, 2.5, 4]);
  assert.equal(parseSparklinePoints("[1]"), null);
  assert.equal(parseSparklinePoints('[null, "x"]'), null);
  assert.equal(parseSparklinePoints("[1, null]"), null);
  assert.equal(parseSparklinePoints("[1, null, 3]"), null);
  assert.equal(parseSparklinePoints("not-json"), null);
  assert.equal(parseSparklinePoints(null), null);
});

test("overlays stack restores trigger focus, keeps mobile nav mounted on Escape, and cancels stale exit transitions", () => {
  const { closeOverlay, closeTopOverlay, isOverlayOpen, openOverlay, setMobileNavOpen } =
    overlaysMod;
  withFakeDom(({ byIdMap, backdrop, shell }) => {
    const trigger = new FakeElement();
    const drawer = new FakeElement();
    drawer.hidden = true;
    const modal = new FakeDialogElement();

    openOverlay({ id: "drawer-test", el: drawer, modal: true, trigger });
    assert.equal(isOverlayOpen("drawer-test"), true);
    assert.equal(overlaysMod.hasModalOverlay(), true);
    assert.equal(drawer.hidden, false);
    assert.equal(shell.inert, true);

    openOverlay({ id: "modal-test", el: modal, modal: true });
    assert.equal(modal.open, true);
    assert.equal(closeTopOverlay(), true);
    assert.equal(modal.open, false);
    assert.equal(isOverlayOpen("drawer-test"), true);

    closeOverlay("drawer-test");
    assert.equal(drawer.dataset.transitioning, "exiting");
    assert.equal(trigger.focused, true);
    assert.equal(shell.inert, false);

    openOverlay({ id: "drawer-test", el: drawer, modal: true, trigger });
    drawer.dispatchEvent("transitionend");
    assert.equal(drawer.hidden, false);
    assert.equal(isOverlayOpen("drawer-test"), true);
    closeOverlay("drawer-test");

    const nav = new FakeElement();
    const navToggle = new FakeElement();
    byIdMap.set("topics", nav);
    byIdMap.set("mobile-nav-toggle", navToggle);

    setMobileNavOpen(true);
    assert.equal(nav.dataset.open, "true");
    assert.equal(nav.classList.contains("open"), true);
    assert.equal(backdrop.dataset.open, "true");
    assert.equal(closeTopOverlay(), true);
    assert.equal(nav.dataset.open, "false");
    assert.equal(nav.classList.contains("open"), false);
    assert.equal(nav.hidden, false);

    setMobileNavOpen(true);
    assert.equal(nav.hidden, false);
    assert.equal(nav.dataset.open, "true");
    setMobileNavOpen(false);
  });
});

interface FakeDomNode {
  tagName: string;
  className: string;
  textContent: string;
  title: string;
  hidden: boolean;
  disabled: boolean;
  type: string;
  dataset: Record<string, string | undefined>;
  attrs: Map<string, string>;
  childNodes: FakeDomNode[];
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  append: (...nodes: FakeDomNode[]) => void;
  appendChild: (node: FakeDomNode) => FakeDomNode;
  replaceChildren: (...nodes: FakeDomNode[]) => void;
  addEventListener: () => void;
}

function createFakeDomNode(tagName: string, textContent = ""): FakeDomNode {
  const node: FakeDomNode = {
    tagName: tagName.toUpperCase(),
    className: "",
    textContent,
    title: "",
    hidden: false,
    disabled: false,
    type: "",
    dataset: {},
    attrs: new Map(),
    childNodes: [],
    setAttribute: (k, v) => {
      node.attrs.set(k, v);
      if (k === "title") node.title = v;
    },
    getAttribute: (k) => node.attrs.get(k) ?? null,
    append: (...nodes) => {
      node.childNodes.push(...nodes);
    },
    appendChild: (child) => {
      node.childNodes.push(child);
      return child;
    },
    replaceChildren: (...nodes) => {
      node.childNodes = [...nodes];
    },
    addEventListener: () => void 0,
  };
  return node;
}

function collectNodes(root: FakeDomNode): FakeDomNode[] {
  const out: FakeDomNode[] = [root];
  for (const child of root.childNodes) out.push(...collectNodes(child));
  return out;
}

test("run cards sort every shared run status token into the bucket the outcome strip counts", () => {
  const buckets = Object.fromEntries(
    Object.entries(RUN_STATUS_TOKENS).map(([kind, tokens]) => [
      kind,
      [...new Set(tokens.map((token) => liveCardsMod.normalizeRunStatusBucket(token)))],
    ]),
  );
  assert.deepEqual(buckets, {
    ok: ["completed"],
    wait: ["waiting-human"],
    active: ["running"],
    fail: ["failed"],
    skip: ["skipped"],
    cancel: ["cancelled"],
  });
  assert.equal(liveCardsMod.statusTone("cancel"), "neutral");
});

test("live-cards.js ages stale active transitions, shortens Inspect button labels, adds timestamps, and wraps disabled artifact tooltips", () => {
  const nowMs = Date.parse("2026-12-21T09:00:00Z");
  const recentRunning = liveCardsMod.describeTransitionBadge(
    { status: "running", timestamp: "2026-12-21T08:58:00Z" },
    nowMs,
  );
  assert.deepEqual(recentRunning, { tone: "info", label: "Running", stale: false });

  const staleRunning = liveCardsMod.describeTransitionBadge(
    { status: "running", timestamp: "2026-12-21T08:40:00Z" },
    nowMs,
  );
  assert.deepEqual(staleRunning, { tone: "neutral", label: "Started (past)", stale: true });

  const staleWaiting = liveCardsMod.describeTransitionBadge(
    { status: "waiting-human", timestamp: "2026-12-21T08:40:00Z" },
    nowMs,
  );
  assert.deepEqual(staleWaiting, { tone: "neutral", label: "Held (past)", stale: true });

  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  g.document = {
    createElement: (tag: string) => createFakeDomNode(tag),
    createTextNode: (text: string) => createFakeDomNode("#text", text),
  };
  try {
    const longRunId = "acme-very-long-repository-name-pull-request-review-20261221-998877";
    const evCard = liveCardsMod.buildEventCard(
      {
        eventType: "stage.started",
        status: "running",
        repository: "acme/app",
        stage: "review",
        timestamp: "2026-12-20T00:00:00Z",
        runRef: { id: longRunId, runner: "github-actions" },
      },
      { visible: true },
    );
    const evNodes = collectNodes(evCard);
    const inspectBtn = evNodes.find(
      (n) => n.tagName === "BUTTON" && n.getAttribute("data-inspect-run") === longRunId,
    );
    assert.ok(inspectBtn);
    assert.equal(inspectBtn.textContent, "Inspect run");
    assert.equal(inspectBtn.getAttribute("title"), `Inspect ${longRunId}`);
    assert.equal(inspectBtn.getAttribute("aria-label"), `Inspect run ${longRunId}`);
    assert.ok(
      evNodes.some(
        (n) => n.className === "badge badge-neutral" && n.textContent === "Started (past)",
      ),
    );

    let formatted = false;
    const runCard = createFakeDomNode("div");
    liveCardsMod.populateRunCard(
      runCard,
      {
        runId: longRunId,
        status: "completed",
        repository: "acme/app",
        stage: "review",
        recordedAt: "2026-12-21T08:30:00Z",
        hasTranscript: false,
        hasResult: true,
      },
      () => {
        formatted = true;
      },
    );
    assert.equal(formatted, true);
    const runNodes = collectNodes(runCard);
    const timeEl = runNodes.find((n) => n.tagName === "TIME");
    assert.ok(timeEl);
    assert.equal(timeEl.getAttribute("datetime"), "2026-12-21T08:30:00Z");
    const disabledWrap = runNodes.find(
      (n) =>
        n.tagName === "SPAN" &&
        n.title.includes("--artifacts-dir") &&
        n.childNodes.some((c) => c.tagName === "BUTTON" && c.disabled),
    );
    assert.ok(
      disabledWrap,
      "disabled Transcript button should be wrapped in a tooltip-bearing span",
    );
    const enabledResultBtn = runNodes.find(
      (n) => n.tagName === "BUTTON" && n.textContent === "Result" && !n.disabled,
    );
    assert.ok(enabledResultBtn);
    assert.equal(enabledResultBtn.getAttribute("data-inspect-repo"), "acme/app");

    assert.equal(liveCardsMod.normalizeRunStatusBucket("failure"), "failed");
    assert.equal(liveCardsMod.normalizeRunStatusBucket("timed_out"), "failed");
    assert.equal(liveCardsMod.normalizeRunStatusBucket("success"), "completed");
    assert.equal(liveCardsMod.normalizeRunStatusBucket("pass"), "completed");
    assert.equal(liveCardsMod.normalizeRunStatusBucket("skip"), "skipped");
    assert.equal(liveCardsMod.normalizeRunStatusBucket("cancellation"), "cancelled");
    assert.equal(liveCardsMod.statusTone("failure"), "danger");
    assert.equal(liveCardsMod.statusTone("success"), "ok");
    assert.equal(liveCardsMod.statusTone("skip"), "neutral");

    const built = liveCardsMod.buildInspectorResultSummary({
      status: "waiting-human",
      stage: "pr-pipeline",
      repository: "acme/app",
      source: "github-actions",
      durationMs: 171_000,
      spanDurationMs: 8_200,
      jobCount: 3,
      spanCount: 2,
      runUrl: "https://github.com/acme/app/actions/runs/50821117742",
    });
    const summaryText = collectNodes(built.summary)
      .map((n) => n.textContent)
      .join(" ");
    assert.match(summaryText, /Waiting human/u);
    assert.match(summaryText, /171\.0s \(3 jobs\)/u);
    assert.match(summaryText, /Trace Span Duration/u);
    assert.match(summaryText, /8\.2s/u);
    assert.match(summaryText, /acme\/app/u);
    assert.match(summaryText, /GitHub Actions \+ telemetry/u);
    assert.match(summaryText, /GitHub Jobs/u);
    const linkNodes = collectNodes(built.links).filter((n) => n.tagName === "A");
    assert.equal(linkNodes.length, 1);
    assert.equal(linkNodes[0]?.textContent, "GitHub Run");

    const withHarness = liveCardsMod.buildInspectorResultSummary({
      status: "completed",
      stage: "code-review",
      model: "sonnet",
      modelsUsed: ["claude-sonnet-exact"],
      durationMs: 45_000,
      harnessProblemsCount: 2,
      harnessProblems: [
        "stale doc link",
        { category: "tool-missing", tool: "rg", silentFailure: true, summary: "tool exited 1" },
      ],
      discloseLimits: {
        maxTurns: true,
        timeoutMs: 60_000,
        startedAt: "2026-12-27T10:00:00Z",
        deadlineAt: "2026-12-27T10:01:00Z",
        notice: "1m cap",
      },
    });
    const harnessText = collectNodes(withHarness.summary)
      .map((n) => n.textContent)
      .join(" ");
    assert.match(harnessText, /claude-sonnet-exact/u);
    assert.match(harnessText, /Harness problems/u);
    assert.match(
      harnessText,
      /2: stale doc link · \[tool-missing\/rg\] tool exited 1 \(silent failure\)/u,
    );
    assert.match(harnessText, /Limit disclosure/u);
    assert.match(
      harnessText,
      /maxTurns: on · timeout: 60\.0s · elapsed 45\.0s \/ 60\.0s \(75%\) · deadline: 2026-12-27T10:01:00Z · 1m cap/u,
    );

    const violationSummary = liveCardsMod.buildInspectorResultSummary({
      status: "failed",
      stage: "work-triage",
      durationMs: 90_000,
      harnessProblemsCount: 3,
      discloseLimits: { startedAt: "2026-12-27T10:00:00Z", deadlineAt: "2026-12-27T10:01:00Z" },
    });
    const violationText = collectNodes(violationSummary.summary)
      .map((n) => n.textContent)
      .join(" ");
    assert.match(violationText, /3 \(contract violation: count reported without problem text\)/u);
    assert.match(violationText, /elapsed 90\.0s \/ 60\.0s \(150%, exceeded\)/u);

    const warnCard = createFakeDomNode("div");
    liveCardsMod.populateRunCard(warnCard, {
      runId: "run-hp-card",
      status: "completed",
      harnessProblemsCount: 2,
      hasResult: true,
      hasTranscript: false,
    });
    const warnBadge = collectNodes(warnCard).find(
      (n) => n.tagName === "SPAN" && n.textContent === "2 harness problems",
    );
    assert.ok(warnBadge, "run card should surface harness problem count badge");
  } finally {
    g.document = prevDoc;
  }
});

test("hil-validation integer inputs differ only on missing and empty values and report field errors", () => {
  const g = globalThis as Record<string, unknown>;
  const saved = {
    document: g.document,
    HTMLElement: g.HTMLElement,
    HTMLInputElement: g.HTMLInputElement,
  };
  class FakeInput extends FakeElement {
    override id = "num";
    value = "";
  }
  const errorEl = new FakeElement() as FakeElement & { textContent: string };
  errorEl.id = "num-error";
  g.HTMLElement = FakeElement;
  g.HTMLInputElement = FakeInput;
  g.document = { getElementById: () => errorEl };
  try {
    const check = (validate: HilValidationModule["validateOptionalIntInput"], value: string) => {
      const input = new FakeInput();
      input.value = value;
      const { ok, value: parsed } = validate(input, "PR number");
      return [ok, parsed, errorEl.textContent, input.getAttribute("aria-invalid")];
    };
    const invalid = [false, null, "PR number must be a positive integer (e.g. 42).", "true"];
    const { validateOptionalIntInput, validateRequiredIntInput } = hilMod;

    assert.deepEqual(validateOptionalIntInput(null, "PR number"), { ok: true, value: null });
    assert.deepEqual(check(validateOptionalIntInput, "  "), [true, null, "", "false"]);
    assert.deepEqual(check(validateOptionalIntInput, "x"), invalid);
    assert.deepEqual(check(validateOptionalIntInput, " #42 "), [true, 42, "", "false"]);

    assert.deepEqual(validateRequiredIntInput(null, "PR number"), { ok: false, value: null });
    assert.deepEqual(check(validateRequiredIntInput, "  "), [
      false,
      null,
      "PR number is required.",
      "true",
    ]);
    assert.deepEqual(check(validateRequiredIntInput, "x"), invalid);
    assert.deepEqual(check(validateRequiredIntInput, " #42 "), [true, 42, "", "false"]);
  } finally {
    Object.assign(g, saved);
  }
});

test("hil-validation session errors and feedback banners end with a button that runs its action", () => {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const clicks = new Map<FakeDomNode, () => void>();
  g.document = {
    createElement: (tag: string) => {
      const node = createFakeDomNode(tag);
      const addEventListener = (type: string, run: () => void) => {
        if (type === "click") clicks.set(node, run);
      };
      return Object.assign(node, { addEventListener });
    },
    createTextNode: (text: string) => createFakeDomNode("#text", text),
  };
  try {
    const ran: string[] = [];
    const session = createFakeDomNode("p");
    hilMod.renderSessionError(session, "offline", () => ran.push("retry"));
    const banner = createFakeDomNode("p");
    hilMod.renderFeedbackBanner(banner, "Saved", "ok", {
      action: { label: "Undo", onClick: () => ran.push("undo") },
    });
    const buttons = [session, banner].map((root) => root.childNodes.at(-1));
    assert.deepEqual(
      buttons.map((node) => [node?.tagName, node?.type, node?.textContent]),
      [
        ["BUTTON", "button", "Retry"],
        ["BUTTON", "button", "Undo"],
      ],
    );
    for (const node of buttons) if (node) clicks.get(node)?.();
    assert.deepEqual(ran, ["retry", "undo"]);
  } finally {
    g.document = prevDoc;
  }
});

interface FakeKeyEvent {
  readonly key: string;
  readonly isComposing: boolean;
  readonly keyCode: number;
  defaultPrevented: boolean;
  preventDefault: () => void;
}

class FakeSheetElement extends FakeElement {
  closeLink: FakeElement | null = null;
  querySelector(sel: string): FakeElement | null {
    if (sel.includes("#item-inspector-close") || sel.includes("Close item details")) {
      return this.closeLink;
    }
    return null;
  }
}

class FakeClickableElement extends FakeElement {
  clicks = 0;
  click(): void {
    this.clicks += 1;
  }
}

function createEscapeHarness() {
  const winCapture: ((ev: FakeKeyEvent) => void)[] = [];
  const docBubble: ((ev: FakeKeyEvent) => void)[] = [];
  const sheet = new FakeSheetElement();
  const closeLink = new FakeClickableElement();
  sheet.closeLink = closeLink;
  const expandBtn = new FakeElement();
  expandBtn.setAttribute("aria-pressed", "true");
  const split = new FakeElement();
  split.classList.add("focus-expanded");
  const dialog = new FakeDialogElement();
  const rowMenu = new FakeElement();
  rowMenu.id = "row-action-menu";
  rowMenu.hidden = true;
  const labelPanel = new FakeElement();
  labelPanel.id = "label-picker-panel";
  labelPanel.hidden = true;
  const labelTrigger = new FakeElement();
  labelTrigger.id = "label-picker-trigger";
  labelTrigger.setAttribute("aria-expanded", "false");
  const wfPanel = new FakeElement();
  wfPanel.id = "workflow-picker-panel";
  wfPanel.hidden = true;
  const wfTrigger = new FakeElement();
  wfTrigger.id = "workflow-picker-trigger";
  wfTrigger.setAttribute("aria-expanded", "false");
  const byIdMap = new Map<string, FakeElement>([
    ["item-inspector-sheet", sheet],
    ["item-inspector-expand", expandBtn],
    ["row-action-menu", rowMenu],
    ["label-picker-panel", labelPanel],
    ["label-picker-trigger", labelTrigger],
    ["workflow-picker-panel", wfPanel],
    ["workflow-picker-trigger", wfTrigger],
  ]);

  const dispatchEscape = () => {
    const ev: FakeKeyEvent = {
      key: "Escape",
      isComposing: false,
      keyCode: 27,
      defaultPrevented: false,
      preventDefault() {
        ev.defaultPrevented = true;
      },
    };
    for (const fn of winCapture) fn(ev);
    for (const fn of docBubble) fn(ev);
    return ev;
  };

  return {
    winCapture,
    docBubble,
    sheet,
    closeLink,
    expandBtn,
    split,
    dialog,
    rowMenu,
    labelPanel,
    labelTrigger,
    wfPanel,
    wfTrigger,
    byIdMap,
    dispatchEscape,
  };
}

test("Escape closes layered UI in strict order: modal/popover -> inline picker -> focus-expanded -> inspector sheet", () => {
  const g = globalThis as Record<string, unknown>;
  const saved = {
    HTMLElement: g.HTMLElement,
    HTMLDialogElement: g.HTMLDialogElement,
    Element: g.Element,
    document: g.document,
    window: g.window,
  };
  const h = createEscapeHarness();
  const docEl = new FakeElement();
  g.HTMLElement = FakeElement;
  g.HTMLDialogElement = FakeDialogElement;
  g.Element = FakeElement;
  g.window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    matchMedia: () => ({ matches: false }),
    addEventListener: (type: string, fn: (ev: FakeKeyEvent) => void, capture?: boolean) => {
      if (type === "keydown" && capture) h.winCapture.push(fn);
    },
  };
  g.document = {
    documentElement: docEl,
    activeElement: null,
    getElementById: (id: string) => h.byIdMap.get(id) ?? null,
    querySelector: (sel: string) => {
      if (sel === ".workspace-split.focus-expanded") {
        return h.split.classList.contains("focus-expanded") ? h.split : null;
      }
      if (sel.includes("dialog[open]")) return h.dialog.open ? h.dialog : null;
      return null;
    },
    querySelectorAll: (sel: string) => (sel.includes("#row-action-menu") ? [h.rowMenu] : []),
    addEventListener: (type: string, fn: (ev: FakeKeyEvent) => void) => {
      if (type === "keydown") h.docBubble.push(fn);
    },
  };

  try {
    overlaysMod.initOverlays();
    entityInspectorMod.initEntityInspector();

    overlaysMod.openOverlay({ id: "shortcuts-modal", el: h.dialog, modal: true });
    assert.equal(h.dialog.open, true);
    const evModal = h.dispatchEscape();
    assert.equal(evModal.defaultPrevented, true);
    assert.equal(h.dialog.open, false);
    assert.equal(overlaysMod.isOverlayOpen("shortcuts-modal"), false);
    assert.equal(h.split.classList.contains("focus-expanded"), true);
    assert.equal(h.closeLink.clicks, 0);

    h.rowMenu.hidden = false;
    const evPopover = h.dispatchEscape();
    assert.equal(evPopover.defaultPrevented, true);
    assert.equal(h.rowMenu.hidden, true);
    assert.equal(h.split.classList.contains("focus-expanded"), true);
    assert.equal(h.closeLink.clicks, 0);

    h.labelPanel.hidden = false;
    h.labelTrigger.setAttribute("aria-expanded", "true");
    const evLabel = h.dispatchEscape();
    assert.equal(evLabel.defaultPrevented, true);
    assert.equal(h.labelPanel.hidden, true);
    assert.equal(h.labelTrigger.getAttribute("aria-expanded"), "false");
    assert.equal(h.labelTrigger.focused, true);
    assert.equal(h.split.classList.contains("focus-expanded"), true);
    assert.equal(h.closeLink.clicks, 0);

    h.wfPanel.hidden = false;
    h.wfTrigger.setAttribute("aria-expanded", "true");
    const evWf = h.dispatchEscape();
    assert.equal(evWf.defaultPrevented, true);
    assert.equal(h.wfPanel.hidden, true);
    assert.equal(h.wfTrigger.getAttribute("aria-expanded"), "false");
    assert.equal(h.wfTrigger.focused, true);
    assert.equal(h.split.classList.contains("focus-expanded"), true);
    assert.equal(h.closeLink.clicks, 0);

    const evExpand = h.dispatchEscape();
    assert.equal(evExpand.defaultPrevented, true);
    assert.equal(h.split.classList.contains("focus-expanded"), false);
    assert.equal(h.expandBtn.getAttribute("aria-pressed"), "false");
    assert.equal(h.closeLink.clicks, 0);

    const evSheet = h.dispatchEscape();
    assert.equal(evSheet.defaultPrevented, true);
    assert.equal(h.closeLink.clicks, 1);

    h.sheet.hidden = true;
    const evIdle = h.dispatchEscape();
    assert.equal(evIdle.defaultPrevented, false);
    assert.equal(h.closeLink.clicks, 1);
  } finally {
    Object.assign(g, saved);
  }
});

class FakePopoverTrigger extends FakeElement {
  override closest(sel?: string): FakeElement | null {
    return sel?.includes("[data-popover-trigger]") ? this : null;
  }
}

test("switching Live -> Customize -> #system-status-popover -> Escape keeps popover state deterministic", () => {
  const g = globalThis as Record<string, unknown>;
  const saved = {
    HTMLElement: g.HTMLElement,
    HTMLDialogElement: g.HTMLDialogElement,
    document: g.document,
    window: g.window,
  };
  const livePop = Object.assign(new FakeElement(), { id: "live-popover", hidden: true });
  const custPop = Object.assign(new FakeElement(), { id: "customize-popover", hidden: true });
  const sysPop = Object.assign(new FakeElement(), { id: "system-status-popover", hidden: true });
  const makeTrigger = (id: string, targetPop: string) => {
    const t = new FakePopoverTrigger();
    t.id = id;
    t.setAttribute("data-popover-trigger", targetPop);
    t.setAttribute("aria-expanded", "false");
    return t;
  };
  const liveBtn = makeTrigger("collection-toggle", "live-popover");
  const custBtn = makeTrigger("customize-toggle", "customize-popover");
  const sysBtn = makeTrigger("system-status-trigger", "system-status-popover");
  const byIdMap = new Map<string, FakeElement>([
    ["live-popover", livePop],
    ["customize-popover", custPop],
    ["system-status-popover", sysPop],
  ]);
  const pops = [livePop, custPop, sysPop];
  const triggers = [liveBtn, custBtn, sysBtn];
  g.HTMLElement = FakeElement;
  g.HTMLDialogElement = FakeDialogElement;
  g.window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    matchMedia: () => ({ matches: false }),
  };
  g.document = {
    documentElement: new FakeElement(),
    activeElement: null,
    getElementById: (id: string) => byIdMap.get(id) ?? null,
    querySelector: () => null,
    querySelectorAll: (sel: string) => {
      if (sel.includes("[data-popover]")) return pops;
      if (sel.includes("[data-popover-trigger]")) return triggers;
      return [];
    },
  };
  const click = (btn: FakePopoverTrigger) =>
    overlaysMod.handleOverlayTriggerClick(btn, { preventDefault: () => void 0 });

  try {
    assert.equal(click(liveBtn), true);
    assert.equal(livePop.hidden, false);
    assert.equal(liveBtn.getAttribute("aria-expanded"), "true");

    assert.equal(click(custBtn), true);
    assert.equal(livePop.hidden, true);
    assert.equal(livePop.dataset.transitioning, undefined);
    assert.equal(custPop.hidden, false);
    assert.equal(custBtn.getAttribute("aria-expanded"), "true");
    assert.equal(liveBtn.getAttribute("aria-expanded"), "false");

    assert.equal(click(sysBtn), true);
    assert.equal(custPop.hidden, true);
    assert.equal(custPop.dataset.transitioning, undefined);
    assert.equal(sysPop.hidden, false);
    assert.equal(sysPop.dataset.transitioning, undefined);
    assert.equal(sysBtn.getAttribute("aria-expanded"), "true");
    assert.equal(overlaysMod.isOverlayOpen("system-status-popover"), true);

    assert.equal(overlaysMod.closeTopOverlay({ immediate: true }), true);
    assert.equal(sysPop.hidden, true);
    assert.equal(sysBtn.getAttribute("aria-expanded"), "false");
    assert.equal(overlaysMod.isOverlayOpen("system-status-popover"), false);

    assert.equal(click(sysBtn), true);
    assert.equal(sysPop.hidden, false);
    assert.equal(sysBtn.getAttribute("aria-expanded"), "true");
    overlaysMod.closeAllPopovers({ immediate: true });
    assert.equal(sysPop.hidden, true);
  } finally {
    Object.assign(g, saved);
  }
});

test("isSameCanonicalRoute treats default hub/tab aliases as identical and distinct views as different", () => {
  const u = (s: string) => new URL(s, "http://127.0.0.1:8775");
  assert.equal(
    shortcutsMod.isSameCanonicalRoute(u("/?view=sessions"), u("/?view=sessions&tab=workspace")),
    true,
  );
  assert.equal(shortcutsMod.isSameCanonicalRoute(u("/"), u("/?view=needs-you")), true);
  assert.equal(
    shortcutsMod.isSameCanonicalRoute(u("/?view=system"), u("/?view=system&tab=incidents")),
    true,
  );
  assert.equal(
    shortcutsMod.isSameCanonicalRoute(
      u("/?view=sessions&repo=acme/web"),
      u("/?view=needs-you&repo=acme/web"),
    ),
    false,
  );
  assert.equal(
    shortcutsMod.isSameCanonicalRoute(u("/?view=needs-you"), u("/?view=needs-you&open=pr:1")),
    false,
  );
});
