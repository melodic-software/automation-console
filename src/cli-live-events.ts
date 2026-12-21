/**
 * CLI helpers bridging daemon lifecycle state changes and local artifact/HIL paths
 * to the loopback Web UI server (`StartDashboardServerOptions`).
 */

import { randomBytes, randomUUID } from "node:crypto";
import type { EventEmitter } from "node:events";

import type { LifecycleEventStatus, LifecycleEventType } from "./shared/contracts/index.ts";
import type { FleetStatusReport } from "./shared/types.ts";
import type {
  DashboardServerHandle,
  HilMutationClient,
  HilRouteOptions,
} from "./slices/web-ui/index.ts";

export interface LiveServerExtensionInputs {
  readonly lifecycleEventsPath?: string | undefined;
  readonly runArtifactsDir?: string | undefined;
  readonly hilRepos?: readonly string[] | undefined;
  readonly hilMutationClient?: HilMutationClient | undefined;
  readonly webBaseUrl?: string | undefined;
}

export interface LiveServerExtensions {
  readonly lifecycleEventsPath?: string | undefined;
  readonly runArtifactsDir?: string | undefined;
  readonly hil?: HilRouteOptions | undefined;
}

/** Build optional SSE/artifact/HIL server options from CLI inputs without enabling HIL by default. */
export function buildLiveServerExtensions(inputs: LiveServerExtensionInputs): LiveServerExtensions {
  const repos = (inputs.hilRepos ?? [])
    .map((repo) => repo.trim())
    .filter((repo) => repo.length > 0);
  return {
    ...(inputs.lifecycleEventsPath ? { lifecycleEventsPath: inputs.lifecycleEventsPath } : {}),
    ...(inputs.runArtifactsDir ? { runArtifactsDir: inputs.runArtifactsDir } : {}),
    ...(repos.length > 0
      ? {
          hil: {
            allowedRepositories: repos,
            ...(inputs.hilMutationClient ? { mutationClient: inputs.hilMutationClient } : {}),
            ...(inputs.webBaseUrl ? { webBaseUrl: inputs.webBaseUrl } : {}),
          },
        }
      : {}),
  };
}

interface DaemonUpdateEvent {
  readonly status: FleetStatusReport;
  readonly collector?:
    | { readonly cycleCount?: number | undefined; readonly webBaseUrl?: string | undefined }
    | undefined;
}

interface DaemonErrorEvent {
  readonly message: string;
  readonly observedAt: string;
}

function toRouteSafeRepoSlug(repository: string): string {
  const slug = repository
    .replace(/[^A-Za-z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64);
  return slug || "repo";
}

function eventTypeForPrStatus(status: string): {
  readonly eventType: LifecycleEventType;
  readonly lifecycleStatus: LifecycleEventStatus;
} {
  if (status === "READY") {
    return { eventType: "stage.completed", lifecycleStatus: "completed" };
  }
  if (status === "BLOCKED") {
    return {
      eventType: "human.action_required",
      lifecycleStatus: "waiting-human",
    };
  }
  return { eventType: "stage.progressed", lifecycleStatus: "running" };
}

function buildVerdictDispatchMetadata(
  verdict: FleetStatusReport["repositories"][number]["verdicts"][number],
  sequence: number,
  cycleCount: number,
): Record<string, unknown> {
  if (verdict.status === "BLOCKED") {
    return {
      sequence,
      cycleCount,
      verdictStatus: verdict.status,
      tier: verdict.tier,
      reasons: verdict.reasons,
    };
  }
  if (verdict.status === "WAITING") {
    return {
      sequence,
      cycleCount,
      verdictStatus: verdict.status,
      pendingChecks: verdict.pendingChecks,
    };
  }
  return { sequence, cycleCount, verdictStatus: verdict.status };
}

function createTraceparent(): string {
  return `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`;
}

function buildPrTransitionEvent(
  repoStatus: FleetStatusReport["repositories"][number],
  verdict: FleetStatusReport["repositories"][number]["verdicts"][number],
  sequence: number,
  cycleCount: number,
  webBaseUrl = "https://github.com",
) {
  const repoSlug = toRouteSafeRepoSlug(repoStatus.repository);
  const mapped = eventTypeForPrStatus(verdict.status);
  const prUrl = `${webBaseUrl}/${repoStatus.repository}/pull/${verdict.number}`;
  return {
    eventName: mapped.eventType,
    payload: {
      schemaVersion: 1,
      eventId: randomUUID(),
      eventType: mapped.eventType,
      timestamp: repoStatus.observedAt,
      traceparent: createTraceparent(),
      repository: repoStatus.repository,
      stage: "pr-pipeline",
      status: mapped.lifecycleStatus,
      changeRef: {
        provider: "github",
        id: String(verdict.number),
        url: prUrl,
        headSha: verdict.headSha,
      },
      runRef: {
        id: `cycle-${cycleCount}-${repoSlug}-pr-${verdict.number}`,
        url: prUrl,
        runner: "github-actions",
        attempt: 1,
      },
      deepLinks: [{ label: `PR #${verdict.number}`, url: prUrl }],
      dispatchMetadata: buildVerdictDispatchMetadata(verdict, sequence, cycleCount),
    },
  };
}

function normalizeBaseUrl(raw: string | undefined, fallback: string): string {
  return (raw?.trim() || fallback).replace(/\/+$/u, "");
}

/**
 * Subscribe to daemon `update` and `cycle-error` events and emit normalized SSE
 * transitions whenever repository PR states change or a cycle error occurs.
 */
export function bridgeDaemonEventsToSse(
  daemonEvents: EventEmitter,
  publishEvent: DashboardServerHandle["publishEvent"],
  options?: { readonly webBaseUrl?: string | undefined },
): () => void {
  const defaultWebBaseUrl = normalizeBaseUrl(options?.webBaseUrl, "https://github.com");
  const lastVerdictState = new Map<string, string>();
  let sequence = 0;

  const onUpdate = (state: DaemonUpdateEvent): void => {
    const cycleCount = state.collector?.cycleCount ?? 0;
    const baseUrl = normalizeBaseUrl(state.collector?.webBaseUrl, defaultWebBaseUrl);
    const activeKeys = new Set<string>();
    for (const repoStatus of state.status.repositories) {
      for (const verdict of repoStatus.verdicts) {
        const key = `${repoStatus.repository}#${verdict.number}`;
        activeKeys.add(key);
        const signature = `${verdict.status}:${verdict.headSha}`;
        if (lastVerdictState.get(key) === signature) continue;
        lastVerdictState.set(key, signature);
        sequence += 1;
        const transition = buildPrTransitionEvent(
          repoStatus,
          verdict,
          sequence,
          cycleCount,
          baseUrl,
        );
        publishEvent(transition.payload, { eventName: transition.eventName });
      }
    }
    for (const existingKey of lastVerdictState.keys()) {
      if (!activeKeys.has(existingKey)) lastVerdictState.delete(existingKey);
    }
  };

  const onError = (err: DaemonErrorEvent): void => {
    sequence += 1;
    publishEvent(
      {
        schemaVersion: 1,
        eventId: randomUUID(),
        eventType: "stage.failed",
        timestamp: err.observedAt,
        traceparent: createTraceparent(),
        repository: "*",
        stage: "daemon-cycle",
        status: "failed",
        runRef: {
          id: `cycle-error-${sequence}`,
          url: defaultWebBaseUrl,
          runner: "github-actions",
          attempt: 1,
        },
        deepLinks: [],
        dispatchMetadata: { message: err.message },
      },
      { eventName: "stage.failed" },
    );
  };

  daemonEvents.on("update", onUpdate);
  daemonEvents.on("cycle-error", onError);
  return () => {
    daemonEvents.off("update", onUpdate);
    daemonEvents.off("cycle-error", onError);
  };
}
