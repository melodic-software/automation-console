import { errorMessage } from "../../shared/guards.ts";
import { buildOrgRegistrySnapshot, DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import { TRUSTED_ACTORS_PATH, VOCABULARY_PATH } from "../../shared/registry-file-paths.ts";
import { asObj, readTrimmedStr } from "../../shared/telemetry-usage.ts";
import type {
  MonitoredRepoConfig,
  OrgRegistrySnapshot,
  RepoOwnerType,
  TrustedActorEntry,
  VocabularyFunctionEntry,
  VocabularyStageEntry,
  WorkflowVocabulary,
} from "../../shared/types.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { fetchRepoFileText } from "./repo-contents.ts";

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

type NamedVocabularyEntry<K extends string> = { readonly name: string } & {
  readonly [P in K]?: string;
};

export interface OrgRegistryProviderOptions {
  readonly client: GitHubEtagClient;
  readonly registryRepo?: string | undefined;
  readonly org?: string | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly onWarning?: ((repository: string, message: string) => void) | undefined;
}

export interface OrgRegistryProvider {
  readonly loadRegistry: () => Promise<OrgRegistrySnapshot>;
  readonly isReadDue: () => boolean;
  readonly getCached: () => OrgRegistrySnapshot;
}

function parseNamedEntry<K extends string>(
  item: unknown,
  detailKey: K,
): NamedVocabularyEntry<K> | null {
  if (typeof item === "string" && item.trim()) {
    return Object.freeze({ name: item.trim() }) as NamedVocabularyEntry<K>;
  }
  const obj = asObj(item);
  const name = readTrimmedStr(obj?.name);
  if (!name) return null;
  const detail = readTrimmedStr(obj?.[detailKey]);
  return Object.freeze({
    name,
    ...(detail ? { [detailKey]: detail } : {}),
  }) as NamedVocabularyEntry<K>;
}

function parseNamedEntries<K extends string>(
  raw: unknown,
  detailKey: K,
): readonly NamedVocabularyEntry<K>[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: NamedVocabularyEntry<K>[] = [];
  for (const item of raw) {
    const parsed = parseNamedEntry(item, detailKey);
    if (parsed) out.push(parsed);
  }
  return Object.freeze(out);
}

function parseFunctionsMap(
  raw: unknown,
): Readonly<Record<string, readonly VocabularyFunctionEntry[]>> {
  const functionsObj = asObj(raw) ?? {};
  const functions: Record<string, readonly VocabularyFunctionEntry[]> = {};
  for (const [k, v] of Object.entries(functionsObj)) {
    functions[k] = parseNamedEntries(v, "status");
  }
  return Object.freeze(functions);
}

function parseVocabularyJson(raw: unknown): WorkflowVocabulary | null {
  const obj = asObj(raw);
  if (!obj) return null;
  const stages: readonly VocabularyStageEntry[] = parseNamedEntries(obj.stages, "purpose");
  const functions = parseFunctionsMap(obj.functions);
  const capabilities = parseNamedEntries(obj.capabilities, "status");
  const engines = Array.isArray(obj.engines)
    ? obj.engines.filter((e): e is string => typeof e === "string" && e.trim() !== "")
    : [];
  if (stages.length === 0 && Object.keys(functions).length === 0) return null;
  return Object.freeze({
    stages,
    functions,
    capabilities,
    engines: Object.freeze(engines),
  });
}

function extractActorLogin(entry: unknown): string {
  if (typeof entry === "string") return entry.trim();
  const obj = asObj(entry);
  return typeof obj?.login === "string" ? obj.login.trim() : "";
}

function collectActorList(
  list: unknown,
  defaultKind: "human" | "bot",
  out: TrustedActorEntry[],
): void {
  if (!Array.isArray(list)) return;
  for (const entry of list) {
    const login = extractActorLogin(entry);
    if (!login) continue;
    const rec = asObj(entry);
    const kind = rec?.kind === "human" ? "human" : rec?.kind === "bot" ? "bot" : defaultKind;
    out.push(Object.freeze({ login, kind }));
  }
}

function parseTrustedActorsJson(raw: unknown): readonly TrustedActorEntry[] | null {
  const out: TrustedActorEntry[] = [];
  if (Array.isArray(raw)) {
    collectActorList(raw, "bot", out);
    return out.length > 0 ? Object.freeze(out) : null;
  }
  const obj = asObj(raw);
  if (!obj) return null;
  collectActorList(obj.bots, "bot", out);
  collectActorList(obj.humans, "human", out);
  collectActorList(obj.actors, "bot", out);
  return out.length > 0 ? Object.freeze(out) : null;
}

interface RegistryRepository {
  readonly slug: string;
  readonly isConfigured: boolean;
}

function resolveRegistryRepository(options: OrgRegistryProviderOptions): RegistryRepository | null {
  const explicit = options.registryRepo?.trim();
  if (explicit && REPO_SLUG_RE.test(explicit)) return { slug: explicit, isConfigured: true };
  const org = options.org?.trim();
  return org ? { slug: `${org}/standards`, isConfigured: false } : null;
}

interface RegistryFile<T> {
  readonly path: string;
  readonly parsed: T | null;
  readonly failure: string | null;
}

async function readRegistryFile<T>(
  client: GitHubEtagClient,
  slug: string,
  path: string,
  parse: (raw: unknown) => T | null,
  requiredContent: string,
): Promise<RegistryFile<T>> {
  const [owner = "", repo = ""] = slug.split("/");
  try {
    const text = await fetchRepoFileText(client, owner, repo, path);
    const parsed = text ? parse(JSON.parse(text)) : null;
    return { path, parsed, failure: parsed ? null : `it holds no ${requiredContent}` };
  } catch (error) {
    return { path, parsed: null, failure: errorMessage(error) };
  }
}

function listReadFailures(
  { isConfigured }: RegistryRepository,
  files: readonly RegistryFile<unknown>[],
): readonly string[] {
  const hasNoRegistry =
    !isConfigured && files.every(({ failure }) => failure?.includes("HTTP 404"));
  if (hasNoRegistry) return [];
  return files.flatMap(({ path, failure }) =>
    failure
      ? [
          `registry file ${path} read failed: ${failure}. The names loaded last, or else the built-in ones, stay in use, and the next cycle reads the file again. Fix: for HTTP 401, 403 or 404, give the token read access, or set registryRepo or registryReposByOwner to the repository that holds the file at this path and restart; for bad content, correct the file there. Not a fix: an empty file at that path`,
        ]
      : [],
  );
}

export function createOrgRegistryProvider(
  options: OrgRegistryProviderOptions,
): OrgRegistryProvider {
  const repository = resolveRegistryRepository(options);
  const nowIso = options.nowIso ?? (() => new Date().toISOString());
  let cached: OrgRegistrySnapshot = DEFAULT_ORG_REGISTRY;
  let isReadDue = true;

  return Object.freeze({
    async loadRegistry(): Promise<OrgRegistrySnapshot> {
      if (!repository) return cached;
      const { slug } = repository;
      const files = await Promise.all([
        readRegistryFile(
          options.client,
          slug,
          VOCABULARY_PATH,
          parseVocabularyJson,
          "stages or functions",
        ),
        readRegistryFile(
          options.client,
          slug,
          TRUSTED_ACTORS_PATH,
          parseTrustedActorsJson,
          "login in bots, humans or actors",
        ),
      ]);
      const failures = listReadFailures(repository, files);
      isReadDue = failures.length > 0;
      for (const message of failures) options.onWarning?.(slug, message);
      const [{ parsed: vocabulary }, { parsed: trustedActors }] = files;
      if (!vocabulary && !trustedActors) return cached;
      cached = buildOrgRegistrySnapshot({
        source: "remote",
        loadedAt: nowIso(),
        vocabulary: vocabulary ?? cached.vocabulary,
        trustedActors: trustedActors ?? cached.trustedActors,
      });
      return cached;
    },
    isReadDue: () => isReadDue,
    getCached: () => cached,
  });
}

export interface OwnerRegistryProviderMapOptions {
  readonly client: GitHubEtagClient;
  readonly defaultOrg?: string | undefined;
  readonly registryRepo?: string | undefined;
  readonly registryReposByOwner?: Readonly<Record<string, string>> | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly onWarning?: ((repository: string, message: string) => void) | undefined;
}

export interface OwnerRegistryProviderMap {
  readonly getProviderForOwner: (
    owner: string,
    ownerType?: RepoOwnerType,
  ) => OrgRegistryProvider | null;
  readonly loadForTargets: (
    targets: readonly MonitoredRepoConfig[],
    scope: "all" | "due",
  ) => Promise<void>;
  readonly getForOwner: (owner: string) => OrgRegistrySnapshot;
  readonly getCached: () => OrgRegistrySnapshot;
}

function normalizeOwnerRegistryOverrides(
  raw: Readonly<Record<string, string>> | undefined,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  if (!raw) return out;
  for (const [owner, slug] of Object.entries(raw)) {
    const cleanOwner = owner.trim().toLowerCase();
    const cleanSlug = slug.trim();
    if (cleanOwner && REPO_SLUG_RE.test(cleanSlug)) out.set(cleanOwner, cleanSlug);
  }
  return out;
}

function collectUniqueOwnerTargets(
  targets: readonly MonitoredRepoConfig[],
  defaultOrg: string | undefined,
  defaultOrgKey: string,
): readonly { readonly owner: string; readonly type?: RepoOwnerType }[] {
  const uniqueOwners = new Map<string, { readonly owner: string; readonly type?: RepoOwnerType }>();
  for (const target of targets) {
    const key = target.owner.trim().toLowerCase();
    if (!key) continue;
    const prev = uniqueOwners.get(key);
    if (!prev || (!prev.type && target.ownerType)) {
      uniqueOwners.set(key, {
        owner: target.owner,
        ...(target.ownerType ? { type: target.ownerType } : {}),
      });
    }
  }
  if (uniqueOwners.size === 0 && defaultOrg) {
    uniqueOwners.set(defaultOrgKey, { owner: defaultOrg, type: "Organization" });
  }
  return [...uniqueOwners.values()];
}

export function createOwnerRegistryProviderMap(
  options: OwnerRegistryProviderMapOptions,
): OwnerRegistryProviderMap {
  const overrides = normalizeOwnerRegistryOverrides(options.registryReposByOwner);
  const providers = new Map<string, OrgRegistryProvider>();
  const defaultOrgKey = options.defaultOrg?.trim().toLowerCase() ?? "";

  function getProviderForOwner(
    owner: string,
    ownerType?: RepoOwnerType,
  ): OrgRegistryProvider | null {
    const cleanOwner = owner.trim();
    const key = cleanOwner.toLowerCase();
    if (!key) return null;
    const existing = providers.get(key);
    if (existing) return existing;
    const explicitRepo =
      overrides.get(key) ??
      (!defaultOrgKey || key === defaultOrgKey ? options.registryRepo : undefined);
    if (ownerType === "User" && !explicitRepo) return null;
    const provider = createOrgRegistryProvider({
      client: options.client,
      org: cleanOwner,
      registryRepo: explicitRepo,
      nowIso: options.nowIso,
      onWarning: options.onWarning,
    });
    providers.set(key, provider);
    return provider;
  }

  return Object.freeze({
    getProviderForOwner,
    async loadForTargets(
      targets: readonly MonitoredRepoConfig[],
      scope: "all" | "due",
    ): Promise<void> {
      const owners = collectUniqueOwnerTargets(targets, options.defaultOrg, defaultOrgKey);
      await Promise.all(
        owners.map(async ({ owner, type }) => {
          const provider = getProviderForOwner(owner, type);
          if (!provider || (scope === "due" && !provider.isReadDue())) return;
          await provider.loadRegistry().catch(() => undefined);
        }),
      );
    },
    getForOwner(owner: string): OrgRegistrySnapshot {
      const key = owner.trim().toLowerCase();
      return providers.get(key)?.getCached() ?? DEFAULT_ORG_REGISTRY;
    },
    getCached(): OrgRegistrySnapshot {
      if (defaultOrgKey && providers.has(defaultOrgKey)) {
        return providers.get(defaultOrgKey)?.getCached() ?? DEFAULT_ORG_REGISTRY;
      }
      const first = providers.values().next().value;
      return first ? first.getCached() : DEFAULT_ORG_REGISTRY;
    },
  });
}
