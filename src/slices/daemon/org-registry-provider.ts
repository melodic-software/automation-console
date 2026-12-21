/**
 * Layer 1 ETag-cached org registry provider for `slices/daemon`.
 * Reads `vocabulary.json`, `trusted-actors.json`, and `catalog.json` from the configured
 * registry repo (default `${org}/standards`), degrading silently to `DEFAULT_ORG_REGISTRY`.
 */

import { buildOrgRegistrySnapshot, DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import type {
  ModelCatalogEntry,
  ModelProviderTransport,
  MonitoredRepoConfig,
  OrgRegistrySnapshot,
  RepoOwnerType,
  TrustedActorEntry,
  VocabularyFunctionEntry,
  VocabularyStageEntry,
  WorkflowVocabulary,
} from "../../shared/types.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimRepoContents } from "./github-payload-slim.ts";

const VOCABULARY_PATH = "components/github-actions-conventions/vocabulary.json";
const TRUSTED_ACTORS_PATH = "components/trusted-actors/trusted-actors.json";
const MODEL_CATALOG_PATH = "components/model-routing/catalog.json";
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

export interface OrgRegistryProviderOptions {
  readonly client: GitHubEtagClient;
  readonly registryRepo?: string | undefined;
  readonly org?: string | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly onWarning?: ((repository: string, message: string) => void) | undefined;
}

export interface OrgRegistryProvider {
  readonly loadRegistry: () => Promise<OrgRegistrySnapshot>;
  readonly getCached: () => OrgRegistrySnapshot;
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function decodeBase64Content(data: unknown): string | null {
  const rec = asObj(data);
  if (!rec || typeof rec.content !== "string") return null;
  const enc = typeof rec.encoding === "string" ? rec.encoding.toLowerCase() : "base64";
  return enc === "base64"
    ? Buffer.from(rec.content.replace(/\s+/gu, ""), "base64").toString("utf8")
    : rec.content;
}

function parseVocabularyEntry(item: unknown): VocabularyFunctionEntry | null {
  if (typeof item === "string" && item.trim()) {
    return Object.freeze({ name: item.trim() });
  }
  const obj = asObj(item);
  const name = typeof obj?.name === "string" ? obj.name.trim() : "";
  if (!name) return null;
  const status = typeof obj?.status === "string" ? obj.status.trim() : undefined;
  return Object.freeze({ name, ...(status ? { status } : {}) });
}

function parseVocabularyEntries(raw: unknown): readonly VocabularyFunctionEntry[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: VocabularyFunctionEntry[] = [];
  for (const item of raw) {
    const parsed = parseVocabularyEntry(item);
    if (parsed) out.push(parsed);
  }
  return Object.freeze(out);
}

function parseStageEntry(entry: unknown): VocabularyStageEntry | null {
  if (typeof entry === "string" && entry.trim()) {
    return Object.freeze({ name: entry.trim() });
  }
  const sr = asObj(entry);
  const name = typeof sr?.name === "string" ? sr.name.trim() : "";
  if (!name) return null;
  const purpose = typeof sr?.purpose === "string" ? sr.purpose.trim() : undefined;
  return Object.freeze({ name, ...(purpose ? { purpose } : {}) });
}

function parseStagesList(raw: unknown): readonly VocabularyStageEntry[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const stages: VocabularyStageEntry[] = [];
  for (const s of raw) {
    const parsed = parseStageEntry(s);
    if (parsed) stages.push(parsed);
  }
  return Object.freeze(stages);
}

function parseFunctionsMap(
  raw: unknown,
): Readonly<Record<string, readonly VocabularyFunctionEntry[]>> {
  const functionsObj = asObj(raw) ?? {};
  const functions: Record<string, readonly VocabularyFunctionEntry[]> = {};
  for (const [k, v] of Object.entries(functionsObj)) {
    functions[k] = parseVocabularyEntries(v);
  }
  return Object.freeze(functions);
}

function parseVocabularyJson(raw: unknown): WorkflowVocabulary | null {
  const obj = asObj(raw);
  if (!obj) return null;
  const stages = parseStagesList(obj.stages);
  const functions = parseFunctionsMap(obj.functions);
  const capabilities = parseVocabularyEntries(obj.capabilities);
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

function parseProviderTransports(raw: unknown): Readonly<Record<string, ModelProviderTransport>> {
  const transports: Record<string, ModelProviderTransport> = {};
  for (const [provider, val] of Object.entries(asObj(raw) ?? {})) {
    const p = asObj(val);
    const transport = typeof p?.transport === "string" ? p.transport.trim() : "";
    if (!transport) continue;
    const localRunnerLabel =
      typeof p?.localRunnerLabel === "string" ? p.localRunnerLabel.trim() : undefined;
    transports[provider] = Object.freeze({
      transport,
      ...(localRunnerLabel ? { localRunnerLabel } : {}),
    });
  }
  return Object.freeze(transports);
}

function parseCatalogModelEntry(item: unknown): ModelCatalogEntry | null {
  const m = asObj(item);
  const id = typeof m?.id === "string" ? m.id.trim() : "";
  if (!id) return null;
  const cw =
    typeof m?.contextWindowTokens === "number" && Number.isFinite(m.contextWindowTokens)
      ? m.contextWindowTokens
      : undefined;
  return Object.freeze({
    id,
    provider: typeof m?.provider === "string" ? m.provider.trim() : "unknown",
    capabilityTier: typeof m?.capabilityTier === "string" ? m.capabilityTier.trim() : "balanced",
    status: typeof m?.status === "string" ? m.status.trim() : "active",
    ...(cw === undefined ? {} : { contextWindowTokens: cw }),
  });
}

function parseCatalogModels(raw: unknown): Readonly<Record<string, ModelCatalogEntry>> {
  const rawModels = Array.isArray(raw) ? raw : Object.values(asObj(raw) ?? {});
  const modelsById: Record<string, ModelCatalogEntry> = {};
  for (const item of rawModels) {
    const entry = parseCatalogModelEntry(item);
    if (entry) modelsById[entry.id] = entry;
  }
  return Object.freeze(modelsById);
}

function parseCatalogJson(raw: unknown): {
  readonly providerTransports: Readonly<Record<string, ModelProviderTransport>>;
  readonly modelsById: Readonly<Record<string, ModelCatalogEntry>>;
} | null {
  const obj = asObj(raw);
  if (!obj) return null;
  const providerTransports = parseProviderTransports(obj.providers);
  const modelsById = parseCatalogModels(obj.models);
  return Object.keys(providerTransports).length > 0 || Object.keys(modelsById).length > 0
    ? { providerTransports, modelsById }
    : null;
}

function resolveRegistrySlug(options: OrgRegistryProviderOptions): string | null {
  const explicit = options.registryRepo?.trim();
  if (explicit && REPO_SLUG_RE.test(explicit)) return explicit;
  const org = options.org?.trim();
  return org ? `${org}/standards` : null;
}

async function fetchJsonContent(
  client: GitHubEtagClient,
  repoSlug: string,
  filePath: string,
): Promise<unknown> {
  const [owner, repo] = repoSlug.split("/");
  if (!owner || !repo) return null;
  const encodedPath = filePath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  const route = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`;
  try {
    const res = await client.getJson<Record<string, unknown>>(route, { project: slimRepoContents });
    const text = decodeBase64Content(res.data);
    return text ? (JSON.parse(text) as unknown) : null;
  } catch {
    return null;
  }
}

/**
 * Create an ETag-cached Layer 1 org registry provider with silent fallback to `DEFAULT_ORG_REGISTRY`.
 */
export function createOrgRegistryProvider(
  options: OrgRegistryProviderOptions,
): OrgRegistryProvider {
  const slug = resolveRegistrySlug(options);
  const nowIso = options.nowIso ?? (() => new Date().toISOString());
  let cached: OrgRegistrySnapshot = DEFAULT_ORG_REGISTRY;

  return Object.freeze({
    async loadRegistry(): Promise<OrgRegistrySnapshot> {
      if (!slug) return cached;
      const [rawVocab, rawActors, rawCatalog] = await Promise.all([
        fetchJsonContent(options.client, slug, VOCABULARY_PATH),
        fetchJsonContent(options.client, slug, TRUSTED_ACTORS_PATH),
        fetchJsonContent(options.client, slug, MODEL_CATALOG_PATH),
      ]);
      const vocabulary = parseVocabularyJson(rawVocab);
      const trustedActors = parseTrustedActorsJson(rawActors);
      const catalog = parseCatalogJson(rawCatalog);
      if (!vocabulary && !trustedActors && !catalog) return cached;
      cached = buildOrgRegistrySnapshot({
        source: "remote",
        loadedAt: nowIso(),
        ...(vocabulary ? { vocabulary } : {}),
        ...(trustedActors ? { trustedActors } : {}),
        ...(catalog
          ? { providerTransports: catalog.providerTransports, modelsById: catalog.modelsById }
          : {}),
      });
      return cached;
    },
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
  readonly loadForTargets: (targets: readonly MonitoredRepoConfig[]) => Promise<void>;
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

/**
 * Create a per-owner map of `OrgRegistryProvider` instances, skipping `${owner}/standards`
 * for `User` accounts unless explicitly configured and falling back to `DEFAULT_ORG_REGISTRY`.
 */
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
    async loadForTargets(targets: readonly MonitoredRepoConfig[]): Promise<void> {
      const owners = collectUniqueOwnerTargets(targets, options.defaultOrg, defaultOrgKey);
      await Promise.all(
        owners.map(async ({ owner, type }) => {
          const provider = getProviderForOwner(owner, type);
          if (provider) await provider.loadRegistry().catch(() => undefined);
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
