import { execFile } from "node:child_process";

import { errorMessage } from "../../shared/guards.ts";
import type { HostSystemdSnapshot, HostSystemdUnitStatus } from "../../shared/host-health-types.ts";
import {
  createObservationEnvelope,
  type DataSourceCollectContext,
  type DataSourceCollector,
  type ObservationEnvelope,
  okPortResult,
  type PortResult,
} from "../../shared/ports/index.ts";

/** Signature of an injectable execFile implementation for read-only systemctl probes. */
export type SystemctlExecFileImpl = (
  file: string,
  args: readonly string[],
  options: { readonly timeout: number; readonly maxBuffer: number },
) => Promise<{ readonly stdout: string; readonly stderr: string }>;

/** Options configuring the read-only host systemd user unit collector. */
export interface HostSystemdCollectorOptions {
  readonly units?: readonly string[] | undefined;
  readonly timeoutMs?: number | undefined;
  readonly execFileImpl?: SystemctlExecFileImpl | undefined;
}

/** Default allowlisted user-level systemd units probed when none are explicitly configured. */
export const DEFAULT_SYSTEMD_UNITS: readonly string[] = Object.freeze([
  "automation-console.service",
  "automation-console-refresh.timer",
]);

const SYSTEMD_UNIT_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9@._-]{0,127}\.(?:service|timer)$/u;
const SYSTEMCTL_PROPERTIES =
  "Id,LoadState,ActiveState,SubState,UnitFileState,ActiveEnterTimestamp,NextElapseUSecRealtime,Result";
const DEFAULT_TIMEOUT_MS = 3000;
const MAX_OUTPUT_BYTES = 256 * 1024;

/** Return whether a unit name is a safe allowlisted `.service` or `.timer` unit identifier. */
export function isAllowlistedSystemdUnit(unit: string): boolean {
  const trimmed = unit.trim();
  return SYSTEMD_UNIT_NAME_RE.test(trimmed) && !trimmed.includes("..");
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  options: { readonly timeout: number; readonly maxBuffer: number },
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { timeout: options.timeout, maxBuffer: options.maxBuffer, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
  });
}

function parsePropertyBlock(block: string): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of block.split(/\r?\n/u)) {
    const eqIdx = rawLine.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = rawLine.slice(0, eqIdx).trim();
    const val = rawLine.slice(eqIdx + 1).trim();
    if (key) map.set(key, val);
  }
  return map;
}

function isUnitHealthy(loadState: string, activeState: string, kind: "service" | "timer"): boolean {
  if (loadState !== "loaded") return false;
  if (activeState === "active") return true;
  return kind === "timer" && activeState === "waiting";
}

function optValue(props: ReadonlyMap<string, string>, key: string): string | undefined {
  const val = props.get(key)?.trim();
  if (!val || val === "n/a" || val === "0") return undefined;
  return val;
}

function parseSingleSystemdBlock(
  block: string,
  allowlist: ReadonlySet<string>,
): HostSystemdUnitStatus | null {
  const props = parsePropertyBlock(block);
  const id = props.get("Id")?.trim() ?? "";
  if (!id || !allowlist.has(id)) return null;
  const kind: "service" | "timer" = id.endsWith(".timer") ? "timer" : "service";
  const loadState = props.get("LoadState") ?? "unknown";
  const activeState = props.get("ActiveState") ?? "unknown";
  const subState = props.get("SubState") ?? "unknown";
  const unitFileState = props.get("UnitFileState") ?? "unknown";
  const activeSince = optValue(props, "ActiveEnterTimestamp");
  const nextElapse = optValue(props, "NextElapseUSecRealtime");
  const result = optValue(props, "Result");

  return Object.freeze({
    unit: id,
    kind,
    loadState,
    activeState,
    subState,
    unitFileState,
    healthy: isUnitHealthy(loadState, activeState, kind),
    ...(activeSince ? { activeSince } : {}),
    ...(nextElapse ? { nextElapse } : {}),
    ...(result ? { result } : {}),
  });
}

/** Parse `systemctl --user show` stdout into structured HostSystemdUnitStatus records. */
export function parseSystemctlShowOutput(
  stdout: string,
  allowlist: ReadonlySet<string>,
): readonly HostSystemdUnitStatus[] {
  const blocks = stdout
    .split(/\r?\n\r?\n+/u)
    .map((b) => b.trim())
    .filter((b) => b.length > 0);
  const units: HostSystemdUnitStatus[] = [];
  for (const block of blocks) {
    const entry = parseSingleSystemdBlock(block, allowlist);
    if (entry) units.push(entry);
  }
  return Object.freeze(units);
}

function buildUnavailableEnvelope(
  observedAt: string,
  reason: string,
): PortResult<ObservationEnvelope<HostSystemdSnapshot>> {
  const data: HostSystemdSnapshot = Object.freeze({
    available: false,
    observedAt,
    units: Object.freeze([]),
    reason,
  });
  return okPortResult(
    createObservationEnvelope({
      source: "host-systemd",
      observedAt,
      freshness: "unavailable",
      data,
      warning: reason,
    }),
  );
}

function describeSystemctlError(error: unknown): string {
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  if (code === "ENOENT") return "systemctl binary not installed on host";
  if (code === "EACCES") return "systemctl execution not permitted";
  const msg = errorMessage(error);
  if (/Failed to connect to bus|System has not been booted with systemd/iu.test(msg)) {
    return "systemd user session unavailable on host";
  }
  return `systemctl user probe failed: ${msg.slice(0, 160)}`;
}

/** Create a fail-graceful read-only systemd user unit collector implementing DataSourceCollector. */
export function createHostSystemdCollector(
  options: HostSystemdCollectorOptions = {},
): DataSourceCollector<HostSystemdSnapshot> {
  const requested = options.units ?? DEFAULT_SYSTEMD_UNITS;
  const usingDefaults = options.units === undefined;
  const validUnits = [...new Set(requested.map((u) => u.trim()).filter(isAllowlistedSystemdUnit))];
  const allowlist = new Set(validUnits);
  const timeoutMs = Math.max(250, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const runExecFile = options.execFileImpl ?? defaultExecFile;

  async function collect(
    ctx: DataSourceCollectContext,
  ): Promise<PortResult<ObservationEnvelope<HostSystemdSnapshot>>> {
    if (validUnits.length === 0) {
      return buildUnavailableEnvelope(ctx.observedAt, "No allowlisted systemd units configured");
    }

    const args = [
      "--user",
      "show",
      `--property=${SYSTEMCTL_PROPERTIES}`,
      "--no-pager",
      ...validUnits,
    ];

    try {
      const { stdout } = await runExecFile("systemctl", args, {
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
      });
      const parsedUnits = parseSystemctlShowOutput(stdout, allowlist);
      const loadedUnits = parsedUnits.filter((u) => u.loadState !== "not-found");
      const units =
        usingDefaults && loadedUnits.length > 0 ? Object.freeze(loadedUnits) : parsedUnits;
      const snapshot: HostSystemdSnapshot = Object.freeze({
        available: true,
        observedAt: ctx.observedAt,
        units,
      });
      return okPortResult(
        createObservationEnvelope({
          source: "host-systemd",
          observedAt: ctx.observedAt,
          freshness: "fresh",
          data: snapshot,
        }),
      );
    } catch (error) {
      return buildUnavailableEnvelope(ctx.observedAt, describeSystemctlError(error));
    }
  }

  return Object.freeze({
    sourceId: "host-systemd",
    collect,
  });
}
