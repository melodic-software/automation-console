import { randomUUID } from "node:crypto";
import type { EventEmitter } from "node:events";
import process from "node:process";

import type { LifecycleEventStatus, LifecycleEventType } from "./shared/contracts/index.ts";
import { compactObject, trimTrailingSlashes } from "./shared/guards.ts";
import type { FleetStatusReport } from "./shared/types.ts";
import type { IncomingDaemonEvent } from "./slices/daemon/index.ts";
import {
  createTraceparent,
  type DashboardServerHandle,
  type HilMutationClient,
  type HilRouteOptions,
} from "./slices/web-ui/index.ts";

export interface LiveServerExtensionInputs {
  readonly lifecycleEventsPath?: string | undefined;
  readonly runArtifactsDir?: string | undefined;
  readonly hilRepos?: readonly string[] | undefined;
  readonly hilOrgs?: readonly string[] | undefined;
  readonly failoverWorkflow?: string | undefined;
  readonly failoverRepository?: string | undefined;
  readonly failoverTargetTiers?: readonly string[] | undefined;
  readonly failoverRollbackTier?: string | undefined;
  readonly hilMutationClient?: HilMutationClient | undefined;
  readonly webBaseUrl?: string | undefined;
}

export interface LiveServerExtensions {
  readonly lifecycleEventsPath?: string | undefined;
  readonly runArtifactsDir?: string | undefined;
  readonly hil?: HilRouteOptions | undefined;
}

function resolveHilOrgs(
  repos: readonly string[],
  rawOrgs: readonly string[] | undefined,
): readonly string[] {
  const cliOrgs = (rawOrgs ?? []).map((o) => o.trim()).filter(Boolean);
  if (repos.length > 0 || cliOrgs.length > 0) return [...new Set(cliOrgs)];
  const envOrgs = (process.env.AUTOMATION_CONSOLE_HIL_ORG ?? "")
    .split(/[\s,]+/u)
    .map((o) => o.trim())
    .filter(Boolean);
  return [...new Set(envOrgs)];
}

export function buildLiveServerExtensions(inputs: LiveServerExtensionInputs): LiveServerExtensions {
  const repos = (inputs.hilRepos ?? []).map((repo) => repo.trim()).filter(Boolean);
  const orgs = resolveHilOrgs(repos, inputs.hilOrgs);
  const hil: HilRouteOptions | undefined =
    repos.length > 0 || orgs.length > 0
      ? {
          allowedRepositories: repos,
          ...(orgs.length > 0 ? { allowedOrgs: orgs } : {}),
          ...compactObject({
            failoverWorkflow: inputs.failoverWorkflow || undefined,
            failoverRepository: inputs.failoverRepository || undefined,
            failoverTargetTiers: inputs.failoverTargetTiers?.length
              ? inputs.failoverTargetTiers
              : undefined,
            failoverRollbackTier: inputs.failoverRollbackTier || undefined,
            mutationClient: inputs.hilMutationClient,
            webBaseUrl: inputs.webBaseUrl || undefined,
          }),
        }
      : undefined;
  return compactObject({
    lifecycleEventsPath: inputs.lifecycleEventsPath || undefined,
    runArtifactsDir: inputs.runArtifactsDir || undefined,
    hil,
  });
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

function buildPrTransitionEvent(
  repoStatus: FleetStatusReport["repositories"][number],
  verdict: FleetStatusReport["repositories"][number]["verdicts"][number],
  sequence: number,
  cycleCount: number,
  webBaseUrl: string,
) {
  const repoSlug = toRouteSafeRepoSlug(repoStatus.repository);
  const mapped = eventTypeForPrStatus(verdict.status);
  const prUrl = `${webBaseUrl}/${repoStatus.repository}/pull/${verdict.number}`;
  return {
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
  };
}

function normalizeBaseUrl(raw: string | undefined, fallback: string): string {
  return trimTrailingSlashes(raw?.trim() || fallback);
}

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
        const payload = buildPrTransitionEvent(repoStatus, verdict, sequence, cycleCount, baseUrl);
        publishEvent(payload, { eventName: payload.eventType });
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

  const onExternalEvent = (ev: IncomingDaemonEvent): void => {
    sequence += 1;
    const repo = ev.repository ?? "*";
    const targetUrl = ev.entityUrl ?? defaultWebBaseUrl;
    publishEvent(
      {
        schemaVersion: 1,
        eventId: randomUUID(),
        eventType: "stage.progressed",
        timestamp: ev.observedAt ?? new Date().toISOString(),
        traceparent: createTraceparent(),
        repository: repo,
        stage: "event-source",
        status: "running",
        runRef: {
          id: `event-source-${sequence}`,
          url: targetUrl,
          runner: "github-actions",
          attempt: 1,
        },
        deepLinks: ev.entityUrl ? [{ label: ev.type, url: ev.entityUrl }] : [],
        dispatchMetadata: {
          eventType: ev.type,
          ...(ev.source ? { source: ev.source } : {}),
        },
      },
      { eventName: "event-source.received", persist: false },
    );
  };

  daemonEvents.on("update", onUpdate);
  daemonEvents.on("cycle-error", onError);
  daemonEvents.on("external-event", onExternalEvent);
  return () => {
    daemonEvents.off("update", onUpdate);
    daemonEvents.off("cycle-error", onError);
    daemonEvents.off("external-event", onExternalEvent);
  };
}
