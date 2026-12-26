#!/usr/bin/env node

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { isPlainObject, tryParseJson } from "../src/shared/guards.ts";

const CI_PLAYWRIGHT_IMAGE =
  process.env.STATEFUL_VERIFY_IMAGE ||
  "ghcr.io/melodic-software/ci-playwright@sha256:e05fe7403907a5449be66166abb6a9d825796d0d7c0f15f29eb97e9d9a5a7e42";

const EXPECTED_CAPABILITIES = [
  "simplify-code",
  "tidy-code",
  "scan-architecture",
  "doc-ablation",
  "retro-audit",
  "perf-hill-climb",
];

interface CheckSummary {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

interface CdpMessage {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly message?: string };
}

interface LayoutMetrics {
  readonly theme: string;
  readonly activeTab: string;
  readonly docOverflow: number;
  readonly clippedTables: readonly string[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findChromeInRoot(root: string): string | null {
  if (!fs.existsSync(root)) return null;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("chromium")) continue;
    for (const rel of [
      "chrome-linux64/chrome",
      "chrome-linux/chrome",
      "chrome-linux64/headless_shell",
      "chrome-linux/headless_shell",
    ]) {
      const candidate = path.join(root, entry.name, rel);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function resolveChromiumBinary(): string | null {
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) {
    return process.env.CHROME_BIN;
  }
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    "/ms-playwright",
    path.join(os.homedir(), ".cache", "ms-playwright"),
    "/opt/playwright-browsers",
  ].filter((v): v is string => Boolean(v));
  for (const root of roots) {
    const found = findChromeInRoot(root);
    if (found) return found;
  }
  return null;
}

function resolveCommandPath(name: string): string | null {
  const probe = spawnSync("which", [name], { encoding: "utf8" });
  if (probe.status !== 0) return null;
  const resolved = probe.stdout.trim();
  return resolved.length > 0 ? resolved : null;
}

function delegateToContainer(dockerBin: string, evidenceDir: string): number {
  fs.mkdirSync(evidenceDir, { recursive: true });
  const userArgs: string[] = [];
  if (
    typeof process.getuid === "function" &&
    typeof process.getgid === "function" &&
    process.getuid() !== 0
  ) {
    userArgs.push("--user", `${process.getuid()}:${process.getgid()}`);
  }
  const args = [
    "run",
    "--rm",
    "--init",
    "--ipc=host",
    ...userArgs,
    "-e",
    "HOME=/tmp",
    "-e",
    "STATEFUL_VERIFY_IN_CONTAINER=1",
    "-e",
    "STATEFUL_VERIFY_EVIDENCE_DIR=/evidence",
    "-e",
    `STATEFUL_VERIFY_MODE=${process.env.STATEFUL_VERIFY_MODE ?? "web"}`,
    "-v",
    `${process.cwd()}:/work:ro`,
    "-v",
    `${evidenceDir}:/evidence`,
    "-w",
    "/work",
    CI_PLAYWRIGHT_IMAGE,
    "node",
    "/work/scripts/verify-stateful.ts",
  ];
  const res = spawnSync(dockerBin, args, { stdio: "inherit" });
  return res.status ?? 1;
}

async function startDemoServer(): Promise<{
  readonly proc: ChildProcess;
  readonly baseUrl: string;
}> {
  const proc = spawn(
    process.execPath,
    [
      "bin/automation-console.mjs",
      "dashboard",
      "--serve",
      "--demo",
      "--hil-repo",
      "acme/alpha",
      "--host",
      "127.0.0.1",
      "--port",
      "0",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const baseUrl = await new Promise<string>((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for demo server startup. Output: ${buffer}`));
    }, 15_000);
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const match = /http:\/\/127\.0\.0\.1:\d+/u.exec(buffer);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    };
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);
    proc.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Demo server exited early (${String(code)}): ${buffer}`));
    });
  });
  return { proc, baseUrl };
}

async function verifyHttpContracts(baseUrl: string, checks: CheckSummary[]): Promise<void> {
  const homeRes = await fetch(`${baseUrl}/`);
  const homeCc = homeRes.headers.get("cache-control") ?? "";
  const homeCsp = homeRes.headers.get("content-security-policy") ?? "";
  const homeNosniff = homeRes.headers.get("x-content-type-options") ?? "";
  const homeOk =
    homeRes.status === 200 &&
    homeCc.includes("no-cache") &&
    homeNosniff === "nosniff" &&
    homeCsp.includes("media-src 'self'") &&
    !homeCsp.includes("unsafe-inline");
  checks.push({
    name: "http-root-headers",
    ok: homeOk,
    detail: `status=${homeRes.status} cc=${homeCc} nosniff=${homeNosniff}`,
  });

  const stateRes = await fetch(`${baseUrl}/api/state`);
  const stateCc = stateRes.headers.get("cache-control") ?? "";
  checks.push({
    name: "http-api-state",
    ok: stateRes.status === 200 && stateCc.includes("no-store"),
    detail: `status=${stateRes.status} cc=${stateCc}`,
  });

  const healthRes = await fetch(`${baseUrl}/healthz`);
  checks.push({
    name: "http-healthz",
    ok: healthRes.status === 200,
    detail: `status=${healthRes.status}`,
  });
}

class CdpSession {
  readonly #ws: WebSocket;
  readonly #pending = new Map<
    number,
    {
      readonly resolve: (val: Record<string, unknown>) => void;
      readonly reject: (err: Error) => void;
    }
  >();
  readonly #listeners = new Map<string, Array<(params: Record<string, unknown>) => void>>();
  #nextId = 1;

  constructor(ws: WebSocket) {
    this.#ws = ws;
    ws.addEventListener("message", (event) => this.#handleMessage(String(event.data)));
    ws.addEventListener("close", () => this.#rejectAllPending("CDP WebSocket closed unexpectedly"));
    ws.addEventListener("error", () => this.#rejectAllPending("CDP WebSocket error"));
  }

  #rejectAllPending(reason: string): void {
    const err = new Error(reason);
    for (const entry of this.#pending.values()) {
      entry.reject(err);
    }
    this.#pending.clear();
  }

  #handleMessage(raw: string): void {
    const res = tryParseJson(raw);
    if (!res.ok || !isPlainObject(res.value)) return;
    const msg = res.value as CdpMessage;
    if (typeof msg.id === "number") {
      this.#resolvePending(msg);
      return;
    }
    if (typeof msg.method === "string") {
      for (const handler of this.#listeners.get(msg.method) ?? []) {
        handler(msg.params ?? {});
      }
    }
  }

  #resolvePending(msg: CdpMessage): void {
    const id = msg.id;
    if (id === undefined) return;
    const entry = this.#pending.get(id);
    if (!entry) return;
    this.#pending.delete(id);
    if (msg.error) entry.reject(new Error(msg.error.message ?? "CDP error"));
    else entry.resolve(msg.result ?? {});
  }

  on(method: string, handler: (params: Record<string, unknown>) => void): () => void {
    const list = this.#listeners.get(method) ?? [];
    list.push(handler);
    this.#listeners.set(method, list);
    return () => {
      const current = this.#listeners.get(method);
      if (!current) return;
      const idx = current.indexOf(handler);
      if (idx >= 0) current.splice(idx, 1);
    };
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.#nextId;
    this.#nextId += 1;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    const exc = res.exceptionDetails;
    if (isPlainObject(exc)) {
      throw new Error(`Page evaluate exception: ${String(exc.text ?? "unknown")}`);
    }
    const remote = isPlainObject(res.result) ? res.result : {};
    return remote.value as T;
  }

  async setViewport(width: number, height: number): Promise<void> {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }

  async navigate(url: string): Promise<void> {
    let settled = false;
    let unsubDom = () => {};
    let unsubLoad = () => {};
    const loaded = new Promise<void>((resolve) => {
      const done = () => {
        if (settled) return;
        settled = true;
        unsubDom();
        unsubLoad();
        resolve();
      };
      unsubDom = this.on("Page.domContentEventFired", done);
      unsubLoad = this.on("Page.loadEventFired", done);
    });
    await this.send("Page.navigate", { url });
    await Promise.race([loaded, sleep(2_500)]);
    unsubDom();
    unsubLoad();
    await sleep(300);
  }

  async screenshot(outFile: string): Promise<void> {
    const res = await this.send("Page.captureScreenshot", { format: "png" });
    const data = typeof res.data === "string" ? res.data : "";
    fs.writeFileSync(outFile, Buffer.from(data, "base64"));
  }

  close(): void {
    this.#ws.close();
  }
}

async function launchChromium(
  chromeBin: string,
  profileDir: string,
): Promise<{
  readonly proc: ChildProcess;
  readonly debugPort: number;
}> {
  const proc = spawn(
    chromeBin,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--disable-background-networking",
      "--no-first-run",
      "--remote-debugging-port=0",
      "--window-size=1440,900",
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const debugPort = await new Promise<number>((resolve, reject) => {
    let stderrBuf = "";
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chromium DevTools port: ${stderrBuf}`));
    }, 15_000);
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
      const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//u.exec(stderrBuf);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    proc.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chromium exited early (${String(code)}): ${stderrBuf}`));
    });
  });
  return { proc, debugPort };
}

async function resolvePageTargetWsUrl(debugPort: number): Promise<string> {
  const targetsRes = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
  const parsed = tryParseJson(await targetsRes.text());
  const list = parsed.ok && Array.isArray(parsed.value) ? parsed.value : [];
  const existing = list.find(
    (entry) =>
      isPlainObject(entry) &&
      entry.type === "page" &&
      typeof entry.webSocketDebuggerUrl === "string",
  ) as { readonly webSocketDebuggerUrl: string } | undefined;
  if (existing) return existing.webSocketDebuggerUrl;
  const createdRes = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, {
    method: "PUT",
  });
  const created = tryParseJson(await createdRes.text());
  if (
    created.ok &&
    isPlainObject(created.value) &&
    typeof created.value.webSocketDebuggerUrl === "string"
  ) {
    return created.value.webSocketDebuggerUrl;
  }
  throw new Error("No Chromium page target available via DevTools");
}

async function connectPageSession(debugPort: number): Promise<CdpSession> {
  const wsUrl = await resolvePageTargetWsUrl(debugPort);
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("CDP WebSocket open failed")), {
      once: true,
    });
  });
  const cdp = new CdpSession(ws);
  await Promise.all([
    cdp.send("Page.enable"),
    cdp.send("Runtime.enable"),
    cdp.send("Log.enable"),
    cdp.send("Network.enable"),
  ]);
  return cdp;
}

const EXPECTED_OFFLINE_403_RE =
  /\/api\/(?:terminal-profile|plugin-profiles|harnesses|sessions|entity\/)/u;

function attachRuntimeWatchers(
  cdp: CdpSession,
  errors: {
    readonly pageErrors: string[];
    readonly consoleErrors: string[];
    readonly networkErrors: string[];
    readonly expectedOffline403s: string[];
  },
): void {
  cdp.on("Runtime.exceptionThrown", (params) => {
    const details = isPlainObject(params.exceptionDetails) ? params.exceptionDetails : {};
    errors.pageErrors.push(String(details.text ?? "Runtime exception"));
  });
  cdp.on("Runtime.consoleAPICalled", (params) => {
    if (params.type !== "error") return;
    const args = Array.isArray(params.args) ? params.args : [];
    const text = args
      .map((a) => (isPlainObject(a) ? String(a.value ?? a.description ?? "") : ""))
      .join(" ");
    errors.consoleErrors.push(text || "console.error");
  });
  cdp.on("Log.entryAdded", (params) => {
    const entry = isPlainObject(params.entry) ? params.entry : {};
    if (entry.level !== "error") return;
    const source = String(entry.source ?? "log");
    const text = String(entry.text ?? "");
    const url = String(entry.url ?? "");
    if (source === "network" && text.includes("403") && EXPECTED_OFFLINE_403_RE.test(url)) {
      return;
    }
    errors.consoleErrors.push(`${source}: ${text}`);
  });
  cdp.on("Network.responseReceived", (params) => {
    const response = isPlainObject(params.response) ? params.response : {};
    const status = typeof response.status === "number" ? response.status : 0;
    const url = typeof response.url === "string" ? response.url : "";
    if (status === 403 && EXPECTED_OFFLINE_403_RE.test(url)) {
      errors.expectedOffline403s.push(`${status} ${url}`);
      return;
    }
    if (status >= 400) {
      errors.networkErrors.push(`${status} ${url}`);
    }
  });
}

async function measureLayout(cdp: CdpSession): Promise<LayoutMetrics> {
  return cdp.evaluate<LayoutMetrics>(`(() => {
    const docOverflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
    const clippedTables = [];
    for (const table of document.querySelectorAll("table")) {
      const rect = table.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const shell = table.closest(".table-shell") ?? table.parentElement;
      if (shell && table.scrollWidth > shell.clientWidth + 2) {
        clippedTables.push(\`\${table.className || "table"}:\${table.scrollWidth}>\${shell.clientWidth}\`);
      }
    }
    return {
      theme: document.documentElement.getAttribute("data-theme") ?? "",
      activeTab: (document.querySelector('.tab-btn[aria-current="page"]')?.textContent ?? "").trim(),
      docOverflow,
      clippedTables,
    };
  })()`);
}

async function checkFocusReview(
  cdp: CdpSession,
  evidenceDir: string,
  checks: CheckSummary[],
): Promise<void> {
  const opened = await cdp.evaluate<boolean>(`(() => {
    const trigger = document.querySelector("a[href*='open='], [data-pr-href], [data-menu-href]");
    if (!(trigger instanceof HTMLElement)) return false;
    trigger.click();
    return true;
  })()`);
  await sleep(450);

  const expandedState = await cdp.evaluate<{
    readonly sheetVisible: boolean;
    readonly panelOverflow: number;
    readonly focusHiddenMain: boolean;
  }>(`(async () => {
    const sheet = document.getElementById("item-inspector-sheet");
    const sheetVisible = Boolean(sheet && !sheet.hidden);
    const body = document.getElementById("inspector-body");
    const panelOverflow = body ? Math.max(0, body.scrollWidth - body.clientWidth) : 0;
    const expandBtn = document.querySelector("[data-toggle-focus-expand]");
    let focusHiddenMain = false;
    if (expandBtn instanceof HTMLElement) {
      expandBtn.click();
      await new Promise((r) => setTimeout(r, 150));
      const main = document.getElementById("main");
      focusHiddenMain = Boolean(main && getComputedStyle(main).display === "none");
    }
    return { sheetVisible, panelOverflow, focusHiddenMain };
  })()`);

  await cdp.screenshot(path.join(evidenceDir, "focus-review-1440.png"));

  const restoredMain = await cdp.evaluate<boolean>(`(async () => {
    const expandBtn = document.querySelector("[data-toggle-focus-expand]");
    if (expandBtn instanceof HTMLElement) {
      expandBtn.click();
      await new Promise((r) => setTimeout(r, 150));
    }
    const main = document.getElementById("main");
    return Boolean(main && getComputedStyle(main).display !== "none");
  })()`);

  checks.push({
    name: "focus-review-inspector",
    ok:
      opened &&
      expandedState.sheetVisible &&
      expandedState.panelOverflow === 0 &&
      expandedState.focusHiddenMain &&
      restoredMain,
    detail: `opened=${opened} sheet=${expandedState.sheetVisible} panelOverflow=${expandedState.panelOverflow} focusHidden=${expandedState.focusHiddenMain} restored=${restoredMain}`,
  });
}

async function checkAdHocModal(
  cdp: CdpSession,
  evidenceDir: string,
  checks: CheckSummary[],
): Promise<void> {
  await cdp.evaluate<void>(`(() => {
    const btn = document.getElementById("topbar-run-task-btn");
    if (btn instanceof HTMLElement) btn.click();
  })()`);
  await sleep(450);

  const modalInfo = await cdp.evaluate<{
    readonly open: boolean;
    readonly chips: readonly string[];
    readonly hasPrompt: boolean;
  }>(`(() => {
    const dlg = document.getElementById("ad-hoc-task-dialog");
    const open = Boolean(dlg instanceof HTMLDialogElement && dlg.open);
    const chips = [...document.querySelectorAll("#ad-hoc-task-dialog .cap-chip")].map(
      (el) => (el.textContent ?? "").trim(),
    );
    const hasPrompt = Boolean(document.querySelector("#ad-hoc-task-dialog textarea.ad-hoc-prompt"));
    return { open, chips, hasPrompt };
  })()`);

  await cdp.screenshot(path.join(evidenceDir, "ad-hoc-modal-1440.png"));

  await cdp.evaluate<void>(`(() => {
    const dlg = document.getElementById("ad-hoc-task-dialog");
    if (dlg instanceof HTMLDialogElement && dlg.open) dlg.close();
  })()`);
  await sleep(150);

  const missingChips = EXPECTED_CAPABILITIES.filter((cap) => !modalInfo.chips.includes(cap));
  checks.push({
    name: "ad-hoc-task-modal",
    ok: modalInfo.open && modalInfo.hasPrompt && missingChips.length === 0,
    detail: `open=${modalInfo.open} chips=${modalInfo.chips.length} missing=${missingChips.join(",")}`,
  });
}

async function walkDesktopViews(
  cdp: CdpSession,
  baseUrl: string,
  evidenceDir: string,
  checks: CheckSummary[],
): Promise<void> {
  await cdp.setViewport(1440, 900);
  await cdp.navigate(`${baseUrl}/?theme=dark`);
  const inboxDark = await measureLayout(cdp);
  await cdp.screenshot(path.join(evidenceDir, "inbox-dark-1440.png"));
  checks.push({
    name: "desktop-inbox-dark",
    ok: inboxDark.theme === "dark" && inboxDark.docOverflow === 0,
    detail: `theme=${inboxDark.theme} overflow=${inboxDark.docOverflow}`,
  });

  await checkFocusReview(cdp, evidenceDir, checks);
  await checkAdHocModal(cdp, evidenceDir, checks);

  await cdp.navigate(`${baseUrl}/?theme=light`);
  const inboxLight = await measureLayout(cdp);
  await cdp.screenshot(path.join(evidenceDir, "inbox-light-1440.png"));
  checks.push({
    name: "desktop-inbox-light",
    ok: inboxLight.theme === "light" && inboxLight.docOverflow === 0,
    detail: `theme=${inboxLight.theme} overflow=${inboxLight.docOverflow}`,
  });

  for (const [label, query, shot, expectedTab] of [
    ["desktop-sessions", "/?view=sessions&theme=dark", "sessions-1440.png", ""],
    ["desktop-runs", "/?view=runs&theme=dark", "runs-1440.png", ""],
    [
      "desktop-system-incidents",
      "/?view=system&tab=incidents&theme=dark",
      "system-1440.png",
      "Incidents",
    ],
    ["desktop-system-matrix", "/?view=system&tab=matrix&theme=dark", "", "Fleet & Levers"],
    ["desktop-system-workflows", "/?view=system&tab=workflows&theme=dark", "", "Spend & Waste"],
    ["desktop-system-targets", "/?view=system&tab=targets&theme=dark", "", "Delivery & Traces"],
    [
      "desktop-system-worktrees",
      "/?view=system&tab=worktrees&theme=dark",
      "",
      "Worktrees & Diagnostics",
    ],
  ] as const) {
    await cdp.navigate(`${baseUrl}${query}`);
    const metrics = await measureLayout(cdp);
    if (shot) await cdp.screenshot(path.join(evidenceDir, shot));
    const tabOk = !expectedTab || metrics.activeTab.startsWith(expectedTab);
    checks.push({
      name: label,
      ok: metrics.docOverflow === 0 && tabOk,
      detail: expectedTab
        ? `tab=${metrics.activeTab} overflow=${metrics.docOverflow}`
        : `overflow=${metrics.docOverflow}`,
    });
  }

  await cdp.navigate(`${baseUrl}/?view=system&tab=traces&theme=dark`);
  const m2Check = await cdp.evaluate<{
    readonly tracesTopOk: boolean;
    readonly tracesPillOk: boolean;
    readonly cmdkMatchesTraces: boolean;
    readonly cmdkMatchesConfig: boolean;
    readonly shortcutsHasDeepChords: boolean;
    readonly cls: number;
    readonly cspCount: number;
  }>(`(async () => {
    const topTab = (document.querySelector('.tab-btn[aria-current="page"]')?.textContent ?? "").trim();
    const deliveryNav = document.querySelector('nav[aria-label="Delivery views"]');
    const activePill = (deliveryNav?.querySelector('.facet-btn[aria-current="true"]')?.textContent ?? "").trim();
    const cmdBtn = document.getElementById("cmdk-trigger");
    let cmdkMatchesTraces = false;
    let cmdkMatchesConfig = false;
    if (cmdBtn instanceof HTMLElement) {
      cmdBtn.click();
      await new Promise((r) => setTimeout(r, 120));
      const inp = document.getElementById("cmdk-input");
      if (inp instanceof HTMLInputElement) {
        inp.value = "otel";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 140));
        cmdkMatchesTraces = (document.getElementById("cmdk-results")?.textContent ?? "").includes("Correlated traces");
        inp.value = "configuration";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 140));
        cmdkMatchesConfig = (document.getElementById("cmdk-results")?.textContent ?? "").includes("Configuration");
      }
      document.getElementById("cmdk-close")?.click();
      await new Promise((r) => setTimeout(r, 80));
    }
    const shortcutsText = document.getElementById("shortcuts-dialog")?.textContent ?? "";
    const shortcutsHasDeepChords = shortcutsText.includes("Fleet & Levers") && shortcutsText.includes("Collection health");
    const cls = Number(window.__acClsTotal ?? 0);
    const cspCount = Array.isArray(window.__acCspViolations) ? window.__acCspViolations.length : 0;
    return {
      tracesTopOk: topTab === "Delivery & Traces",
      tracesPillOk: activePill === "Correlated traces",
      cmdkMatchesTraces,
      cmdkMatchesConfig,
      shortcutsHasDeepChords,
      cls,
      cspCount,
    };
  })()`);
  checks.push({
    name: "m2-traces-cmdk-shortcuts-cls-csp",
    ok:
      m2Check.tracesTopOk &&
      m2Check.tracesPillOk &&
      m2Check.cmdkMatchesTraces &&
      m2Check.cmdkMatchesConfig &&
      m2Check.shortcutsHasDeepChords &&
      m2Check.cls <= 0.01 &&
      m2Check.cspCount === 0,
    detail: `tracesTop=${m2Check.tracesTopOk} tracesPill=${m2Check.tracesPillOk} cmdkTraces=${m2Check.cmdkMatchesTraces} cmdkConfig=${m2Check.cmdkMatchesConfig} chords=${m2Check.shortcutsHasDeepChords} cls=${m2Check.cls.toFixed(4)} csp=${m2Check.cspCount}`,
  });

  await cdp.send("Emulation.setEmulatedMedia", {
    features: [{ name: "forced-colors", value: "active" }],
  });
  await cdp.navigate(`${baseUrl}/?view=needs-you&theme=dark`);
  const forcedMetrics = await measureLayout(cdp);
  await cdp.send("Emulation.setEmulatedMedia", { features: [] });
  checks.push({
    name: "m2-forced-colors",
    ok: forcedMetrics.docOverflow === 0,
    detail: `overflow=${forcedMetrics.docOverflow}`,
  });
}

async function walkNarrowViews(
  cdp: CdpSession,
  baseUrl: string,
  evidenceDir: string,
  checks: CheckSummary[],
): Promise<void> {
  await cdp.setViewport(1024, 768);
  for (const [label, query, shot] of [
    ["narrow-inbox-dark", "/?theme=dark", "inbox-dark-1024.png"],
    ["narrow-inbox-light", "/?theme=light", "inbox-light-1024.png"],
    ["narrow-system-dark", "/?view=system&theme=dark", "system-1024.png"],
  ] as const) {
    await cdp.navigate(`${baseUrl}${query}`);
    const metrics = await measureLayout(cdp);
    await cdp.screenshot(path.join(evidenceDir, shot));
    checks.push({
      name: label,
      ok: metrics.docOverflow === 0 && metrics.clippedTables.length === 0,
      detail: `overflow=${metrics.docOverflow} clipped=${metrics.clippedTables.join(";")}`,
    });
  }
}

function encodeWalkthroughMp4(framesDir: string, frameCount: number, evidenceDir: string): boolean {
  const ffmpegBin = resolveCommandPath("ffmpeg");
  if (frameCount === 0 || !ffmpegBin) return false;
  const outMp4 = path.join(evidenceDir, "walkthrough.mp4");
  const res = spawnSync(
    ffmpegBin,
    [
      "-nostdin",
      "-y",
      "-loglevel",
      "error",
      "-framerate",
      "4",
      "-i",
      path.join(framesDir, "frame-%05d.png"),
      "-vf",
      "scale=min(1280\\,iw):-2,pad=ceil(iw/2)*2:ceil(ih/2)*2",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      outMp4,
    ],
    { stdio: "inherit" },
  );
  return res.status === 0 && fs.existsSync(outMp4);
}

async function runBrowserMatrix(
  baseUrl: string,
  chromeBin: string,
  evidenceDir: string,
  checks: CheckSummary[],
): Promise<{
  readonly runtimeErrors: {
    readonly pageErrors: readonly string[];
    readonly consoleErrors: readonly string[];
    readonly networkErrors: readonly string[];
    readonly expectedOffline403s: readonly string[];
  };
  readonly videoEncoded: boolean;
}> {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "ac-stateful-"));
  const profileDir = path.join(workDir, "profile");
  const framesDir = path.join(workDir, "frames");
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(framesDir, { recursive: true });

  const { proc: chromeProc, debugPort } = await launchChromium(chromeBin, profileDir);
  let cdp: CdpSession | null = null;
  let frameCount = 0;
  const runtimeErrors = {
    pageErrors: [] as string[],
    consoleErrors: [] as string[],
    networkErrors: [] as string[],
    expectedOffline403s: [] as string[],
  };

  try {
    cdp = await connectPageSession(debugPort);
    attachRuntimeWatchers(cdp, runtimeErrors);
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        window.__acClsTotal = 0;
        window.__acCspViolations = [];
        try {
          new PerformanceObserver((list) => {
            for (const e of list.getEntries()) {
              if (!e.hadRecentInput) window.__acClsTotal += Number(e.value || 0);
            }
          }).observe({ type: "layout-shift", buffered: true });
        } catch {}
        window.addEventListener("securitypolicyviolation", (ev) => {
          window.__acCspViolations.push(String(ev.violatedDirective || "csp"));
        });
      })();`,
    });

    cdp.on("Page.screencastFrame", (params) => {
      const data = typeof params.data === "string" ? params.data : "";
      const sessionId = typeof params.sessionId === "number" ? params.sessionId : 0;
      if (data && frameCount < 120) {
        frameCount += 1;
        const file = path.join(framesDir, `frame-${String(frameCount).padStart(5, "0")}.png`);
        fs.writeFileSync(file, Buffer.from(data, "base64"));
      }
      void cdp?.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
    });

    await cdp.send("Page.startScreencast", {
      format: "png",
      everyNthFrame: 3,
      maxWidth: 1280,
      maxHeight: 800,
    });
    await walkDesktopViews(cdp, baseUrl, evidenceDir, checks);
    await cdp.send("Page.stopScreencast").catch(() => {});
    const videoEncoded = encodeWalkthroughMp4(framesDir, frameCount, evidenceDir);

    await walkNarrowViews(cdp, baseUrl, evidenceDir, checks);
    return { runtimeErrors, videoEncoded };
  } finally {
    cdp?.close();
    chromeProc.kill("SIGTERM");
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function writeVerificationReport(
  evidenceDir: string,
  baseUrl: string,
  checks: readonly CheckSummary[],
  runtimeErrors: {
    readonly pageErrors: readonly string[];
    readonly consoleErrors: readonly string[];
    readonly networkErrors: readonly string[];
    readonly expectedOffline403s: readonly string[];
  },
): boolean {
  const failed = checks.filter((c) => !c.ok);
  const report = {
    schemaVersion: 1,
    ok: failed.length === 0,
    baseUrl,
    evidenceDir,
    checks,
    runtimeErrors,
  };
  fs.writeFileSync(
    path.join(evidenceDir, "stateful-report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  for (const c of checks) {
    process.stdout.write(`${c.ok ? "PASS" : "FAIL"} ${c.name}: ${c.detail}\n`);
  }
  if (failed.length > 0) {
    if (runtimeErrors.networkErrors.length > 0) {
      process.stderr.write(`networkErrors: ${JSON.stringify(runtimeErrors.networkErrors)}\n`);
    }
    if (runtimeErrors.consoleErrors.length > 0) {
      process.stderr.write(`consoleErrors: ${JSON.stringify(runtimeErrors.consoleErrors)}\n`);
    }
    process.stderr.write(`Stateful verification failed (${failed.length} failing check(s)).\n`);
  }
  return failed.length === 0;
}

async function main(): Promise<void> {
  const evidenceDir = path.resolve(
    process.env.STATEFUL_VERIFY_EVIDENCE_DIR || path.join(os.tmpdir(), "ac-stateful-evidence"),
  );
  fs.mkdirSync(evidenceDir, { recursive: true });

  const inContainer = process.env.STATEFUL_VERIFY_IN_CONTAINER === "1";
  const dockerBin = inContainer ? null : resolveCommandPath("docker");
  const wantContainer =
    !inContainer &&
    dockerBin !== null &&
    (process.env.STATEFUL_VERIFY_USE_CONTAINER === "1" ||
      process.env.GITHUB_ACTIONS === "true" ||
      resolveChromiumBinary() === null);

  if (wantContainer && dockerBin !== null) {
    process.exitCode = delegateToContainer(dockerBin, evidenceDir);
    return;
  }

  const chromeBin = resolveChromiumBinary();
  if (!chromeBin) {
    throw new Error(
      "No Chromium binary found (set CHROME_BIN / PLAYWRIGHT_BROWSERS_PATH or run with Docker available).",
    );
  }

  const checks: CheckSummary[] = [];
  const { proc: serverProc, baseUrl } = await startDemoServer();
  try {
    await verifyHttpContracts(baseUrl, checks);
    const { runtimeErrors, videoEncoded } = await runBrowserMatrix(
      baseUrl,
      chromeBin,
      evidenceDir,
      checks,
    );
    checks.push({
      name: "runtime-zero-errors",
      ok:
        runtimeErrors.pageErrors.length === 0 &&
        runtimeErrors.consoleErrors.length === 0 &&
        runtimeErrors.networkErrors.length === 0,
      detail: `page=${runtimeErrors.pageErrors.length} console=${runtimeErrors.consoleErrors.length} network=${runtimeErrors.networkErrors.length}`,
    });
    checks.push({
      name: "video-h264-mp4",
      ok: videoEncoded,
      detail: videoEncoded ? "walkthrough.mp4 encoded" : "walkthrough.mp4 missing",
    });

    if (!writeVerificationReport(evidenceDir, baseUrl, checks, runtimeErrors)) {
      process.exitCode = 1;
    }
  } finally {
    serverProc.kill("SIGTERM");
  }
}

await main();
