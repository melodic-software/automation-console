import { randomUUID } from "node:crypto";
import path from "node:path";

import { scrubSecretText } from "../secret-scrub.ts";
import type { HarnessAdapter, HarnessRegistry } from "./harnesses.ts";
import {
  isAllowedSessionCategory,
  type ManagedTerminalSession,
  type PatchManagedSessionInput,
  resolveSessionUiCategory,
  type SpawnManagedSessionInput,
  sanitizeSessionStr,
  sanitizeSessionUrl,
} from "./tmux-session-types.ts";

/** Validate harness and environment selection for spawning a managed session. */
export function resolveSpawnAdapterAndEnv(
  registry: HarnessRegistry,
  input: SpawnManagedSessionInput,
): { readonly adapter: HarnessAdapter; readonly environment: "wsl" | "windows" } {
  const harnessId = sanitizeSessionStr(input.harnessId || "shell");
  const adapter = registry.getAdapter(harnessId);
  if (!adapter) throw new RangeError(`Unknown harness "${harnessId}"`);
  if (!adapter.available) {
    throw new Error(`Harness "${adapter.label}" is not installed on this host`);
  }
  const envRaw = sanitizeSessionStr(input.environment, 16).toLowerCase() || "wsl";
  const envInfo = adapter.getEnvironment(envRaw);
  if (!envInfo) throw new RangeError(`Unsupported environment "${envRaw}" (allowed: wsl, windows)`);
  if (!envInfo.available) {
    throw new RangeError(`Harness "${adapter.label}" is not installed in environment "${envRaw}"`);
  }
  return { adapter, environment: envInfo.id };
}

/** Validate and resolve plugin-profile args, rejecting unsupported harnesses or Windows interop. */
export function resolveProfileArgsForEnvironment(params: {
  readonly registry: HarnessRegistry;
  readonly adapter: HarnessAdapter;
  readonly environment: "wsl" | "windows";
  readonly profileId: string;
  readonly cwd: string;
}): readonly string[] {
  const { registry, adapter, environment, profileId, cwd } = params;
  if (!profileId) return [];
  if (!adapter.supportsPluginProfiles) {
    throw new RangeError(`Harness "${adapter.id}" does not support plugin profiles`);
  }
  if (environment === "windows") {
    throw new RangeError("Plugin profiles are not supported in the Windows environment");
  }
  return registry.resolvePluginProfileArgs(profileId, cwd);
}

/** Construct a fresh ManagedTerminalSession ledger record from validated spawn inputs. */
export function buildInitialSessionRecord(params: {
  readonly input: SpawnManagedSessionInput;
  readonly adapter: HarnessAdapter;
  readonly environment: "wsl" | "windows";
  readonly validatedOptions: Readonly<Record<string, string | boolean>>;
  readonly cwd: string;
  readonly profileId: string;
  readonly hostId: string;
}): ManagedTerminalSession {
  const { input, adapter, environment, validatedOptions, cwd, profileId, hostId } = params;
  const shortId = randomUUID().replaceAll("-", "").slice(0, 10);
  const now = new Date().toISOString();
  const defaultLabel =
    environment === "windows" && adapter.id === "shell" ? "PowerShell 7" : adapter.label;
  const itemId = sanitizeSessionStr(input.itemId, 160);
  const playbookId = sanitizeSessionStr(input.playbookId, 80);
  return {
    id: `sess-${shortId}`,
    tmuxName: `ac_${shortId}`,
    hostId: sanitizeSessionStr(input.hostId, 128) || hostId,
    environment,
    options: validatedOptions,
    profileId,
    harnessId: adapter.id,
    harnessLabel: defaultLabel,
    harnessSessionId: randomUUID(),
    harnessResumeId: null,
    title:
      scrubSecretText(sanitizeSessionStr(input.title, 100)) ||
      `${defaultLabel} · ${path.basename(cwd)}`,
    category: resolveSessionUiCategory(input.category, itemId, playbookId),
    ...(input.portCategory ? { portCategory: input.portCategory } : {}),
    playbookId,
    notes: scrubSecretText(sanitizeSessionStr(input.notes, 1000)),
    repo: sanitizeSessionStr(input.repo, 120),
    ...(input.branch ? { branch: sanitizeSessionStr(input.branch, 120) } : {}),
    entityRef: sanitizeSessionStr(input.entityRef, 80),
    itemId,
    itemTitle: sanitizeSessionStr(input.itemTitle, 200),
    itemUrl: sanitizeSessionUrl(input.itemUrl, 300),
    cwd,
    initialPrompt: scrubSecretText(sanitizeSessionStr(input.initialPrompt, 4000)),
    parked: false,
    archived: false,
    stoppedByUser: false,
    createdAt: now,
    updatedAt: now,
    resumeCount: 0,
    lastKnownState: "running",
    state: "running",
    exitCode: null,
    lastSnapshot: "",
    lastErrorOutput: "",
    snapshotAt: null,
    attachedClients: 0,
    livePane: true,
  };
}

/** Apply validated metadata updates onto a persisted ManagedTerminalSession. */
export function applySessionPatch(
  cur: ManagedTerminalSession,
  patch: PatchManagedSessionInput,
): ManagedTerminalSession {
  const nextTitle =
    patch.title === undefined ? cur.title : scrubSecretText(sanitizeSessionStr(patch.title, 100));
  if (!nextTitle) throw new RangeError("Session title must be a non-empty string");
  const nextCat =
    patch.category === undefined ? cur.category : sanitizeSessionStr(patch.category).toLowerCase();
  if (!isAllowedSessionCategory(nextCat)) {
    throw new RangeError(`Invalid category "${patch.category}"`);
  }
  const optStr = (val: string | null | undefined, prev: string, max: number) =>
    val === undefined ? prev : sanitizeSessionStr(val, max);
  const nextItemUrl =
    patch.itemUrl === undefined ? cur.itemUrl : sanitizeSessionUrl(patch.itemUrl, 300);
  return {
    ...cur,
    title: nextTitle,
    category: nextCat,
    itemId: optStr(patch.itemId, cur.itemId, 160),
    itemTitle: optStr(patch.itemTitle, cur.itemTitle, 200),
    itemUrl: nextItemUrl,
    notes: scrubSecretText(optStr(patch.notes, cur.notes, 1000)),
    ...(patch.archived === undefined ? {} : { archived: patch.archived }),
    updatedAt: new Date().toISOString(),
  };
}

/** Compute cleanup cutoff timestamp from an ISO string or relative age in days. */
export function resolveCleanupCutoffMs(opts: {
  readonly mode?: string | undefined;
  readonly olderThanDays?: number | undefined;
  readonly olderThanIso?: string | undefined;
}): number {
  if (opts.mode !== "purge-old") return 0;
  const parsed = opts.olderThanIso ? Date.parse(opts.olderThanIso) : Number.NaN;
  if (Number.isFinite(parsed)) return parsed;
  const days = opts.olderThanDays ?? 7;
  if (!(days > 0)) throw new RangeError("olderThanDays must be greater than 0");
  return Date.now() - days * 86_400_000;
}

/** Determine whether cleanup keeps, archives, or purges a given session record. */
export function classifyCleanupAction(
  session: ManagedTerminalSession,
  mode: string,
  cutoffMs: number,
  includeArchived = true,
): "keep" | "archive" | "purge" {
  if (session.archived && !includeArchived) return "keep";
  const finished = session.state === "exited" || session.state === "stopped";
  if (mode === "archive-finished" && finished) return "archive";
  if (mode === "purge-finished" && finished) return "purge";
  const updatedMs = Date.parse(session.updatedAt || session.createdAt) || 0;
  if (
    mode === "purge-old" &&
    session.state !== "running" &&
    updatedMs > 0 &&
    updatedMs < cutoffMs
  ) {
    return "purge";
  }
  return "keep";
}
