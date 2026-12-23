import type {
  BottleneckFinding,
  PerfBudgetOffender,
  RepoSnapshotInput,
} from "../../shared/types.ts";
import { compareOffenders, synthesizeGitHubRunUrl } from "./perf-offenders.ts";

const MS_PER_MINUTE = 60_000;
const SLIM_CANDIDATE_MAX_MS = 5 * MS_PER_MINUTE;
const X64_CANDIDATE_MIN_MS = 2 * MS_PER_MINUTE;
const X64_CANDIDATE_MEDIUM_MS = 10 * MS_PER_MINUTE;
const X64_CANDIDATE_HIGH_MS = 60 * MS_PER_MINUTE;
const X64_CANDIDATE_MIN_COUNT = 2;
const X64_CANDIDATE_MEDIUM_COUNT = 5;

const CANCELLED_WASTE_MIN_MS = MS_PER_MINUTE;
const CANCELLED_WASTE_MEDIUM_MS = 5 * MS_PER_MINUTE;
const CANCELLED_WASTE_HIGH_MS = 30 * MS_PER_MINUTE;
const CANCELLED_WASTE_MEDIUM_COUNT = 2;
const CANCELLED_WASTE_HIGH_COUNT = 5;
const MAX_TOP_OFFENDERS = 10;

const STANDARD_X64_LABEL_RE = /^(?:ubuntu-(?:latest|\d{2}\.\d{2})|linux-x64|ubuntu)$/iu;
const NON_CANDIDATE_RUNNER_RE =
  /(?:slim|arm(?:64)?|self[-_ ]?hosted|scale[-_ ]?set|macos|windows)/iu;
const HEAVY_SLIM_BLOCKER_RE =
  /\b(?:docker|container|qemu|android|xcode|cross[-_ ]?compile|release[-_ ]?binary|e2e[-_ ]?browser|playwright)\b/iu;
const X86_ONLY_BLOCKER_RE = /\b(?:x86|amd64[-_ ]?only|win32|msvc|intel[-_ ]?only)\b/iu;

type CandidateTargetTier = "slim" | "arm";

interface X64CandidateRecord {
  readonly key: string;
  readonly repository: string;
  readonly job: string;
  readonly durationMs: number;
  readonly targetTier: CandidateTargetTier;
  readonly url?: string | undefined;
  readonly recordedAt?: string | undefined;
}

interface CancelledRunRecord {
  readonly key: string;
  readonly repository: string;
  readonly job: string;
  readonly durationMs: number;
  readonly url?: string | undefined;
  readonly recordedAt?: string | undefined;
}

function readStr(ev: Record<string, unknown>, key: string): string {
  const val = ev[key];
  return typeof val === "string" ? val.trim() : "";
}

function readPosMs(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function readEventDurationMs(ev: Record<string, unknown>): number {
  const exec = readPosMs(ev.execDurationMs);
  if (exec > 0) return exec;
  const dur = readPosMs(ev.durationMs);
  if (dur > 0) return dur;
  return readPosMs(ev.totalBillableMs);
}

function readRunnerLabels(ev: Record<string, unknown>): readonly string[] {
  const raw = Array.isArray(ev.runnerLabels)
    ? ev.runnerLabels
    : Array.isArray(ev.labels)
      ? ev.labels
      : [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim() !== "") out.push(item.trim());
  }
  const single = readStr(ev, "runner") || readStr(ev, "runnerLabel") || readStr(ev, "runnerOs");
  if (single !== "") out.push(single);
  return out;
}

function readUbuntuBillableMs(ev: Record<string, unknown>): number {
  if (ev.kind !== "runner-billing") return 0;
  const byOs = ev.byOs;
  if (!byOs || typeof byOs !== "object" || Array.isArray(byOs)) return 0;
  const rec = byOs as Record<string, unknown>;
  const direct = readPosMs(rec.UBUNTU ?? rec.ubuntu);
  if (direct > 0) return direct;
  const nested = rec.UBUNTU ?? rec.ubuntu;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    return readPosMs(
      (nested as Record<string, unknown>).totalMs ?? (nested as Record<string, unknown>).total_ms,
    );
  }
  return 0;
}

function buildRepoDefaultRunnerMap(
  repoSnapshots: readonly RepoSnapshotInput[],
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const snap of repoSnapshots) {
    const runner = snap.convention?.runnerDefault?.trim() ?? "";
    if (runner !== "" && runner !== "none") {
      out.set(`${snap.owner}/${snap.repo}`.toLowerCase(), runner);
    }
  }
  return out;
}

function isStandardX64Labels(labels: readonly string[]): boolean {
  if (labels.length === 0) return false;
  if (labels.some((lbl) => NON_CANDIDATE_RUNNER_RE.test(lbl))) return false;
  return labels.some((lbl) => STANDARD_X64_LABEL_RE.test(lbl));
}

function classifyCandidateTier(jobName: string, durationMs: number): CandidateTargetTier | null {
  if (durationMs <= SLIM_CANDIDATE_MAX_MS && !HEAVY_SLIM_BLOCKER_RE.test(jobName)) {
    return "slim";
  }
  if (!X86_ONLY_BLOCKER_RE.test(jobName)) {
    return "arm";
  }
  return null;
}

function isCancelledEvent(ev: Record<string, unknown>): boolean {
  const outcome = readStr(ev, "outcome").toLowerCase();
  const conclusion = readStr(ev, "conclusion").toLowerCase();
  return outcome === "cancellation" || outcome === "cancelled" || conclusion === "cancelled";
}

function extractEventJobName(ev: Record<string, unknown>): string {
  return (
    readStr(ev, "jobName") ||
    readStr(ev, "workflow") ||
    readStr(ev, "lane") ||
    readStr(ev, "name") ||
    "workflow-run"
  );
}

function extractRunKeyParts(ev: Record<string, unknown>): {
  readonly repository: string;
  readonly runId: string;
  readonly attempt: string;
} {
  const repository = readStr(ev, "repository") || readStr(ev, "repo") || "unknown";
  const rawId = ev.runId ?? ev.id;
  const runId =
    typeof rawId === "number" && Number.isFinite(rawId)
      ? String(Math.trunc(rawId))
      : typeof rawId === "string"
        ? rawId.trim()
        : "";
  const rawAttempt = ev.runAttempt ?? ev.run_attempt;
  const attempt =
    typeof rawAttempt === "number" && Number.isFinite(rawAttempt) && rawAttempt >= 1
      ? String(Math.trunc(rawAttempt))
      : "1";
  return { repository, runId, attempt };
}

function resolveX64CandidateDurationMs(
  ev: Record<string, unknown>,
  repository: string,
  kind: string,
  defaultRunners: ReadonlyMap<string, string>,
): number {
  const labels = readRunnerLabels(ev);
  const ubuntuBillableMs = readUbuntuBillableMs(ev);
  const hasNonCandidateLabel = labels.some((label) => NON_CANDIDATE_RUNNER_RE.test(label));
  if (ubuntuBillableMs > 0 && !hasNonCandidateLabel) return ubuntuBillableMs;
  if (isStandardX64Labels(labels)) return readEventDurationMs(ev);
  const repoDefault = defaultRunners.get(repository.toLowerCase()) ?? "";
  const canUseRepoDefault =
    labels.length === 0 && kind !== "runner-billing" && isStandardX64Labels([repoDefault]);
  return canUseRepoDefault ? readEventDurationMs(ev) : 0;
}

function buildX64Candidate(
  ev: Record<string, unknown>,
  defaultRunners: ReadonlyMap<string, string>,
): X64CandidateRecord | null {
  if (isCancelledEvent(ev)) return null;
  const kind = readStr(ev, "kind");
  const isCandidateKind =
    kind === "perf-check" || kind === "workflow-run" || kind === "runner-billing" || kind === "";
  if (!isCandidateKind) return null;

  const { repository, runId, attempt } = extractRunKeyParts(ev);
  const durationMs = resolveX64CandidateDurationMs(ev, repository, kind, defaultRunners);
  if (durationMs <= 0) return null;

  const job = extractEventJobName(ev);
  const targetTier = classifyCandidateTier(job, durationMs);
  if (targetTier === null) return null;

  const jobId = typeof ev.jobId === "number" ? String(ev.jobId) : "";
  const key = `${repository.toLowerCase()}|${runId || job}|${attempt}|${jobId || job}`;
  const url = readStr(ev, "url") || synthesizeGitHubRunUrl(repository, ev.runId);
  const recordedAt = readStr(ev, "recordedAt") || undefined;
  return { key, repository, job, durationMs, targetTier, url, recordedAt };
}

function buildCancelledRecord(ev: Record<string, unknown>): CancelledRunRecord | null {
  if (!isCancelledEvent(ev)) return null;
  const durationMs = readEventDurationMs(ev);
  if (durationMs <= 0) return null;
  const { repository, runId, attempt } = extractRunKeyParts(ev);
  const job = extractEventJobName(ev);
  const key = runId
    ? `${repository.toLowerCase()}|${runId}|${attempt}`
    : `${repository.toLowerCase()}|${job}|${readStr(ev, "recordedAt")}`;
  const url = readStr(ev, "url") || synthesizeGitHubRunUrl(repository, ev.runId);
  const recordedAt = readStr(ev, "recordedAt") || undefined;
  return { key, repository, job, durationMs, url, recordedAt };
}

function toOffenders<
  T extends {
    readonly job: string;
    readonly repository: string;
    readonly durationMs: number;
    readonly url?: string | undefined;
    readonly recordedAt?: string | undefined;
  },
>(items: readonly T[]): readonly PerfBudgetOffender[] {
  const offenders: PerfBudgetOffender[] = items.map((item) =>
    Object.freeze({
      job: item.job,
      repository: item.repository,
      durationMs: item.durationMs,
      ...(item.url ? { url: item.url } : {}),
      ...(item.recordedAt ? { recordedAt: item.recordedAt } : {}),
    }),
  );
  offenders.sort(compareOffenders);
  return Object.freeze(offenders.slice(0, MAX_TOP_OFFENDERS));
}

function summarizeTopRepos(
  items: readonly { readonly repository: string; readonly durationMs: number }[],
): {
  readonly scopeRepo: string | undefined;
  readonly suffix: string;
} {
  const byRepo = new Map<string, number>();
  for (const item of items) {
    byRepo.set(item.repository, (byRepo.get(item.repository) ?? 0) + item.durationMs);
  }
  const ranked = [...byRepo.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const scopeRepo = ranked.length === 1 ? ranked[0]?.[0] : "fleet";
  const topText = ranked
    .slice(0, 3)
    .map(([repo, ms]) => `${repo} (${(ms / MS_PER_MINUTE).toFixed(1)}m)`)
    .join(", ");
  return { scopeRepo, suffix: topText ? `; repos: ${topText}` : "" };
}

function buildX64CandidatesFinding(
  candidates: readonly X64CandidateRecord[],
): BottleneckFinding | null {
  if (candidates.length === 0) return null;
  const totalMs = candidates.reduce((sum, item) => sum + item.durationMs, 0);
  const meetsThreshold =
    totalMs >= X64_CANDIDATE_MIN_MS || candidates.length >= X64_CANDIDATE_MIN_COUNT;
  if (!meetsThreshold) return null;

  let slimCount = 0;
  let armCount = 0;
  for (const item of candidates) {
    if (item.targetTier === "slim") slimCount += 1;
    else armCount += 1;
  }
  const totalMinutes = (totalMs / MS_PER_MINUTE).toFixed(1);
  const severity: BottleneckFinding["severity"] =
    totalMs >= X64_CANDIDATE_HIGH_MS
      ? "high"
      : totalMs >= X64_CANDIDATE_MEDIUM_MS || candidates.length >= X64_CANDIDATE_MEDIUM_COUNT
        ? "medium"
        : "low";
  const { scopeRepo, suffix } = summarizeTopRepos(candidates);
  const tierParts: string[] = [];
  if (slimCount > 0) tierParts.push(`${slimCount} slim`);
  if (armCount > 0) tierParts.push(`${armCount} ARM`);
  const topOffenders = toOffenders(candidates);

  return Object.freeze({
    id: "kpi-runner-x64-candidates",
    category: "runner-waste" as const,
    severity,
    ...(scopeRepo ? { repository: scopeRepo } : {}),
    metric: "runnerWaste.x64CandidateMs",
    threshold: X64_CANDIDATE_MIN_MS,
    ...(topOffenders.length > 0 ? { topOffenders } : {}),
    summary: `${candidates.length} x64 runner job/run candidate(s) (${totalMinutes}m total; ${tierParts.join(", ")}${suffix})`,
    metricValue: totalMs,
  });
}

function buildCancelledWasteFinding(
  cancelled: readonly CancelledRunRecord[],
): BottleneckFinding | null {
  if (cancelled.length === 0) return null;
  const totalMs = cancelled.reduce((sum, item) => sum + item.durationMs, 0);
  const meetsThreshold =
    totalMs >= CANCELLED_WASTE_MIN_MS || cancelled.length >= CANCELLED_WASTE_MEDIUM_COUNT;
  if (!meetsThreshold) return null;

  const billableMinutes = cancelled.reduce(
    (sum, item) => sum + Math.max(1, Math.ceil(item.durationMs / MS_PER_MINUTE)),
    0,
  );
  const exactMinutes = (totalMs / MS_PER_MINUTE).toFixed(1);
  const severity: BottleneckFinding["severity"] =
    totalMs >= CANCELLED_WASTE_HIGH_MS || cancelled.length >= CANCELLED_WASTE_HIGH_COUNT
      ? "high"
      : totalMs >= CANCELLED_WASTE_MEDIUM_MS || cancelled.length >= CANCELLED_WASTE_MEDIUM_COUNT
        ? "medium"
        : "low";
  const { scopeRepo, suffix } = summarizeTopRepos(cancelled);
  const topOffenders = toOffenders(cancelled);

  return Object.freeze({
    id: "kpi-cancelled-run-waste",
    category: "runner-waste" as const,
    severity,
    ...(scopeRepo ? { repository: scopeRepo } : {}),
    metric: "runnerWaste.cancelledDurationMs",
    threshold: CANCELLED_WASTE_MIN_MS,
    ...(topOffenders.length > 0 ? { topOffenders } : {}),
    summary: `${cancelled.length} cancelled run(s) wasted ${exactMinutes}m (${billableMinutes} billed min${suffix})`,
    metricValue: totalMs,
  });
}

function upsertLongestRecord<T extends { readonly key: string; readonly durationMs: number }>(
  map: Map<string, T>,
  record: T,
): void {
  const prev = map.get(record.key);
  if (!prev || record.durationMs > prev.durationMs) {
    map.set(record.key, record);
  }
}

export function buildRunnerWasteHotspotFindings(
  events: readonly Record<string, unknown>[],
  repoSnapshots: readonly RepoSnapshotInput[] = [],
): readonly BottleneckFinding[] {
  const defaultRunners = buildRepoDefaultRunnerMap(repoSnapshots);
  const candidatesByKey = new Map<string, X64CandidateRecord>();
  const cancelledByKey = new Map<string, CancelledRunRecord>();

  for (const ev of events) {
    if (!ev || typeof ev !== "object") continue;
    const cancelled = buildCancelledRecord(ev);
    if (cancelled) {
      upsertLongestRecord(cancelledByKey, cancelled);
      continue;
    }
    const candidate = buildX64Candidate(ev, defaultRunners);
    if (candidate) upsertLongestRecord(candidatesByKey, candidate);
  }

  const findings: BottleneckFinding[] = [];
  const x64Finding = buildX64CandidatesFinding([...candidatesByKey.values()]);
  if (x64Finding) findings.push(x64Finding);
  const cancelledFinding = buildCancelledWasteFinding([...cancelledByKey.values()]);
  if (cancelledFinding) findings.push(cancelledFinding);
  return Object.freeze(findings);
}
