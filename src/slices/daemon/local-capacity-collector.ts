import { readFileSync, statfsSync } from "node:fs";
import os from "node:os";
import process from "node:process";

import {
  createObservationEnvelope,
  type DataSourceCollectContext,
  type DataSourceCollector,
  type LocalCapacitySnapshot,
  type ObservationEnvelope,
  okPortResult,
  type PortResult,
} from "../../shared/ports/index.ts";

/** Parsed Linux `/proc/meminfo` totals in bytes. */
export interface ParsedProcMeminfo {
  readonly memTotalBytes: number;
  readonly memAvailableBytes: number;
}

/** Injectable OS and filesystem probes for LocalCapacityCollector. */
export interface LocalCapacityCollectorOptions {
  readonly worktreesPath?: string | undefined;
  readonly tmpPath?: string | undefined;
  readonly procMeminfoPath?: string | undefined;
  readonly getActiveLocalAgents?: (() => number) | undefined;
  readonly readCpus?: (() => readonly unknown[]) | undefined;
  readonly readLoadavg?: (() => readonly number[]) | undefined;
  readonly readTotalMem?: (() => number) | undefined;
  readonly readFreeMem?: (() => number) | undefined;
  readonly readTextFile?: ((filePath: string) => string | null) | undefined;
  readonly readStatfs?:
    | ((targetPath: string) => { readonly bavail: number; readonly bsize: number } | null)
    | undefined;
}

const PROC_MEMINFO_LINE_RE = /^(MemTotal|MemAvailable):\s*(\d+)\s*kB$/u;

/** Parse Linux `/proc/meminfo` text to extract `MemTotal` and `MemAvailable` in bytes. */
export function parseProcMeminfo(content: string): ParsedProcMeminfo | null {
  let memTotalKiB: number | null = null;
  let memAvailableKiB: number | null = null;

  for (const rawLine of content.split(/\r?\n/u)) {
    const match = PROC_MEMINFO_LINE_RE.exec(rawLine.trim());
    if (!match) continue;
    const key = match[1];
    const value = Number.parseInt(match[2] ?? "", 10);
    if (!Number.isFinite(value) || value < 0) continue;
    if (key === "MemTotal") memTotalKiB = value;
    else if (key === "MemAvailable") memAvailableKiB = value;
  }

  if (memTotalKiB === null || memAvailableKiB === null || memTotalKiB <= 0) {
    return null;
  }
  return Object.freeze({
    memTotalBytes: memTotalKiB * 1024,
    memAvailableBytes: Math.min(memAvailableKiB, memTotalKiB) * 1024,
  });
}

function defaultReadTextFile(filePath: string): string | null {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function defaultReadStatfs(
  targetPath: string,
): { readonly bavail: number; readonly bsize: number } | null {
  try {
    const stats = statfsSync(targetPath);
    return { bavail: Number(stats.bavail), bsize: Number(stats.bsize) };
  } catch {
    return null;
  }
}

function computeFreeBytes(
  stat: { readonly bavail: number; readonly bsize: number } | null,
): number | null {
  if (!stat) return null;
  if (!Number.isFinite(stat.bavail) || !Number.isFinite(stat.bsize)) return null;
  if (stat.bavail < 0 || stat.bsize <= 0) return null;
  return Math.floor(stat.bavail * stat.bsize);
}

function roundRatio(value: number): number {
  const clamped = Math.min(1, Math.max(0, value));
  return Math.round(clamped * 10_000) / 10_000;
}

function readCpuSnapshot(
  readCpus: () => readonly unknown[],
  readLoadavg: () => readonly number[],
): { readonly cpuCount: number; readonly loadAvg1m: number; readonly cpuUtilizationRatio: number } {
  const cpuCount = Math.max(1, readCpus().length);
  const loadAvg1mRaw = readLoadavg()[0] ?? 0;
  const loadAvg1m = Number.isFinite(loadAvg1mRaw) && loadAvg1mRaw >= 0 ? loadAvg1mRaw : 0;
  return {
    cpuCount,
    loadAvg1m: Math.round(loadAvg1m * 100) / 100,
    cpuUtilizationRatio: roundRatio(loadAvg1m / cpuCount),
  };
}

function readMemorySnapshot(
  procText: string | null,
  readTotalMem: () => number,
  readFreeMem: () => number,
): {
  readonly memTotalBytes: number;
  readonly memAvailableBytes: number;
  readonly memAvailableRatio: number;
  readonly source: "linux-proc" | "os-fallback";
} {
  const procMem = procText === null ? null : parseProcMeminfo(procText);
  const memTotalBytes = procMem ? procMem.memTotalBytes : Math.max(0, readTotalMem());
  const memAvailableBytes = procMem ? procMem.memAvailableBytes : Math.max(0, readFreeMem());
  return {
    memTotalBytes,
    memAvailableBytes,
    memAvailableRatio: memTotalBytes > 0 ? roundRatio(memAvailableBytes / memTotalBytes) : 0,
    source: procMem ? "linux-proc" : "os-fallback",
  };
}

/** Create a zero-quota host capacity collector implementing DataSourceCollector. */
export function createLocalCapacityCollector(
  options: LocalCapacityCollectorOptions = {},
): DataSourceCollector<LocalCapacitySnapshot> {
  const worktreesPath = options.worktreesPath?.trim() || process.cwd();
  const tmpPath = options.tmpPath?.trim() || os.tmpdir() || "/tmp";
  const procMeminfoPath = options.procMeminfoPath ?? "/proc/meminfo";
  const readCpus = options.readCpus ?? (() => os.cpus());
  const readLoadavg = options.readLoadavg ?? (() => os.loadavg());
  const readTotalMem = options.readTotalMem ?? (() => os.totalmem());
  const readFreeMem = options.readFreeMem ?? (() => os.freemem());
  const readText = options.readTextFile ?? defaultReadTextFile;
  const readStatfs = options.readStatfs ?? defaultReadStatfs;
  const getActiveLocalAgents = options.getActiveLocalAgents ?? (() => 0);

  async function collect(
    ctx: DataSourceCollectContext,
  ): Promise<PortResult<ObservationEnvelope<LocalCapacitySnapshot>>> {
    const cpu = readCpuSnapshot(readCpus, readLoadavg);
    const mem = readMemorySnapshot(readText(procMeminfoPath), readTotalMem, readFreeMem);
    const activeRaw = getActiveLocalAgents();
    const activeLocalAgents =
      Number.isFinite(activeRaw) && activeRaw > 0 ? Math.trunc(activeRaw) : 0;

    const snapshot: LocalCapacitySnapshot = Object.freeze({
      observedAt: ctx.observedAt,
      ...cpu,
      ...mem,
      worktreesPath,
      worktreesFreeBytes: computeFreeBytes(readStatfs(worktreesPath)),
      tmpFreeBytes: computeFreeBytes(readStatfs(tmpPath)),
      activeLocalAgents,
    });

    return okPortResult(
      createObservationEnvelope({
        source: "local-capacity",
        observedAt: ctx.observedAt,
        freshness: "fresh",
        data: snapshot,
      }),
    );
  }

  return Object.freeze({
    sourceId: "local-capacity",
    collect,
  });
}
