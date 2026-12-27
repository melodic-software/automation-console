import path from "node:path";

interface HarnessOptionChoice {
  readonly value: string;
  readonly label: string;
}

/** Adapter-declared typed startup flag schema rendered by the New Session modal. */
export interface HarnessOptionSchema {
  readonly id: string;
  readonly type: "toggle" | "select" | "text";
  readonly flag: string;
  readonly windowsFlag?: string | undefined;
  readonly valuePrefix?: string | undefined;
  readonly label: string;
  readonly placeholder?: string | undefined;
  readonly danger?: boolean | undefined;
  readonly choices?: readonly HarnessOptionChoice[] | undefined;
}

/** Session context needed by a harness adapter to construct spawn/resume argv arrays. */
export interface HarnessArgvSession {
  readonly environment: string;
  readonly harnessSessionId: string;
  readonly harnessResumeId: string | null;
  readonly title: string;
  readonly initialPrompt: string;
  readonly options: Readonly<Record<string, string | boolean>>;
  readonly profileArgs?: readonly string[] | undefined;
}

/** Declarative specification for one CLI harness adapter. */
export interface HarnessSpec {
  readonly id: string;
  readonly label: string;
  readonly capabilities: readonly string[];
  readonly supportsColdResume: boolean;
  readonly supportsPluginProfiles: boolean;
  readonly envCandidates: Readonly<{
    readonly wsl: { readonly label: string; readonly candidates: readonly (string | null)[] };
    readonly windows: { readonly label: string; readonly candidates: readonly (string | null)[] };
  }>;
  readonly options: readonly HarnessOptionSchema[];
  readonly buildSpawnArgv: (
    session: HarnessArgvSession,
    binPath: string,
    optArgs: readonly string[],
  ) => readonly string[];
  readonly buildColdResumeArgv: (
    session: HarnessArgvSession,
    binPath: string,
    optArgs: readonly string[],
  ) => readonly string[];
}

const optSel = (
  id: string,
  flag: string,
  label: string,
  pairs: readonly (readonly [string, string])[],
  extra?: { readonly valuePrefix?: string },
): HarnessOptionSchema =>
  Object.freeze({
    id,
    type: "select" as const,
    flag,
    label,
    ...extra,
    choices: Object.freeze(pairs.map(([value, lbl]) => Object.freeze({ value, label: lbl }))),
  });

const optTog = (
  id: string,
  flag: string,
  label: string,
  extra?: { readonly danger?: boolean; readonly windowsFlag?: string },
): HarnessOptionSchema => Object.freeze({ id, type: "toggle" as const, flag, label, ...extra });

const optTxt = (
  id: string,
  flag: string,
  label: string,
  placeholder: string,
): HarnessOptionSchema => Object.freeze({ id, type: "text" as const, flag, label, placeholder });

function safeNonFlagValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "session";
  return trimmed.startsWith("-") ? trimmed.replace(/^-+/u, "").trim() || "session" : trimmed;
}

function safePromptArg(raw: string): string {
  return raw.startsWith("-") ? ` ${raw}` : raw;
}

function createClaudeSpec(homeDir: string, winUserDir: string | null): HarnessSpec {
  return Object.freeze({
    id: "claude",
    label: "Claude Code",
    capabilities: Object.freeze([
      "interactive-hil",
      "cold-resume",
      "named-session",
      "plugin-profiles",
      "copy-command",
    ]),
    supportsColdResume: true,
    supportsPluginProfiles: true,
    envCandidates: Object.freeze({
      wsl: Object.freeze({
        label: "WSL",
        candidates: Object.freeze([path.join(homeDir, ".local", "bin", "claude"), "claude"]),
      }),
      windows: Object.freeze({
        label: "Windows",
        candidates: Object.freeze([
          winUserDir ? path.join(winUserDir, ".local", "bin", "claude.exe") : null,
          "claude.exe",
        ]),
      }),
    }),
    options: Object.freeze([
      optSel("permissionMode", "--permission-mode", "Permission mode", [
        ["", "Default / Ask"],
        ["default", "Default"],
        ["plan", "Plan only"],
        ["acceptEdits", "Accept edits"],
        ["auto", "Auto"],
        ["bypassPermissions", "Bypass permissions"],
      ]),
      optSel("effort", "--effort", "Effort level", [
        ["", "Default"],
        ["low", "Low"],
        ["medium", "Medium"],
        ["high", "High"],
        ["xhigh", "Extra high"],
        ["max", "Max"],
      ]),
      optTog("worktree", "--worktree", "Isolated git worktree"),
      optTog(
        "dangerouslySkipPermissions",
        "--dangerously-skip-permissions",
        "Bypass all permission checks",
        {
          danger: true,
        },
      ),
      optTxt("model", "--model", "Model", "Default model"),
    ]),
    buildSpawnArgv(session: HarnessArgvSession, binPath: string, optArgs: readonly string[]) {
      const argv = [
        binPath,
        "--session-id",
        session.harnessSessionId,
        "--name",
        safeNonFlagValue(session.title),
        ...(session.profileArgs ?? []),
        ...optArgs,
      ];
      if (session.initialPrompt) argv.push("--", session.initialPrompt);
      return argv;
    },
    buildColdResumeArgv(session: HarnessArgvSession, binPath: string, optArgs: readonly string[]) {
      return [
        binPath,
        "--resume",
        session.harnessSessionId,
        ...(session.profileArgs ?? []),
        ...optArgs,
      ];
    },
  });
}

function createCodexSpec(homeDir: string, winUserDir: string | null): HarnessSpec {
  return Object.freeze({
    id: "codex",
    label: "Codex CLI",
    capabilities: Object.freeze(["interactive-hil", "copy-command"]),
    supportsColdResume: false,
    supportsPluginProfiles: false,
    envCandidates: Object.freeze({
      wsl: Object.freeze({
        label: "WSL",
        candidates: Object.freeze([path.join(homeDir, ".local", "bin", "codex"), "codex"]),
      }),
      windows: Object.freeze({
        label: "Windows",
        candidates: Object.freeze([
          winUserDir
            ? path.join(
                winUserDir,
                "AppData",
                "Local",
                "Programs",
                "OpenAI",
                "Codex",
                "bin",
                "codex.exe",
              )
            : null,
          winUserDir
            ? path.join(
                winUserDir,
                ".codex",
                "packages",
                "standalone",
                "current",
                "bin",
                "codex.exe",
              )
            : null,
          "codex.exe",
        ]),
      }),
    }),
    options: Object.freeze([
      optSel("approval", "--ask-for-approval", "Approval policy", [
        ["", "Default"],
        ["on-request", "On request"],
        ["never", "Never ask"],
      ]),
      optSel("sandbox", "--sandbox", "Sandbox", [
        ["", "Default"],
        ["read-only", "Read-only"],
        ["workspace-write", "Workspace write"],
        ["danger-full-access", "Full access"],
      ]),
      optSel(
        "effort",
        "--config",
        "Reasoning effort",
        [
          ["", "Default"],
          ["low", "Low"],
          ["medium", "Medium"],
          ["high", "High"],
          ["xhigh", "Extra high"],
        ],
        { valuePrefix: "model_reasoning_effort=" },
      ),
      optTog("worktree", "--worktree", "Isolated git worktree"),
      optTog("search", "--search", "Enable web search"),
      optTog(
        "dangerouslyBypass",
        "--dangerously-bypass-approvals-and-sandbox",
        "Bypass approvals & sandbox",
        {
          danger: true,
        },
      ),
      optTxt("model", "--model", "Model", "Default model"),
    ]),
    buildSpawnArgv(session: HarnessArgvSession, binPath: string, optArgs: readonly string[]) {
      const argv = [binPath, ...optArgs];
      if (session.initialPrompt) argv.push("--", session.initialPrompt);
      return argv;
    },
    buildColdResumeArgv(session: HarnessArgvSession, binPath: string, optArgs: readonly string[]) {
      if (session.harnessResumeId) return [binPath, "resume", session.harnessResumeId, ...optArgs];
      throw new RangeError(
        "Cannot safely cold-resume Codex CLI without a captured per-session harnessResumeId",
      );
    },
  });
}

function createAgySpec(homeDir: string, winUserDir: string | null): HarnessSpec {
  return Object.freeze({
    id: "agy",
    label: "Antigravity CLI",
    capabilities: Object.freeze(["interactive-hil", "copy-command"]),
    supportsColdResume: false,
    supportsPluginProfiles: false,
    envCandidates: Object.freeze({
      wsl: Object.freeze({
        label: "WSL",
        candidates: Object.freeze([path.join(homeDir, ".local", "bin", "agy"), "agy"]),
      }),
      windows: Object.freeze({
        label: "Windows",
        candidates: Object.freeze([
          winUserDir ? path.join(winUserDir, ".local", "bin", "agy.exe") : null,
          "agy.exe",
        ]),
      }),
    }),
    options: Object.freeze([
      optSel("mode", "--mode", "Execution mode", [
        ["", "Default"],
        ["accept-edits", "Accept edits"],
        ["auto", "Auto"],
        ["plan", "Plan only"],
      ]),
      optSel("effort", "--effort", "Reasoning effort", [
        ["", "Default"],
        ["low", "Low"],
        ["medium", "Medium"],
        ["high", "High"],
        ["xhigh", "Extra high"],
        ["max", "Max"],
      ]),
      optTog("remoteControl", "--remote-control", "Enable Remote Control"),
      optTog(
        "dangerouslySkipPermissions",
        "--dangerously-skip-permissions",
        "Auto-approve all tool permissions",
        {
          danger: true,
        },
      ),
      optTxt("model", "--model", "Model", "Default model"),
    ]),
    buildSpawnArgv(session: HarnessArgvSession, binPath: string, optArgs: readonly string[]) {
      const argv = [binPath, ...optArgs];
      if (session.initialPrompt) argv.push("-i", safePromptArg(session.initialPrompt));
      return argv;
    },
    buildColdResumeArgv(session: HarnessArgvSession, binPath: string, optArgs: readonly string[]) {
      if (session.harnessResumeId) {
        return [binPath, "--resume", session.harnessResumeId, ...optArgs];
      }
      throw new RangeError(
        "Cannot safely cold-resume Antigravity CLI without a captured per-session harnessResumeId",
      );
    },
  });
}

function buildShellArgv(
  session: HarnessArgvSession,
  binPath: string,
  optArgs: readonly string[],
): readonly string[] {
  if (session.environment === "windows") return [binPath, "-NoLogo", ...optArgs];
  return [binPath, ...optArgs, "-i", "-l"];
}

function createShellSpec(): HarnessSpec {
  return Object.freeze({
    id: "shell",
    label: "Interactive Shell",
    capabilities: Object.freeze(["interactive-hil", "cold-resume", "copy-command"]),
    supportsColdResume: true,
    supportsPluginProfiles: false,
    envCandidates: Object.freeze({
      wsl: Object.freeze({
        label: "WSL Bash",
        candidates: Object.freeze(["/bin/bash", "/usr/bin/bash", "bash"]),
      }),
      windows: Object.freeze({
        label: "PowerShell 7",
        candidates: Object.freeze(["/mnt/c/Program Files/PowerShell/7/pwsh.exe", "pwsh.exe"]),
      }),
    }),
    options: Object.freeze([
      optTog("noProfile", "--noprofile", "Clean shell (skip profile)", {
        windowsFlag: "-NoProfile",
      }),
    ]),
    buildSpawnArgv: buildShellArgv,
    buildColdResumeArgv: buildShellArgv,
  });
}

/** Build the built-in harness specifications for WSL and Windows interop binaries. */
export function buildDefaultHarnessSpecs(
  homeDir: string,
  winUserDir: string | null,
): readonly HarnessSpec[] {
  return Object.freeze([
    createClaudeSpec(homeDir, winUserDir),
    createCodexSpec(homeDir, winUserDir),
    createAgySpec(homeDir, winUserDir),
    createShellSpec(),
  ]);
}
