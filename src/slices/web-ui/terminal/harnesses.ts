import { execFileSync, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { isPlainObject } from "../terminal-shared.ts";
import {
  buildDefaultHarnessSpecs,
  type HarnessArgvSession,
  type HarnessOptionSchema,
  type HarnessSpec,
} from "./harness-specs.ts";
import {
  discoverPluginProfiles,
  type PluginProfileCatalog,
  type ResolvedPluginProfile,
  translatePluginProfileToClaudeArgs,
} from "./plugin-profiles.ts";
import { sanitizeChildEnv } from "./tmux-runner.ts";

export type { HarnessOptionSchema };

const IGNORED_WIN_USERS = new Set([
  "public",
  "default",
  "default user",
  "all users",
  "desktop.ini",
]);
const SAFE_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/u;
const ANSI_ESC = String.fromCharCode(0x1b);
const ANSI_RE = new RegExp(`${ANSI_ESC}\\[[0-9;]*[A-Za-z]`, "gu");

interface HarnessEnvironmentInfo {
  readonly id: "wsl" | "windows";
  readonly label: string;
  readonly available: boolean;
  readonly path: string | null;
}

interface HarnessDescriptor {
  readonly id: string;
  readonly label: string;
  readonly available: boolean;
  readonly path: string | null;
  readonly capabilities: readonly string[];
  readonly supportsColdResume: boolean;
  readonly supportsPluginProfiles: boolean;
  readonly environments: readonly HarnessEnvironmentInfo[];
  readonly options: readonly HarnessOptionSchema[];
}

/** Runtime harness adapter able to validate options and build spawn/resume argv arrays. */
export interface HarnessAdapter extends HarnessDescriptor {
  readonly getEnvironment: (envId?: string) => HarnessEnvironmentInfo | null;
  readonly validateOptions: (rawOptions: unknown) => Readonly<Record<string, string | boolean>>;
  readonly buildSpawnArgv: (session: HarnessArgvSession) => readonly string[];
  readonly buildColdResumeArgv: (session: HarnessArgvSession) => readonly string[];
}

interface HarnessDriftEntry {
  readonly id: string;
  readonly environment: "wsl";
  readonly status: "in-sync" | "drifted" | "unavailable";
  readonly checkedFlags: readonly string[];
  readonly missingFlags: readonly string[];
}

interface HarnessDriftReport {
  readonly schemaVersion: 1;
  readonly checkedAt: string;
  readonly allInSync: boolean;
  readonly harnesses: readonly HarnessDriftEntry[];
}

/** Options for constructing the dynamic harness and plugin-profile registry. */
export interface HarnessRegistryOptions {
  readonly homeDir?: string | undefined;
  readonly envPath?: string | undefined;
  readonly windowsUsersRoot?: string | undefined;
  readonly pluginProfilesDirs?: readonly string[] | undefined;
  readonly pluginProfilesUserDir?: string | undefined;
  readonly pluginsRoot?: string | undefined;
  readonly isExecutable?: ((candidate: string) => boolean) | undefined;
  readonly readHelpText?: ((binPath: string) => string) | undefined;
}

/** Dynamic harness discovery, flag drift verification, and plugin-profile translation registry. */
export interface HarnessRegistry {
  readonly probeAll: () => readonly HarnessAdapter[];
  readonly listDescriptors: () => readonly HarnessDescriptor[];
  readonly getAdapter: (harnessId: string) => HarnessAdapter | null;
  readonly checkDrift: () => HarnessDriftReport;
  readonly listPluginProfiles: (projectDir?: string) => PluginProfileCatalog;
  readonly resolvePluginProfileArgs: (
    profileId: string | undefined,
    projectDir?: string,
  ) => readonly string[];
}

function defaultIsExecutable(filePath: string): boolean {
  if (!filePath) return false;
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveBinary(
  candidates: readonly (string | null)[],
  pathDirs: readonly string[],
  checkExec: (candidate: string) => boolean,
): string | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (candidate.includes("/")) {
      if (checkExec(candidate)) return candidate;
      continue;
    }
    for (const dir of pathDirs) {
      const full = path.join(dir, candidate);
      if (checkExec(full)) return full;
    }
  }
  return null;
}

function winPathToWsl(winPath: string): string | null {
  const clean = winPath.trim().replace(/\r?\n/gu, "");
  const match = /^([A-Za-z]):\\(.*)$/u.exec(clean);
  if (!match?.[1]) return null;
  return `/mnt/${match[1].toLowerCase()}/${(match[2] ?? "").replaceAll("\\", "/")}`;
}

function detectWindowsUserDir(usersRoot: string): string | null {
  if (usersRoot === "/mnt/c/Users") {
    try {
      const out = execFileSync("cmd.exe", ["/c", "echo %USERPROFILE%"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 2000,
        shell: false,
        env: sanitizeChildEnv(process.env),
      });
      const converted = winPathToWsl(out);
      if (converted && existsSync(converted)) return converted;
    } catch {
      void 0;
    }
  }
  if (!existsSync(usersRoot)) return null;
  try {
    const candidates = readdirSync(usersRoot, { withFileTypes: true }).filter(
      (entry) => entry.isDirectory() && !IGNORED_WIN_USERS.has(entry.name.toLowerCase()),
    );
    return candidates.length === 1 && candidates[0]
      ? path.join(usersRoot, candidates[0].name)
      : null;
  } catch {
    return null;
  }
}

function validateSingleOption(
  def: HarnessOptionSchema,
  key: string,
  value: unknown,
): string | boolean | null {
  if (def.type === "toggle") {
    if (typeof value !== "boolean") throw new RangeError(`Option "${key}" must be a boolean`);
    return value ? true : null;
  }
  if (typeof value !== "string") throw new RangeError(`Option "${key}" must be a string`);
  const trimmed = value.trim();
  if (def.type === "select") {
    const allowed = new Set((def.choices ?? []).map((c) => c.value));
    if (!allowed.has(trimmed)) {
      throw new RangeError(`Invalid choice "${trimmed}" for option "${key}"`);
    }
    return trimmed || null;
  }
  if (trimmed && !SAFE_MODEL_RE.test(trimmed)) {
    throw new RangeError(`Invalid value "${trimmed}" for option "${key}"`);
  }
  return trimmed || null;
}

/** Validate and normalize raw harness startup options against an adapter's schema. */
export function validateHarnessOptions(
  schemaOptions: readonly HarnessOptionSchema[],
  rawOptions: unknown,
): Readonly<Record<string, string | boolean>> {
  if (rawOptions === undefined || rawOptions === null) return Object.freeze({});
  if (!isPlainObject(rawOptions)) throw new RangeError("options must be a JSON object");
  const byId = new Map(schemaOptions.map((opt) => [opt.id, opt] as const));
  const normalized: Record<string, string | boolean> = {};
  for (const [key, value] of Object.entries(rawOptions)) {
    const def = byId.get(key);
    if (!def) throw new RangeError(`Unknown startup option "${key}"`);
    const valid = validateSingleOption(def, key, value);
    if (valid !== null) normalized[key] = valid;
  }
  return Object.freeze(normalized);
}

function buildOptionArgs(
  schemaOptions: readonly HarnessOptionSchema[],
  validatedOptions: Readonly<Record<string, string | boolean>>,
  environment: string,
): readonly string[] {
  const args: string[] = [];
  for (const def of schemaOptions) {
    const val = validatedOptions[def.id];
    if (val === undefined || val === "") continue;
    if (typeof val === "boolean" && !val) continue;
    const flag = environment === "windows" && def.windowsFlag ? def.windowsFlag : def.flag;
    if (def.type === "toggle") args.push(flag);
    else args.push(flag, String(val));
  }
  return Object.freeze(args);
}

function defaultReadHelpText(binPath: string): string {
  const res = spawnSync(binPath, ["--help"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 12_000,
    shell: false,
    env: sanitizeChildEnv(process.env),
  });
  return `${res.stdout ?? ""}\n${res.stderr ?? ""}`.replace(ANSI_RE, "");
}

function buildAdapter(
  spec: HarnessSpec,
  pathDirs: readonly string[],
  checkExec: (candidate: string) => boolean,
): HarnessAdapter {
  const wslPath = resolveBinary(spec.envCandidates.wsl.candidates, pathDirs, checkExec);
  const winPath = resolveBinary(spec.envCandidates.windows.candidates, pathDirs, checkExec);
  const environments: readonly HarnessEnvironmentInfo[] = Object.freeze([
    Object.freeze({
      id: "wsl" as const,
      label: spec.envCandidates.wsl.label,
      available: wslPath !== null,
      path: wslPath,
    }),
    Object.freeze({
      id: "windows" as const,
      label: spec.envCandidates.windows.label,
      available: winPath !== null,
      path: winPath,
    }),
  ]);
  const getEnvironment = (envId = "wsl"): HarnessEnvironmentInfo | null => {
    const clean = envId.trim().toLowerCase() || "wsl";
    return environments.find((e) => e.id === clean) ?? null;
  };
  const buildForMode = (session: HarnessArgvSession, isResume: boolean): readonly string[] => {
    const envId = session.environment || "wsl";
    const binPath = getEnvironment(envId)?.path ?? spec.id;
    const optArgs = buildOptionArgs(spec.options, session.options, envId);
    return isResume
      ? spec.buildColdResumeArgv(session, binPath, optArgs)
      : spec.buildSpawnArgv(session, binPath, optArgs);
  };
  return Object.freeze({
    id: spec.id,
    label: spec.label,
    available: wslPath !== null || winPath !== null,
    path: wslPath ?? winPath,
    capabilities: spec.capabilities,
    supportsColdResume: spec.supportsColdResume,
    supportsPluginProfiles: spec.supportsPluginProfiles,
    environments,
    options: spec.options,
    getEnvironment,
    validateOptions: (rawOptions: unknown) => validateHarnessOptions(spec.options, rawOptions),
    buildSpawnArgv: (session: HarnessArgvSession) => buildForMode(session, false),
    buildColdResumeArgv: (session: HarnessArgvSession) => buildForMode(session, true),
  });
}

/** Create the dynamic CLI harness and plugin-profile discovery registry. */
export function createHarnessRegistry(options: HarnessRegistryOptions = {}): HarnessRegistry {
  const homeDir = options.homeDir ?? os.homedir();
  const usersRoot = options.windowsUsersRoot ?? "/mnt/c/Users";
  const checkExec = options.isExecutable ?? defaultIsExecutable;
  const readHelp = options.readHelpText ?? defaultReadHelpText;
  const specs = buildDefaultHarnessSpecs(homeDir, detectWindowsUserDir(usersRoot));

  function probeAll(): readonly HarnessAdapter[] {
    const pathDirs = (options.envPath ?? process.env.PATH ?? "")
      .split(path.delimiter)
      .filter(Boolean);
    return Object.freeze(specs.map((spec) => buildAdapter(spec, pathDirs, checkExec)));
  }

  function listDescriptors(): readonly HarnessDescriptor[] {
    return Object.freeze(
      probeAll().map((adapter) =>
        Object.freeze({
          id: adapter.id,
          label: adapter.label,
          available: adapter.available,
          path: adapter.path,
          capabilities: adapter.capabilities,
          supportsColdResume: adapter.supportsColdResume,
          supportsPluginProfiles: adapter.supportsPluginProfiles,
          environments: adapter.environments,
          options: adapter.options,
        }),
      ),
    );
  }

  function getAdapter(harnessId: string): HarnessAdapter | null {
    const clean = harnessId.trim().toLowerCase();
    return probeAll().find((adapter) => adapter.id === clean) ?? null;
  }

  function checkDrift(): HarnessDriftReport {
    const harnesses: HarnessDriftEntry[] = [];
    for (const adapter of probeAll()) {
      const wslEnv = adapter.getEnvironment("wsl");
      const checkedFlags = adapter.options.map((o) => o.flag);
      if (!wslEnv?.available || !wslEnv.path) {
        harnesses.push({
          id: adapter.id,
          environment: "wsl",
          status: "unavailable",
          checkedFlags,
          missingFlags: [],
        });
        continue;
      }
      const helpText = readHelp(wslEnv.path);
      const missingFlags = checkedFlags.filter((flag) => !helpText.includes(flag));
      harnesses.push({
        id: adapter.id,
        environment: "wsl",
        status: missingFlags.length === 0 ? "in-sync" : "drifted",
        checkedFlags,
        missingFlags,
      });
    }
    return Object.freeze({
      schemaVersion: 1 as const,
      checkedAt: new Date().toISOString(),
      allInSync: harnesses.every((r) => r.status !== "drifted"),
      harnesses: Object.freeze(harnesses),
    });
  }

  function listPluginProfiles(projectDir?: string): PluginProfileCatalog {
    return discoverPluginProfiles({
      shippedDirs: options.pluginProfilesDirs,
      userDir: options.pluginProfilesUserDir,
      projectDir,
      homeDir,
    });
  }

  function resolvePluginProfileArgs(
    profileId: string | undefined,
    projectDir?: string,
  ): readonly string[] {
    const clean = (profileId ?? "").trim();
    if (!clean) return Object.freeze([]);
    const catalog = listPluginProfiles(projectDir);
    const match: ResolvedPluginProfile | undefined = catalog.profiles.find((p) => p.id === clean);
    if (!match) throw new RangeError(`Unknown plugin profile "${clean}"`);
    return translatePluginProfileToClaudeArgs(match, {
      homeDir,
      pluginsRoot: options.pluginsRoot,
    });
  }

  return Object.freeze({
    probeAll,
    listDescriptors,
    getAdapter,
    checkDrift,
    listPluginProfiles,
    resolvePluginProfileArgs,
  });
}
