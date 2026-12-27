import { errorMessage } from "../../shared/guards.ts";
import { asObj } from "../../shared/telemetry-usage.ts";

const MAX_CONTEXT_REPOS = 5;
const MAX_PREFETCH_URLS = 10;
export const MAX_PREFETCH_URLS_LEN = 4096;
const MAX_EXCLUDE_PATHS = 50;
const MAX_EXCLUDE_PATTERN_CHARS = 200;
const MAX_EXCLUDE_PATHS_LEN = 2048;
const MAX_SERIALIZED_INPUT_LEN = 1000;
const CONTEXT_REPO_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9._-]{1,100}$/u;
const SAFE_BRANCH_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u;
const DISALLOWED_BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200e\u200f]/u;

function hasDisallowedControlOrBidi(raw: string): boolean {
  if (DISALLOWED_BIDI_RE.test(raw)) return true;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const VALID_VISIBILITIES = new Set(["public", "internal", "private"]);

export interface ResolvedRepoMeta {
  readonly id: number;
  readonly fullName: string;
  readonly isPrivate: boolean;
  readonly visibility: string;
  readonly hasExplicitVisibility: boolean;
}

export function parseVerifiedRepoMeta(slug: string, raw: unknown): ResolvedRepoMeta {
  const obj = asObj(raw);
  const id = obj?.id;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) {
    throw new Error(`Repository "${slug}" lookup returned no numeric repository id`);
  }
  const fullName = typeof obj?.full_name === "string" ? obj.full_name.trim() : "";
  if (!fullName || fullName.toLowerCase() !== slug.toLowerCase()) {
    throw new Error(
      `Repository "${slug}" resolved to unexpected full_name "${fullName}"; refusing redirect`,
    );
  }
  const hasPrivateBool = typeof obj?.private === "boolean";
  const isPrivate = hasPrivateBool ? (obj.private as boolean) : true;
  const rawVis = typeof obj?.visibility === "string" ? obj.visibility.trim().toLowerCase() : "";
  const hasValidVis = VALID_VISIBILITIES.has(rawVis);
  const visConsistent =
    hasPrivateBool &&
    hasValidVis &&
    ((isPrivate && rawVis !== "public") || (!isPrivate && rawVis === "public"));
  const visibility = hasValidVis ? rawVis : isPrivate ? "private" : "public";
  return Object.freeze({
    id,
    fullName,
    isPrivate,
    visibility,
    hasExplicitVisibility: visConsistent,
  });
}

function normalizeListInput(
  raw: unknown,
  splitPattern: RegExp,
  label: string,
):
  | { readonly ok: true; readonly items: readonly string[] }
  | { readonly ok: false; readonly error: string } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, items: [] };
  if (typeof raw === "string") {
    return {
      ok: true,
      items: raw
        .split(splitPattern)
        .map((s) => s.trim())
        .filter(Boolean),
    };
  }
  if (!Array.isArray(raw)) return { ok: false, error: `${label} must be a string or string array` };
  const items: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") {
      return { ok: false, error: `${label} entries must be strings` };
    }
    const trimmed = entry.trim();
    if (trimmed) items.push(trimmed);
  }
  return { ok: true, items };
}

export function parseAndValidateContextRepos(
  raw: unknown,
  targetRepository: string,
):
  | { readonly ok: true; readonly repos: readonly string[] }
  | { readonly ok: false; readonly error: string } {
  const list = normalizeListInput(raw, /[\r\n,]+/u, "contextRepos");
  if (!list.ok) return list;
  const [targetOwner = ""] = targetRepository.split("/");
  const seen = new Set<string>();
  const repos: string[] = [];
  for (const slug of list.items) {
    const [owner = "", name = ""] = slug.split("/");
    if (!CONTEXT_REPO_SLUG_RE.test(slug) || slug.includes("..") || name === ".") {
      return { ok: false, error: `Invalid context repo slug "${slug}" (expected owner/repo)` };
    }
    if (targetOwner && owner.toLowerCase() !== targetOwner.toLowerCase()) {
      return {
        ok: false,
        error: `Context repo "${slug}" must belong to the same owner "${targetOwner}"`,
      };
    }
    const lower = slug.toLowerCase();
    if (lower === targetRepository.toLowerCase() || seen.has(lower)) continue;
    seen.add(lower);
    repos.push(slug);
    if (repos.length > MAX_CONTEXT_REPOS) {
      return { ok: false, error: `contextRepos exceeds maximum of ${MAX_CONTEXT_REPOS}` };
    }
  }
  if (repos.join(",").length > MAX_SERIALIZED_INPUT_LEN) {
    return { ok: false, error: "contextRepos exceeds maximum dispatch input length" };
  }
  return { ok: true, repos: Object.freeze(repos) };
}

function validateSingleHttpsUrl(
  raw: string,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: string } {
  if (hasDisallowedControlOrBidi(raw) || /[\s,]/u.test(raw)) {
    return { ok: false, error: `Prefetch URL "${raw}" contains disallowed whitespace or commas` };
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: `Prefetch URL "${raw}" is not a valid URL` };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: `Prefetch URL "${raw}" must use https:` };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, error: `Prefetch URL "${raw}" must not contain embedded credentials` };
  }
  return { ok: true, url: parsed.toString() };
}

export function isValidAdHocBaseBranch(value: unknown): value is string {
  if (typeof value !== "string" || !SAFE_BRANCH_TOKEN_RE.test(value)) return false;
  if (value.startsWith("refs/")) return false;
  if (value.includes("..") || value.includes("//")) return false;
  if (value.endsWith("/") || value.endsWith(".") || value.endsWith(".lock")) return false;
  return !value.split("/").some((segment) => segment === "" || segment.startsWith("."));
}

function validateSingleExcludePattern(
  raw: string,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  if (hasDisallowedControlOrBidi(raw)) {
    return { ok: false, error: 'Input "exclude_paths" contains disallowed control characters' };
  }
  const cleaned = raw.trim().replace(/^\.\//u, "");
  if (cleaned === "") return { ok: true, value: "" };
  if (cleaned.length > MAX_EXCLUDE_PATTERN_CHARS) {
    return {
      ok: false,
      error: `exclude_paths entry exceeds ${MAX_EXCLUDE_PATTERN_CHARS} characters`,
    };
  }
  const unsafe =
    cleaned.startsWith("/") ||
    cleaned.startsWith("!") ||
    cleaned.startsWith("-") ||
    cleaned.includes("\\") ||
    /[{}[\]]/u.test(cleaned) ||
    cleaned.split("/").some((segment) => segment === "..");
  if (unsafe) {
    return { ok: false, error: `exclude_paths entry must be a safe relative glob ("${cleaned}")` };
  }
  return { ok: true, value: cleaned };
}

export function parseAndValidateExcludePaths(
  raw: unknown,
):
  | { readonly ok: true; readonly paths: readonly string[] }
  | { readonly ok: false; readonly error: string } {
  const list = normalizeListInput(raw, /[\r\n,]+/u, "excludePaths");
  if (!list.ok) return list;
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const item of list.items) {
    const check = validateSingleExcludePattern(item);
    if (!check.ok) return check;
    if (check.value === "" || seen.has(check.value)) continue;
    seen.add(check.value);
    paths.push(check.value);
    if (paths.length > MAX_EXCLUDE_PATHS) {
      return { ok: false, error: `exclude_paths exceeds maximum of ${MAX_EXCLUDE_PATHS} patterns` };
    }
  }
  if (paths.join("\n").length > MAX_EXCLUDE_PATHS_LEN) {
    return {
      ok: false,
      error: `exclude_paths exceeds maximum length (${MAX_EXCLUDE_PATHS_LEN} chars)`,
    };
  }
  return { ok: true, paths: Object.freeze(paths) };
}

export function parseAndValidatePrefetchUrls(
  raw: unknown,
):
  | { readonly ok: true; readonly urls: readonly string[] }
  | { readonly ok: false; readonly error: string } {
  const list = normalizeListInput(raw, /[\r\n,]+/u, "prefetchUrls");
  if (!list.ok) return list;
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const item of list.items) {
    const check = validateSingleHttpsUrl(item);
    if (!check.ok) return check;
    if (seen.has(check.url)) continue;
    seen.add(check.url);
    urls.push(check.url);
    if (urls.length > MAX_PREFETCH_URLS) {
      return { ok: false, error: `prefetchUrls exceeds maximum of ${MAX_PREFETCH_URLS}` };
    }
  }
  if (urls.join("\n").length > MAX_PREFETCH_URLS_LEN) {
    return {
      ok: false,
      error: `prefetchUrls exceeds maximum dispatch input length (${MAX_PREFETCH_URLS_LEN} chars)`,
    };
  }
  return { ok: true, urls: Object.freeze(urls) };
}

function isSiblingVisibilityPermitted(
  caller: ResolvedRepoMeta,
  sibling: ResolvedRepoMeta,
): boolean {
  if (caller.visibility === "private") return true;
  const siblingPublic = !sibling.isPrivate && sibling.visibility === "public";
  if (caller.visibility === "internal") return siblingPublic || sibling.visibility === "internal";
  return siblingPublic;
}

type AdHocContextResolveResult =
  | {
      readonly ok: true;
      readonly inputs: Readonly<Record<string, string>>;
      readonly contextRepos: readonly string[];
      readonly contextRepoIds: readonly number[];
      readonly prefetchUrls: readonly string[];
    }
  | { readonly ok: false; readonly status: 400 | 502; readonly error: string };

function collectPermittedSiblingIds(
  callerMeta: ResolvedRepoMeta,
  siblingMetas: readonly ResolvedRepoMeta[],
):
  | { readonly ok: true; readonly ids: readonly number[] }
  | { readonly ok: false; readonly status: 400 | 502; readonly error: string } {
  if (!callerMeta.hasExplicitVisibility) {
    return {
      ok: false,
      status: 502,
      error: `Target repository "${callerMeta.fullName}" returned missing or inconsistent visibility metadata`,
    };
  }
  const ids: number[] = [];
  for (const sibling of siblingMetas) {
    if (!isSiblingVisibilityPermitted(callerMeta, sibling)) {
      return {
        ok: false,
        status: 400,
        error: `Refusing to stage "${sibling.fullName}" (${sibling.visibility}) for ${callerMeta.visibility} target repository`,
      };
    }
    ids.push(sibling.id);
  }
  return { ok: true, ids };
}

export async function resolveAdHocContextInputs(params: {
  readonly targetRepository: string;
  readonly rawContextRepos: unknown;
  readonly rawPrefetchUrls: unknown;
  readonly resolveRepoMeta: (slug: string) => Promise<ResolvedRepoMeta>;
}): Promise<AdHocContextResolveResult> {
  const repoCheck = parseAndValidateContextRepos(params.rawContextRepos, params.targetRepository);
  if (!repoCheck.ok) return { ok: false, status: 400, error: repoCheck.error };
  const urlCheck = parseAndValidatePrefetchUrls(params.rawPrefetchUrls);
  if (!urlCheck.ok) return { ok: false, status: 400, error: urlCheck.error };

  const extraInputs: Record<string, string> = {};
  let resolvedIds: readonly number[] = [];

  if (repoCheck.repos.length > 0) {
    let callerMeta: ResolvedRepoMeta;
    let siblingMetas: ResolvedRepoMeta[];
    try {
      [callerMeta, ...siblingMetas] = await Promise.all([
        params.resolveRepoMeta(params.targetRepository),
        ...repoCheck.repos.map((slug) => params.resolveRepoMeta(slug)),
      ]);
    } catch (error) {
      return {
        ok: false,
        status: 502,
        error: `Failed to verify context repository IDs: ${errorMessage(error)}`,
      };
    }
    const visCheck = collectPermittedSiblingIds(callerMeta, siblingMetas);
    if (!visCheck.ok) return visCheck;
    resolvedIds = visCheck.ids;
    extraInputs.context_repos = repoCheck.repos.join(",");
    if (callerMeta.visibility === "private" || callerMeta.visibility === "internal") {
      extraInputs.context_repo_ids = resolvedIds.join(",");
    }
  }
  if (urlCheck.urls.length > 0) {
    extraInputs.prefetch_urls = urlCheck.urls.join("\n");
  }
  return {
    ok: true,
    inputs: Object.freeze(extraInputs),
    contextRepos: repoCheck.repos,
    contextRepoIds: Object.freeze(resolvedIds),
    prefetchUrls: urlCheck.urls,
  };
}
