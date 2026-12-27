#!/usr/bin/env node

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { isPlainObject, tryParseJson } from "../src/shared/guards.ts";
import { HUB_REGISTRY } from "../src/slices/dashboard/index.ts";
import { HUB_SUB_TABS, parseQuery, rawTarget } from "../src/slices/dashboard/query.ts";
import { MAX_AD_HOC_PROMPT_LEN } from "../src/slices/web-ui/hil-dispatch-inputs.ts";
import {
  checkTerminalNavigation,
  installDemoFixtures,
  verifyReviewTabs,
  waitForSelector,
} from "./stateful-page.ts";
import { verifyLiveMonitor } from "./verify-live.ts";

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
  readonly hub: string;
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

async function startDemoServer(home: string): Promise<{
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
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: { HOME: home, AUTOMATION_CONSOLE_TERMINAL_DOCK_ENABLED: "true" },
    },
  );
  const baseUrl = await new Promise<string>((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      proc.kill("SIGTERM");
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
  const live = await verifyLiveMonitor({ url: baseUrl, waitReadyMs: 15_000 });
  for (const probe of live.checks)
    checks.push({
      name: `live ${probe.route}`,
      ok: probe.ok,
      detail: probe.errors.join(", ") || `status=${probe.status}`,
    });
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
      throw new Error(
        `Page evaluate exception: ${String(isPlainObject(exc.exception) ? exc.exception.description : exc.text)}`,
      );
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

  async waitFor(selector: string): Promise<boolean> {
    return this.evaluate<boolean>(`waitForSelector(${JSON.stringify(selector)})`);
  }

  async screenshot(outFile: string): Promise<void> {
    await this.evaluate("document.activeViewTransition?.finished.then(() => true)");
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
    errors.consoleErrors.push(`${source}: ${text}`);
  });
  cdp.on("Network.responseReceived", (params) => {
    const response = isPlainObject(params.response) ? params.response : {};
    const status = typeof response.status === "number" ? response.status : 0;
    const url = typeof response.url === "string" ? response.url : "";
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
      if (shell && table.scrollWidth > shell.clientWidth) {
        clippedTables.push(\`\${table.className || "table"}:\${table.scrollWidth}>\${shell.clientWidth}\`);
      }
    }
    return {
      theme: document.documentElement.getAttribute("data-theme") ?? "",
      hub: document.querySelector('#topics [aria-current="page"]')?.dataset.hub ?? "",
      activeTab: (document.querySelector('.tab-btn[aria-current="page"]')?.firstChild?.textContent ?? "").trim(),
      docOverflow,
      clippedTables,
    };
  })()`);
}

async function checkFocusReview(
  cdp: CdpSession,
  evidenceDir: string,
  checks: CheckSummary[],
  suffix: string,
): Promise<void> {
  await cdp.evaluate(`document.querySelector("#main a[href*='open=']")?.click()`);
  await cdp.waitFor("#entity-live-root [role=tab]");
  const problems = await cdp.evaluate<string[]>(`(${verifyReviewTabs})()`);
  await cdp.screenshot(path.join(evidenceDir, `inspector-${suffix}.png`));
  const expanded = await cdp.evaluate<boolean>(`(() => {
    document.getElementById("item-inspector-expand")?.click();
    const main = document.getElementById("main");
    return Boolean(main && getComputedStyle(main).display === "none" &&
      document.querySelector(".workspace-split.focus-expanded") &&
      document.getElementById("item-inspector-sheet")?.offsetWidth > 420);
  })()`);
  await cdp.screenshot(path.join(evidenceDir, `focus-review-${suffix}.png`));
  await cdp.evaluate('document.getElementById("item-inspector-close")?.click()');
  const restored =
    (await cdp.waitFor(".workspace-split:not(.focus-expanded) #item-inspector-sheet[hidden]")) &&
    (await cdp.evaluate<boolean>('Boolean(document.getElementById("main")?.offsetWidth)'));
  checks.push({
    name: `focus-review-${suffix}`,
    ok: problems.length === 0 && expanded && restored,
    detail: `expanded=${expanded} restored=${restored} ${problems.join(", ")}`,
  });
}

async function checkAdHocModal(
  cdp: CdpSession,
  evidenceDir: string,
  checks: CheckSummary[],
  suffix: string,
): Promise<void> {
  await cdp.evaluate('document.getElementById("topbar-run-task-btn")?.click()');
  const open = await cdp.waitFor("dialog#ad-hoc-task-dialog[open]");
  const modal = await cdp.evaluate<{ chips: string[]; modes: string[]; limit: number }>(`(() => {
    const dlg = document.getElementById("ad-hoc-task-dialog");
    const chips = [...dlg?.querySelectorAll(".cap-chip") ?? []].map(el => el.textContent.trim());
    const select = dlg?.querySelector('option[value="readonly"]')?.closest("select");
    const modes = select && !select.disabled ? [...select.options].filter(o => !o.disabled).map(o => o.value) : [];
    const limit = dlg?.querySelector("textarea.ad-hoc-prompt:enabled")?.maxLength ?? -1;
    return { chips, modes, limit };
  })()`);
  await cdp.screenshot(path.join(evidenceDir, `ad-hoc-modal-${suffix}.png`));
  await cdp.evaluate(
    'document.querySelector("#ad-hoc-task-dialog .confirm-actions button")?.click()',
  );
  const missing = EXPECTED_CAPABILITIES.filter((cap) => !modal.chips.includes(cap));
  checks.push({
    name: `ad-hoc-modal-${suffix}`,
    ok:
      open &&
      missing.length === 0 &&
      modal.modes.includes("readonly") &&
      modal.modes.includes("draft-pr") &&
      modal.limit === MAX_AD_HOC_PROMPT_LEN,
    detail: `open=${open} missing=${missing.join(",")} modes=${modal.modes.join(",")} limit=${modal.limit}`,
  });
}

async function walkViews(
  cdp: CdpSession,
  baseUrl: string,
  evidenceDir: string,
  checks: CheckSummary[],
  [width, height]: readonly [number, number],
): Promise<void> {
  await cdp.setViewport(width, height);
  for (const theme of ["dark", "light"] as const) {
    const suffix = `${theme}-${width}`;
    const query = parseQuery(new URLSearchParams({ theme }));
    for (const { id } of HUB_REGISTRY) {
      const tabs = id === "system" ? HUB_SUB_TABS.system : [undefined];
      for (const tab of tabs) await checkRoute(id, tab);
      await checkInteractions(id);
    }
    async function checkInteractions(id: typeof query.hub) {
      if (id === "needs-you") {
        await checkFocusReview(cdp, evidenceDir, checks, suffix);
        await checkAdHocModal(cdp, evidenceDir, checks, suffix);
      }
      if (id === "sessions") {
        await cdp.waitFor(".ac-term-stage .xterm");
        const problem = await cdp.evaluate<string>(`(${checkTerminalNavigation})()`);
        checks.push({
          name: `terminal-persistence-${suffix}`,
          ok: problem === "",
          detail: problem || "same pane after Inbox, Runs and System",
        });
      }
    }
    async function checkRoute(id: typeof query.hub, tab?: { id: string; label: string }) {
      const name = `${tab ? `system-${tab.id}` : id === "needs-you" ? "inbox" : id}-${suffix}`;
      await cdp.navigate(baseUrl + rawTarget(query, id, tab ? { tab: tab.id } : {}));
      const metrics = await measureLayout(cdp);
      const checkTables = width === 1024 && (id === "needs-you" || tab?.id === "incidents");
      checks.push({
        name,
        ok:
          metrics.theme === theme &&
          metrics.hub === id &&
          metrics.docOverflow === 0 &&
          (!tab || metrics.activeTab === tab.label) &&
          (!checkTables || !metrics.clippedTables.length),
        detail: `theme=${metrics.theme} hub=${metrics.hub} tab=${metrics.activeTab} overflow=${metrics.docOverflow} clipped=${metrics.clippedTables.join(";")}`,
      });
      await cdp.screenshot(path.join(evidenceDir, `${name}.png`));
    }
  }
}

async function checkAccessibility(cdp: CdpSession, baseUrl: string, checks: CheckSummary[]) {
  await cdp.navigate(`${baseUrl}/?view=system&tab=traces&theme=dark`);
  for (const type of ["keyDown", "keyUp"]) {
    await cdp.send("Input.dispatchKeyEvent", { type, key: "k", code: "KeyK", modifiers: 2 });
  }
  const search = async (text: string, expected: string) => {
    await cdp.evaluate('document.getElementById("cmdk-input")?.select()');
    await cdp.send("Input.insertText", { text });
    return cdp.evaluate<boolean>(`(async () => {
      const results = document.getElementById("cmdk-results");
      const deadline = performance.now() + 3000;
      while (performance.now() < deadline) {
        if (results?.textContent.includes(${JSON.stringify(expected)})) return true;
        await new Promise(requestAnimationFrame);
      }
      return false;
    })()`);
  };
  const traces = await search("otel", "Correlated traces");
  const config = await search("configuration", "Configuration");
  await cdp.evaluate('document.getElementById("cmdk-close")?.click()');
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
    const shortcutsText = document.getElementById("shortcuts-dialog")?.textContent ?? "";
    const shortcutsHasDeepChords = shortcutsText.includes("Fleet & Levers") && shortcutsText.includes("Collection health");
    const cls = Number(window.__acClsTotal ?? 0);
    const cspCount = Array.isArray(window.__acCspViolations) ? window.__acCspViolations.length : 0;
    return {
      tracesTopOk: topTab === "Delivery & Traces",
      tracesPillOk: activePill === "Correlated traces",
      cmdkMatchesTraces: ${traces},
      cmdkMatchesConfig: ${config},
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
    await cdp.send("Runtime.addBinding", { name: "reportCsp" });
    cdp.on("Runtime.bindingCalled", ({ name, payload }) => {
      if (name === "reportCsp") runtimeErrors.consoleErrors.push(`CSP: ${String(payload)}`);
    });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `${waitForSelector}
      (${installDemoFixtures})();
      (() => {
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
          window.reportCsp(ev.violatedDirective);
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
    await walkViews(cdp, baseUrl, evidenceDir, checks, [1440, 900]);
    await checkAccessibility(cdp, baseUrl, checks);
    await cdp.send("Page.stopScreencast").catch(() => {});
    const videoEncoded = encodeWalkthroughMp4(framesDir, frameCount, evidenceDir);

    await walkViews(cdp, baseUrl, evidenceDir, checks, [1024, 768]);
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
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ac-demo-home-"));
  let serverProc: ChildProcess | undefined;
  try {
    const server = await startDemoServer(home);
    serverProc = server.proc;
    const baseUrl = server.baseUrl;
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
    serverProc?.kill("SIGTERM");
    fs.rmSync(home, { recursive: true, force: true });
  }
}

await main();
