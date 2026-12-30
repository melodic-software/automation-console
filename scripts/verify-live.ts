#!/usr/bin/env node

import http from "node:http";
import https from "node:https";
import process from "node:process";
import { pathToFileURL } from "node:url";

import {
  errorMessage,
  isPlainObject,
  trimTrailingSlashes,
  tryParseJson,
} from "../src/shared/guards.ts";

export const DEFAULT_VERIFY_URL = "http://127.0.0.1:8775";
export const DEFAULT_MAX_LATENCY_MS = 5_000;

interface VerifyArgs {
  readonly url: string;
  readonly maxLatencyMs: number;
  readonly waitReadyMs: number;
  readonly json: boolean;
  readonly help: boolean;
}

interface VerifyProbe {
  readonly status: number;
  readonly body: string;
  readonly latencyMs: number;
  readonly maxLatencyMs: number;
  readonly headers?: Readonly<Record<string, string>>;
}

interface VerifyCheckResult {
  readonly route: string;
  readonly ok: boolean;
  readonly status: number;
  readonly latencyMs: number;
  readonly errors: readonly string[];
}

interface VerifyReport {
  readonly ok: boolean;
  readonly url: string;
  readonly maxLatencyMs: number;
  readonly checks: readonly VerifyCheckResult[];
  readonly summary: Readonly<Record<"passed" | "failed" | "total", number>>;
}

interface InvalidHostProbe {
  readonly status: number;
  readonly latencyMs: number;
  readonly requestError?: string;
}

interface VerifyMonitorOptions {
  readonly url?: string;
  readonly maxLatencyMs?: number;
  readonly waitReadyMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly probeInvalidHost?: (baseUrl: string, maxLatencyMs: number) => Promise<InvalidHostProbe>;
  readonly nowMs?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const HELP_TEXT =
  "Usage: node scripts/verify-live.ts [--url http://127.0.0.1:8775] [--max-latency-ms 5000] [--wait-ready-ms 0] [--json]\n\n" +
  "Probes /healthz, HTML views (/, /trends.html, /report), assets (/styles.css, /report.css, /favicon.svg, /app.js), " +
  "JSON APIs (/api/state, /api/bottlenecks, /api/status, /api/traces, /api/worktrees, /api/fragment, /api/runs, /api/session), " +
  "HEAD /api/events, security headers (CSP, X-Frame-Options), and 421 invalid Host rejection.";

function readFlagValue(argv: readonly string[], index: number, flag: string): string {
  const next = argv[index + 1];
  if (!next) throw new RangeError(`${flag} requires a value`);
  return next;
}

function parsePositiveMs(value: number, flag: string, allowZero: boolean): number {
  const valid = Number.isFinite(value) && (allowZero ? value >= 0 : value > 0);
  if (!valid) {
    const qualifier = allowZero ? "non-negative" : "positive";
    throw new RangeError(`${flag} must be a ${qualifier} number (got "${String(value)}")`);
  }
  return Math.round(value);
}

function parseTargetOrigin(rawUrl: string): string {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new RangeError(`Invalid --url: "${rawUrl}"`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new RangeError(`Unsupported protocol in --url: "${rawUrl}"`);
  }
  return parsedUrl.origin;
}

type MutableVerifyArgs = { -readonly [K in keyof VerifyArgs]: VerifyArgs[K] };

const VALUE_FLAGS = new Set(["--url", "--max-latency-ms", "--wait-ready-ms"]);

function assignFlagValue(flag: string, val: string, state: MutableVerifyArgs): void {
  if (flag === "--url") state.url = val;
  else if (flag === "--max-latency-ms") state.maxLatencyMs = Number(val);
  else state.waitReadyMs = Number(val);
}

function applyVerifyFlag(argv: readonly string[], i: number, state: MutableVerifyArgs): number {
  const arg = argv[i] ?? "";
  if (arg === "--help" || arg === "-h") {
    state.help = true;
    return i;
  }
  if (arg === "--json") {
    state.json = true;
    return i;
  }
  if (VALUE_FLAGS.has(arg)) {
    assignFlagValue(arg, readFlagValue(argv, i, arg), state);
    return i + 1;
  }
  const eqIdx = arg.indexOf("=");
  const flag = eqIdx > 0 ? arg.slice(0, eqIdx) : "";
  if (VALUE_FLAGS.has(flag)) {
    assignFlagValue(flag, arg.slice(eqIdx + 1), state);
  } else if (arg.startsWith("-")) {
    throw new RangeError(`Unknown option: ${arg}`);
  } else {
    state.url = arg;
  }
  return i;
}

export function parseVerifyArgs(argv: readonly string[]): VerifyArgs {
  const state: MutableVerifyArgs = {
    url: DEFAULT_VERIFY_URL,
    maxLatencyMs: DEFAULT_MAX_LATENCY_MS,
    waitReadyMs: 0,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    i = applyVerifyFlag(argv, i, state);
  }
  return Object.freeze({
    url: parseTargetOrigin(state.url),
    maxLatencyMs: parsePositiveMs(state.maxLatencyMs, "--max-latency-ms", false),
    waitReadyMs: parsePositiveMs(state.waitReadyMs, "--wait-ready-ms", true),
    json: state.json,
    help: state.help,
  });
}

function reqObj(
  obj: Record<string, unknown>,
  key: string,
  errs: string[],
  label = key,
): Record<string, unknown> | null {
  const val = obj[key];
  if (isPlainObject(val)) return val;
  errs.push(`missing ${label}`);
  return null;
}

function collectProbeBaseErrors(probe: VerifyProbe): string[] {
  const errors: string[] = [];
  if (probe.status !== 200) errors.push(`expected HTTP 200, got ${probe.status}`);
  if (!Number.isFinite(probe.latencyMs) || probe.latencyMs > probe.maxLatencyMs) {
    errors.push(`latency ${Math.round(probe.latencyMs)}ms exceeded budget ${probe.maxLatencyMs}ms`);
  }
  return errors;
}

function parseJsonObject(
  probe: VerifyProbe,
  errors: string[],
  requireObservedAt: boolean,
): Record<string, unknown> | null {
  const reply = tryParseJson(probe.body);
  if (!reply.ok) {
    errors.push(
      "the reply is not valid JSON. Fix: pass --url the address of a running console; if it is one, correct the handler of this route. Not a fix: repeating the probe",
    );
    return null;
  }
  const parsed = reply.value;
  if (!isPlainObject(parsed)) {
    errors.push("root payload must be a JSON object");
    return null;
  }
  if (parsed.schemaVersion !== 1) {
    errors.push(`expected schemaVersion 1, got ${String(parsed.schemaVersion)}`);
  }
  if (requireObservedAt && (typeof parsed.observedAt !== "string" || !parsed.observedAt.trim())) {
    errors.push("missing observedAt timestamp");
  }
  return parsed;
}

function buildVerifyCheckResult(
  route: string,
  probe: VerifyProbe,
  errors: readonly string[],
): VerifyCheckResult {
  return Object.freeze({
    route,
    ok: errors.length === 0,
    status: probe.status,
    latencyMs: Math.round(probe.latencyMs),
    errors: Object.freeze([...errors]),
  });
}

function validateSpendRollupFields(
  rollup: Record<string, unknown>,
  p: string,
  errs: string[],
): void {
  const tu = reqObj(rollup, "tokenUsage", errs, `${p}.tokenUsage`);
  if (tu && typeof tu.totalCacheCreationTokens !== "number") {
    errs.push(`missing ${p}.tokenUsage.totalCacheCreationTokens`);
  }
  const cat = reqObj(rollup, "spendByCategory", errs, `${p}.spendByCategory`);
  if (cat) {
    for (const k of ["automation", "evals", "maintenance"]) {
      reqObj(cat, k, errs, `${p}.spendByCategory.${k}`);
    }
  }
  if (!Array.isArray(rollup.spendByLane)) errs.push(`${p}.spendByLane must be an array`);
  for (const k of ["spendByCredential", "spendByModel"]) reqObj(rollup, k, errs, `${p}.${k}`);
  const w = reqObj(rollup, "wasteSummary", errs, `${p}.wasteSummary`);
  if (!w) return;
  for (const k of [
    "maxTurnsCount",
    "maxTurnsCostUsd",
    "fallbackHandoffCount",
    "fallbackCostUsd",
    "failedRunCostUsd",
  ]) {
    if (typeof w[k] !== "number") errs.push(`missing ${p}.wasteSummary.${k}`);
  }
  reqObj(w, "handoffReasons", errs, `${p}.wasteSummary.handoffReasons`);
}

function validateDevExRollupFields(
  rollup: Record<string, unknown>,
  p: string,
  errs: string[],
): void {
  const lat = reqObj(rollup, "devexLatency", errs, `${p}.devexLatency`);
  if (lat) {
    for (const k of ["pushToApprovalMs", "approvalToMergeMs", "mergeToReleaseMs"]) {
      reqObj(lat, k, errs, `${p}.devexLatency.${k}`);
    }
  }
  reqObj(rollup, "reviewRounds", errs, `${p}.reviewRounds`);
  reqObj(rollup, "evalBaselines", errs, `${p}.evalBaselines`);
}

function formatPendingItems(dod: Record<string, unknown>): string {
  if (!Array.isArray(dod.items)) return "";
  const pending: string[] = [];
  for (const item of dod.items) {
    if (!isPlainObject(item) || item.status !== "pending") continue;
    const id = typeof item.id === "string" ? item.id : "unknown";
    const detail = typeof item.detail === "string" && item.detail ? ` (${item.detail})` : "";
    pending.push(`${id}${detail}`);
  }
  return pending.length > 0 ? `: ${pending.join(", ")}` : "";
}

function checkJsonRoute(
  route: string,
  probe: VerifyProbe,
  requireObservedAt: boolean,
  validateBody: (parsed: Record<string, unknown>, errs: string[]) => void,
): VerifyCheckResult {
  const errs = collectProbeBaseErrors(probe);
  const parsed = parseJsonObject(probe, errs, requireObservedAt);
  if (parsed !== null) validateBody(parsed, errs);
  return buildVerifyCheckResult(route, probe, errs);
}

function requireArray(parsed: Record<string, unknown>, key: string, errs: string[]): void {
  if (!Array.isArray(parsed[key])) errs.push(`${key} must be an array`);
}

export function validateHealthJson(probe: VerifyProbe): VerifyCheckResult {
  return checkJsonRoute("/healthz", probe, true, (parsed, errs) => {
    if (typeof parsed.ok !== "boolean" || !parsed.ok) errs.push("expected healthz ok=true");
    if (parsed.initializing) {
      errs.push(
        "server is still initializing cycle #1 (wait for first cycle or pass --wait-ready-ms <ms>)",
      );
    }
  });
}

function validateSecurityHeaders(probe: VerifyProbe, errs: string[]): void {
  if (!probe.headers) return;
  const csp = probe.headers["content-security-policy"] ?? "";
  if (!csp.includes("default-src 'none'")) {
    errs.push("missing strict Content-Security-Policy header (expected default-src 'none')");
  }
  const xfo = (probe.headers["x-frame-options"] ?? "").trim().toUpperCase();
  if (xfo !== "DENY") {
    errs.push(`expected X-Frame-Options: DENY, got "${probe.headers["x-frame-options"] ?? ""}"`);
  }
  const xcto = (probe.headers["x-content-type-options"] ?? "").trim().toLowerCase();
  if (xcto !== "nosniff") {
    errs.push("missing X-Content-Type-Options: nosniff header");
  }
}

function pushDoctypeError(body: string, errs: string[]): void {
  if (!/^\s*<!doctype html>/iu.test(body)) errs.push("missing <!doctype html> preamble");
}

function pushRenderDefects(body: string, label: string, errs: string[]): void {
  if (/\bNaN\b/u.test(body)) errs.push(`found NaN in ${label}`);
  if (/\bundefined\b/u.test(body)) errs.push(`found undefined in ${label}`);
  if (/\u2014/u.test(body)) errs.push(`found em-dash character in ${label}`);
}

const METRIC_NAN_RE = /(?<![\w/.-])NaN(?![\w-]|\/[A-Za-z_]|\.\w)/u;
const METRIC_UNDEFINED_RE = /(?<![\w/.-])undefined(?![\w/-]|\.\w)/u;

function pushFormattedMetricDefects(
  items: readonly unknown[],
  fields: readonly string[],
  label: string,
  errs: string[],
): void {
  for (const item of items) {
    if (!isPlainObject(item)) continue;
    for (const field of fields) {
      const value = item[field];
      if (typeof value !== "string") continue;
      if (METRIC_NAN_RE.test(value)) errs.push(`found NaN in ${label}.${field}`);
      if (METRIC_UNDEFINED_RE.test(value)) errs.push(`found undefined in ${label}.${field}`);
    }
  }
}

const REQUIRED_SPEND_BREAKDOWN_NUMBERS = [
  "totalCostUsd",
  "totalInputTokens",
  "totalOutputTokens",
  "totalCacheReadTokens",
  "totalCacheCreationTokens",
] as const;

function validateSpendBreakdownNumbers(
  spend: Record<string, unknown>,
  route: string,
  errs: string[],
): void {
  for (const key of REQUIRED_SPEND_BREAKDOWN_NUMBERS) {
    const val = spend[key];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      errs.push(`expected finite number for ${route} spendBreakdown.${key}`);
    }
  }
}

export function validateHtmlEndpoint(route: string, probe: VerifyProbe): VerifyCheckResult {
  const errs = collectProbeBaseErrors(probe);
  if (route === "/") validateSecurityHeaders(probe, errs);
  pushDoctypeError(probe.body, errs);
  if (!probe.body.includes('data-section="dod-scorecard"')) {
    errs.push("missing DoD scorecard section");
  }
  if (!probe.body.includes('data-section="spend-waste"')) {
    errs.push("missing spend-waste breakdown section");
  }
  if (!/Pending:\s*0\b/u.test(probe.body)) {
    errs.push("expected Pending: 0 in rendered DoD scorecard");
  }
  pushRenderDefects(probe.body, "rendered HTML", errs);
  return buildVerifyCheckResult(route, probe, errs);
}

function validateReportHtml(probe: VerifyProbe): VerifyCheckResult {
  const errs = collectProbeBaseErrors(probe);
  pushDoctypeError(probe.body, errs);
  if (!probe.body.includes('data-section="devex-outer-loop"')) {
    errs.push("missing devex-outer-loop section in rendered /report");
  }
  pushRenderDefects(probe.body, "rendered /report", errs);
  return buildVerifyCheckResult("/report", probe, errs);
}

function validateAssetEndpoint(
  route: string,
  marker: RegExp,
  label: string,
  probe: VerifyProbe,
): VerifyCheckResult {
  const errs = collectProbeBaseErrors(probe);
  if (probe.body.trim().length < 20 || !marker.test(probe.body)) {
    errs.push(`unexpected or empty ${label} payload`);
  }
  return buildVerifyCheckResult(route, probe, errs);
}

function validateSpendRoute(
  route: string,
  probe: VerifyProbe,
  validateBody: (parsed: Record<string, unknown>, errs: string[]) => void,
): VerifyCheckResult {
  return checkJsonRoute(route, probe, true, (parsed, errs) => {
    validateBody(parsed, errs);
    const spend = reqObj(parsed, "spendBreakdown", errs, "spendBreakdown object");
    if (spend) validateSpendBreakdownNumbers(spend, route, errs);
    reqObj(parsed, "wasteSummary", errs, "wasteSummary object");
  });
}

function validateDodScorecard(parsed: Record<string, unknown>, errs: string[]): void {
  const dod = reqObj(parsed, "dodScorecard", errs, "dodScorecard object");
  if (!dod) return;
  if (dod.totalCount !== 6) {
    errs.push(`expected dodScorecard.totalCount 6, got ${String(dod.totalCount)}`);
  }
  if (dod.pendingCount !== 0) {
    errs.push(
      `expected dodScorecard.pendingCount 0, got ${String(dod.pendingCount)}${formatPendingItems(dod)}`,
    );
  }
}

function validateStateSnapshot(parsed: Record<string, unknown>, errs: string[]): void {
  const snap = reqObj(parsed, "snapshot", errs, "snapshot object");
  if (!snap) return;
  reqObj(snap, "status", errs, "snapshot.status");
  const bn = reqObj(snap, "bottlenecks", errs, "snapshot.bottlenecks");
  const rollupPath = "snapshot.bottlenecks.kpiRollup";
  const rollup = bn ? reqObj(bn, "kpiRollup", errs, rollupPath) : null;
  if (rollup) {
    validateSpendRollupFields(rollup, rollupPath, errs);
    validateDevExRollupFields(rollup, rollupPath, errs);
  }
  reqObj(parsed, "outerLoopAdoption", errs, "outerLoopAdoption object");
  if (!Array.isArray(snap.mainRedByRepo)) errs.push("snapshot.mainRedByRepo must be an array");
}

export function validateStateJson(probe: VerifyProbe): VerifyCheckResult {
  return validateSpendRoute("/api/state", probe, (parsed, errs) => {
    for (const k of ["stages", "kpiCards"]) {
      const val = parsed[k];
      if (!Array.isArray(val) || val.length === 0) errs.push(`${k} must be a non-empty array`);
    }
    if (Array.isArray(parsed.stages)) {
      pushFormattedMetricDefects(
        parsed.stages,
        ["label", "fleetSignal"],
        "/api/state stages",
        errs,
      );
    }
    if (Array.isArray(parsed.kpiCards)) {
      pushFormattedMetricDefects(
        parsed.kpiCards,
        ["label", "primaryValue", "detail"],
        "/api/state kpiCards",
        errs,
      );
    }
    validateDodScorecard(parsed, errs);
    validateStateSnapshot(parsed, errs);
  });
}

export function validateBottlenecksJson(probe: VerifyProbe): VerifyCheckResult {
  return validateSpendRoute("/api/bottlenecks", probe, (parsed, errs) => {
    for (const k of ["bottlenecks", "mainRedByRepo"]) requireArray(parsed, k, errs);
    const rollup = reqObj(parsed, "kpiRollup", errs, "kpiRollup object");
    if (!rollup) return;
    for (const k of ["e2eLeadTime", "mergeQueue", "autonomousMerge", "perfBudget"]) {
      reqObj(rollup, k, errs, `kpiRollup.${k}`);
    }
    const autoMerge = rollup.autonomousMerge;
    if (
      isPlainObject(autoMerge) &&
      typeof autoMerge.laneEligibleAutonomousMergeShare !== "number"
    ) {
      errs.push("missing kpiRollup.autonomousMerge.laneEligibleAutonomousMergeShare");
    }
    validateSpendRollupFields(rollup, "kpiRollup", errs);
    validateDevExRollupFields(rollup, "kpiRollup", errs);
  });
}

function validateStatusJson(probe: VerifyProbe): VerifyCheckResult {
  return checkJsonRoute("/api/status", probe, true, (parsed, errs) => {
    reqObj(parsed, "summary", errs, "summary object");
    requireArray(parsed, "repositories", errs);
  });
}

function validateRunsJson(probe: VerifyProbe): VerifyCheckResult {
  return checkJsonRoute("/api/runs", probe, false, (parsed, errs) =>
    requireArray(parsed, "runs", errs),
  );
}

function validateTracesJson(probe: VerifyProbe): VerifyCheckResult {
  return checkJsonRoute("/api/traces", probe, true, (parsed, errs) =>
    requireArray(parsed, "traces", errs),
  );
}

function validateWorktreesJson(probe: VerifyProbe): VerifyCheckResult {
  return checkJsonRoute("/api/worktrees", probe, true, (parsed, errs) =>
    requireArray(parsed, "entries", errs),
  );
}

function validateFragmentJson(probe: VerifyProbe): VerifyCheckResult {
  return checkJsonRoute("/api/fragment", probe, false, (parsed, errs) => {
    if (typeof parsed.html !== "string" || !parsed.html.includes("<main")) {
      errs.push("missing rendered <main> html fragment");
    }
    if (typeof parsed.hub !== "string" || !parsed.hub.trim()) errs.push("missing hub string");
    if (typeof parsed.hubLabel !== "string" || !parsed.hubLabel.trim()) {
      errs.push("missing hubLabel string");
    }
  });
}

function validateEventsHead(probe: VerifyProbe): VerifyCheckResult {
  const errs = collectProbeBaseErrors(probe);
  if (probe.headers) {
    const ct = (probe.headers["content-type"] ?? "").toLowerCase();
    if (!ct.includes("text/event-stream")) {
      errs.push(
        `expected text/event-stream Content-Type, got "${probe.headers["content-type"] ?? ""}"`,
      );
    }
  }
  return buildVerifyCheckResult("HEAD /api/events", probe, errs);
}

function validateSessionJson(probe: VerifyProbe): VerifyCheckResult {
  return checkJsonRoute("/api/session", probe, false, (parsed, errs) => {
    if (typeof parsed.csrfToken !== "string" || !parsed.csrfToken.trim()) {
      errs.push("missing csrfToken string");
    }
    requireArray(parsed, "allowedRepositories", errs);
  });
}

function readHeadersMap(headers: Headers): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

async function fetchProbe(params: {
  readonly url: string;
  readonly maxLatencyMs: number;
  readonly fetchImpl: typeof fetch;
  readonly nowMs: () => number;
  readonly method?: "GET" | "HEAD";
  readonly timeoutMs?: number;
}): Promise<{ readonly probe: VerifyProbe; readonly requestError?: string }> {
  const { url, maxLatencyMs, fetchImpl, nowMs, method = "GET", timeoutMs } = params;
  const start = nowMs();
  const effectiveTimeoutMs = Math.max(1, Math.ceil(timeoutMs ?? Math.max(1000, maxLatencyMs * 2)));
  try {
    const res = await fetchImpl(url, { method, signal: AbortSignal.timeout(effectiveTimeoutMs) });
    const body = method === "HEAD" ? "" : await res.text();
    return {
      probe: {
        status: res.status,
        body,
        latencyMs: Math.max(0, nowMs() - start),
        maxLatencyMs,
        headers: readHeadersMap(res.headers),
      },
    };
  } catch (err) {
    return {
      probe: { status: 0, body: "", latencyMs: Math.max(0, nowMs() - start), maxLatencyMs },
      requestError: `request failed: ${errorMessage(err)}`,
    };
  }
}

function probeInvalidHostOverHttp(
  baseUrl: string,
  maxLatencyMs: number,
  nowMs: () => number,
): Promise<InvalidHostProbe> {
  const parsed = new URL(baseUrl);
  const isHttps = parsed.protocol === "https:";
  if (parsed.protocol !== "http:" && !isHttps) {
    return Promise.resolve({
      status: 0,
      latencyMs: 0,
      requestError: `unsupported protocol for invalid-host probe: ${parsed.protocol}`,
    });
  }
  const start = nowMs();
  const requester = isHttps ? https.request : http.request;
  return new Promise((resolve) => {
    const req = requester(
      {
        hostname: parsed.hostname.replace(/^\[(.*)\]$/u, "$1"),
        port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
        path: "/healthz",
        method: "GET",
        headers: { host: "evil.example.test" },
        timeout: Math.max(1000, maxLatencyMs * 2),
      },
      (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? 0, latencyMs: Math.max(0, nowMs() - start) });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (err) =>
      resolve({
        status: 0,
        latencyMs: Math.max(0, nowMs() - start),
        requestError: `request failed: ${errorMessage(err)}`,
      }),
    );
    req.end();
  });
}

async function checkInvalidHostGuard(
  baseUrl: string,
  maxLatencyMs: number,
  options: VerifyMonitorOptions,
  nowMs: () => number,
): Promise<VerifyCheckResult> {
  let result: InvalidHostProbe;
  if (options.probeInvalidHost) {
    result = await options.probeInvalidHost(baseUrl, maxLatencyMs);
  } else if (options.fetchImpl) {
    const start = nowMs();
    try {
      const res = await options.fetchImpl(`${baseUrl}/healthz`, {
        method: "GET",
        headers: { host: "evil.example.test" },
        signal: AbortSignal.timeout(Math.max(1000, maxLatencyMs * 2)),
      });
      result = { status: res.status, latencyMs: Math.max(0, nowMs() - start) };
    } catch (err) {
      result = {
        status: 0,
        latencyMs: Math.max(0, nowMs() - start),
        requestError: `request failed: ${errorMessage(err)}`,
      };
    }
  } else {
    result = await probeInvalidHostOverHttp(baseUrl, maxLatencyMs, nowMs);
  }
  const probe: VerifyProbe = {
    status: result.status,
    body: "",
    latencyMs: result.latencyMs,
    maxLatencyMs,
  };
  const errs: string[] = [];
  if (result.requestError) errs.push(result.requestError);
  else if (result.status !== 421) {
    errs.push(`expected HTTP 421 on invalid Host header, got ${result.status}`);
  }
  return buildVerifyCheckResult("security:invalid-host", probe, errs);
}

function isHealthInitializing(probe: VerifyProbe): boolean {
  if (probe.status !== 200) return false;
  try {
    const parsed = JSON.parse(probe.body) as unknown;
    return isPlainObject(parsed) && Boolean(parsed.initializing);
  } catch {
    return false;
  }
}

function shouldRetryHealthProbe(fetched: {
  readonly probe: VerifyProbe;
  readonly requestError?: string;
}): boolean {
  return Boolean(fetched.requestError) || isHealthInitializing(fetched.probe);
}

function resolveHealthAttemptTimeoutMs(
  waitReadyMs: number,
  defaultTimeoutMs: number,
  remainingBeforeAttemptMs: number,
): number {
  if (waitReadyMs <= 0) return defaultTimeoutMs;
  const minAttemptTimeoutMs = Math.min(waitReadyMs, 1000);
  return Math.min(defaultTimeoutMs, Math.max(minAttemptTimeoutMs, remainingBeforeAttemptMs));
}

async function probeHealthWithWait(ctx: {
  readonly baseUrl: string;
  readonly maxLatencyMs: number;
  readonly waitReadyMs: number;
  readonly fetchImpl: typeof fetch;
  readonly nowMs: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}): Promise<VerifyCheckResult> {
  const deadline = ctx.nowMs() + ctx.waitReadyMs;
  const stepMs = Math.min(250, Math.max(25, Math.floor(ctx.waitReadyMs / 10) || 25));
  const defaultTimeoutMs = Math.max(1000, ctx.maxLatencyMs * 2);
  let attempt = 0;
  while (true) {
    const remainingBeforeAttemptMs = attempt === 0 ? ctx.waitReadyMs : deadline - ctx.nowMs();
    attempt += 1;
    const fetched = await fetchProbe({
      url: `${ctx.baseUrl}/healthz`,
      maxLatencyMs: ctx.maxLatencyMs,
      fetchImpl: ctx.fetchImpl,
      nowMs: ctx.nowMs,
      timeoutMs: resolveHealthAttemptTimeoutMs(
        ctx.waitReadyMs,
        defaultTimeoutMs,
        remainingBeforeAttemptMs,
      ),
    });
    const remainingMs =
      ctx.waitReadyMs > 0 && shouldRetryHealthProbe(fetched) ? deadline - ctx.nowMs() : 0;
    if (remainingMs > 0) {
      await ctx.sleep(Math.min(stepMs, remainingMs));
      continue;
    }
    if (fetched.requestError) {
      return buildVerifyCheckResult("/healthz", fetched.probe, [fetched.requestError]);
    }
    return validateHealthJson(fetched.probe);
  }
}

export async function verifyLiveMonitor(options: VerifyMonitorOptions = {}): Promise<VerifyReport> {
  const baseUrl = trimTrailingSlashes(options.url ?? DEFAULT_VERIFY_URL);
  const maxLatencyMs = options.maxLatencyMs ?? DEFAULT_MAX_LATENCY_MS;
  const waitReadyMs = options.waitReadyMs ?? 0;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const nowMs = options.nowMs ?? (() => performance.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  const checks: VerifyCheckResult[] = [
    await probeHealthWithWait({ baseUrl, maxLatencyMs, waitReadyMs, fetchImpl, nowMs, sleep }),
  ];

  const routeChecks: ReadonlyArray<
    readonly [string, (p: VerifyProbe) => VerifyCheckResult, ("GET" | "HEAD")?]
  > = [
    ["/", (p) => validateHtmlEndpoint("/", p)],
    ["/trends.html", (p) => validateHtmlEndpoint("/trends.html", p)],
    ["/report", validateReportHtml],
    ["/styles.css", (p) => validateAssetEndpoint("/styles.css", /\{/u, "CSS", p)],
    ["/report.css", (p) => validateAssetEndpoint("/report.css", /\{/u, "CSS", p)],
    ["/favicon.svg", (p) => validateAssetEndpoint("/favicon.svg", /<svg\b/iu, "SVG", p)],
    [
      "/app.js",
      (p) => validateAssetEndpoint("/app.js", /\b(?:import|function|export)\b/u, "JS", p),
    ],
    ["/api/state", validateStateJson],
    ["/api/bottlenecks", validateBottlenecksJson],
    ["/api/status", validateStatusJson],
    ["/api/traces", validateTracesJson],
    ["/api/worktrees", validateWorktreesJson],
    ["/api/fragment", validateFragmentJson],
    ["/api/runs", validateRunsJson],
    ["/api/session", validateSessionJson],
    ["/api/events", validateEventsHead, "HEAD"],
  ];

  for (const [route, validate, method = "GET"] of routeChecks) {
    const label = method === "HEAD" ? `HEAD ${route}` : route;
    const fetched = await fetchProbe({
      url: `${baseUrl}${route}`,
      maxLatencyMs,
      fetchImpl,
      nowMs,
      method,
    });
    checks.push(
      fetched.requestError
        ? buildVerifyCheckResult(label, fetched.probe, [fetched.requestError])
        : validate(fetched.probe),
    );
  }
  checks.push(await checkInvalidHostGuard(baseUrl, maxLatencyMs, options, nowMs));
  const passed = checks.filter((c) => c.ok).length;
  const total = checks.length;
  return Object.freeze({
    ok: passed === total,
    url: baseUrl,
    maxLatencyMs,
    checks: Object.freeze(checks),
    summary: Object.freeze({ passed, failed: total - passed, total }),
  });
}

export function formatVerifySummary(
  report: VerifyReport,
  options: { readonly json?: boolean } = {},
): string {
  if (options.json) return `${JSON.stringify(report, null, 2)}\n`;
  const lines = [
    `Repository automation Live Verification: ${report.ok ? "PASS" : "FAIL"} (${report.summary.passed}/${report.summary.total} checks)`,
    `Target: ${report.url} (latency budget: ${report.maxLatencyMs}ms)`,
    "",
    ...report.checks.map(
      (c) =>
        `[${c.ok ? "PASS" : "FAIL"}] ${c.route} (HTTP ${c.status}, ${c.latencyMs}ms) - ${c.ok ? "ok" : c.errors.join("; ")}`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  let parsed: VerifyArgs;
  try {
    parsed = parseVerifyArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${errorMessage(err)}\n${HELP_TEXT}\n`);
    process.exitCode = 2;
    return;
  }
  if (parsed.help) {
    process.stdout.write(`${HELP_TEXT}\n`);
    return;
  }
  const report = await verifyLiveMonitor(parsed);
  process.stdout.write(formatVerifySummary(report, parsed));
  process.exitCode = report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
