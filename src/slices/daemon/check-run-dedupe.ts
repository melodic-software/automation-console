import { asObj } from "../../shared/telemetry-usage.ts";
import { parseIsoMs } from "./telemetry-since.ts";

function readCheckRunId(run: Record<string, unknown>): number | null {
  if (typeof run.id === "number" && Number.isFinite(run.id)) {
    return run.id;
  }
  if (typeof run.id === "string" && /^\d+$/u.test(run.id.trim())) {
    const parsed = Number(run.id.trim());
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function readNormalizedAppId(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim().toLowerCase();
  }
  return null;
}

function readNormalizedText(value: unknown): string | null {
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim().toLowerCase();
  }
  return null;
}

function readCheckRunAppIdentity(run: Record<string, unknown>): {
  readonly id: string | null;
  readonly slug: string | null;
  readonly name: string | null;
} {
  const suite = asObj(run.check_suite) ?? asObj(run.checkSuite);
  const app = asObj(run.app) ?? asObj(suite?.app);
  const id =
    readNormalizedAppId(app?.id) ??
    readNormalizedAppId(run.app_id) ??
    readNormalizedAppId(run.appId);
  const slug =
    readNormalizedText(app?.slug) ??
    readNormalizedText(run.app_slug) ??
    readNormalizedText(run.appSlug);
  const name =
    readNormalizedText(app?.name) ??
    readNormalizedText(run.app_name) ??
    readNormalizedText(run.appName);
  return { id, slug, name };
}

function resolveCheckRunAppKey(
  identity: ReturnType<typeof readCheckRunAppIdentity>,
  slugToId: ReadonlyMap<string, string | null>,
): string {
  if (identity.id !== null) return `id:${identity.id}`;
  if (identity.slug !== null) {
    const mappedId = slugToId.get(identity.slug);
    if (mappedId) return `id:${mappedId}`;
    return `slug:${identity.slug}`;
  }
  if (identity.name !== null) return `name:${identity.name}`;
  return "";
}

function isCheckRunNewer(
  candidate: Record<string, unknown>,
  existing: Record<string, unknown>,
): boolean {
  const candidateId = readCheckRunId(candidate);
  const existingId = readCheckRunId(existing);
  if (candidateId !== null && existingId !== null && candidateId !== existingId) {
    return candidateId > existingId;
  }
  const candidateStarted = parseIsoMs(candidate.started_at);
  const existingStarted = parseIsoMs(existing.started_at);
  if (
    candidateStarted !== null &&
    existingStarted !== null &&
    candidateStarted !== existingStarted
  ) {
    return candidateStarted > existingStarted;
  }
  const candidateTs = parseIsoMs(candidate.completed_at) ?? candidateStarted;
  const existingTs = parseIsoMs(existing.completed_at) ?? existingStarted;
  if (candidateTs !== null && existingTs !== null && candidateTs !== existingTs) {
    return candidateTs > existingTs;
  }
  return candidateTs !== null || existingTs === null;
}

function mapAppSlugsToIds(
  checkRuns: readonly Record<string, unknown>[],
): ReadonlyMap<string, string | null> {
  const slugToId = new Map<string, string | null>();
  for (const run of checkRuns) {
    const { id, slug } = readCheckRunAppIdentity(run);
    if (id === null || slug === null) continue;
    const isAmbiguous = slugToId.has(slug) && slugToId.get(slug) !== id;
    slugToId.set(slug, isAmbiguous ? null : id);
  }
  return slugToId;
}

export function deduplicateLatestCheckRuns(
  checkRuns: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  const runs = checkRuns.filter((run) => run && typeof run === "object");
  const slugToId = mapAppSlugsToIds(runs);
  const indexByKey = new Map<string, number>();
  const latest: Record<string, unknown>[] = [];
  for (const run of runs) {
    const name = typeof run.name === "string" ? run.name.trim() : "";
    const appKey = resolveCheckRunAppKey(readCheckRunAppIdentity(run), slugToId);
    const dedupeKey = JSON.stringify([appKey, name]);
    const existingIdx = name === "" ? undefined : indexByKey.get(dedupeKey);
    const existing = existingIdx === undefined ? undefined : latest[existingIdx];
    if (existingIdx === undefined || existing === undefined) {
      indexByKey.set(dedupeKey, latest.length);
      latest.push(run);
    } else if (isCheckRunNewer(run, existing)) {
      latest[existingIdx] = run;
    }
  }
  return latest;
}
