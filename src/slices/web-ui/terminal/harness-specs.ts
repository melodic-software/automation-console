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
      Object.freeze({
        id: "permissionMode",
        type: "select" as const,
        flag: "--permission-mode",
        label: "Permission mode",
        choices: Object.freeze([
          Object.freeze({ value: "", label: "Default / Ask" }),
          Object.freeze({ value: "default", label: "Default" }),
          Object.freeze({ value: "plan", label: "Plan only" }),
          Object.freeze({ value: "acceptEdits", label: "Accept edits" }),
          Object.freeze({ value: "auto", label: "Auto" }),
          Object.freeze({ value: "bypassPermissions", label: "Bypass permissions" }),
        ]),
      }),
      Object.freeze({
        id: "effort",
        type: "select" as const,
        flag: "--effort",
        label: "Effort level",
        choices: Object.freeze([
          Object.freeze({ value: "", label: "Default" }),
          Object.freeze({ value: "low", label: "Low" }),
          Object.freeze({ value: "medium", label: "Medium" }),
          Object.freeze({ value: "high", label: "High" }),
          Object.freeze({ value: "max", label: "Max" }),
        ]),
      }),
      Object.freeze({
        id: "worktree",
        type: "toggle" as const,
        flag: "--worktree",
        label: "Isolated git worktree",
      }),
      Object.freeze({
        id: "remoteControl",
        type: "toggle" as const,
        flag: "--remote-control",
        label: "Enable Remote Control",
      }),
      Object.freeze({
        id: "dangerouslySkipPermissions",
        type: "toggle" as const,
        flag: "--dangerously-skip-permissions",
        label: "Bypass all permission checks",
        danger: true,
      }),
      Object.freeze({
        id: "model",
        type: "text" as const,
        flag: "--model",
        label: "Model",
        placeholder: "Default model",
      }),
    ]),
    buildSpawnArgv(session: HarnessArgvSession, binPath: string, optArgs: readonly string[]) {
      const profileArgs = session.profileArgs ?? [];
      const argv = [
        binPath,
        "--session-id",
        session.harnessSessionId,
        "--name",
        session.title,
        ...profileArgs,
        ...optArgs,
      ];
      if (session.initialPrompt) argv.push(session.initialPrompt);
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
    capabilities: Object.freeze(["interactive-hil", "cold-resume", "copy-command"]),
    supportsColdResume: true,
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
      Object.freeze({
        id: "approval",
        type: "select" as const,
        flag: "--ask-for-approval",
        label: "Approval policy",
        choices: Object.freeze([
          Object.freeze({ value: "", label: "Default" }),
          Object.freeze({ value: "on-request", label: "On request" }),
          Object.freeze({ value: "never", label: "Never ask" }),
        ]),
      }),
      Object.freeze({
        id: "sandbox",
        type: "select" as const,
        flag: "--sandbox",
        label: "Sandbox",
        choices: Object.freeze([
          Object.freeze({ value: "", label: "Default" }),
          Object.freeze({ value: "read-only", label: "Read-only" }),
          Object.freeze({ value: "workspace-write", label: "Workspace write" }),
          Object.freeze({ value: "danger-full-access", label: "Full access" }),
        ]),
      }),
      Object.freeze({
        id: "worktree",
        type: "toggle" as const,
        flag: "--worktree",
        label: "Isolated git worktree",
      }),
      Object.freeze({
        id: "search",
        type: "toggle" as const,
        flag: "--search",
        label: "Enable web search",
      }),
      Object.freeze({
        id: "dangerouslyBypass",
        type: "toggle" as const,
        flag: "--dangerously-bypass-approvals-and-sandbox",
        label: "Bypass approvals & sandbox",
        danger: true,
      }),
      Object.freeze({
        id: "model",
        type: "text" as const,
        flag: "--model",
        label: "Model",
        placeholder: "Default model",
      }),
    ]),
    buildSpawnArgv(session: HarnessArgvSession, binPath: string, optArgs: readonly string[]) {
      const argv = [binPath, ...optArgs];
      if (session.initialPrompt) argv.push(session.initialPrompt);
      return argv;
    },
    buildColdResumeArgv(session: HarnessArgvSession, binPath: string, optArgs: readonly string[]) {
      if (session.harnessResumeId) return [binPath, "resume", session.harnessResumeId, ...optArgs];
      return [binPath, "resume", "--last", ...optArgs];
    },
  });
}

function createAgySpec(homeDir: string, winUserDir: string | null): HarnessSpec {
  return Object.freeze({
    id: "agy",
    label: "Antigravity CLI",
    capabilities: Object.freeze(["interactive-hil", "cold-resume", "copy-command"]),
    supportsColdResume: true,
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
      Object.freeze({
        id: "mode",
        type: "select" as const,
        flag: "--mode",
        label: "Execution mode",
        choices: Object.freeze([
          Object.freeze({ value: "", label: "Default" }),
          Object.freeze({ value: "accept-edits", label: "Accept edits" }),
          Object.freeze({ value: "auto", label: "Auto" }),
          Object.freeze({ value: "plan", label: "Plan only" }),
        ]),
      }),
      Object.freeze({
        id: "effort",
        type: "select" as const,
        flag: "--effort",
        label: "Reasoning effort",
        choices: Object.freeze([
          Object.freeze({ value: "", label: "Default" }),
          Object.freeze({ value: "low", label: "Low" }),
          Object.freeze({ value: "medium", label: "Medium" }),
          Object.freeze({ value: "high", label: "High" }),
          Object.freeze({ value: "xhigh", label: "Extra high" }),
          Object.freeze({ value: "max", label: "Max" }),
        ]),
      }),
      Object.freeze({
        id: "remoteControl",
        type: "toggle" as const,
        flag: "--remote-control",
        label: "Enable Remote Control",
      }),
      Object.freeze({
        id: "dangerouslySkipPermissions",
        type: "toggle" as const,
        flag: "--dangerously-skip-permissions",
        label: "Auto-approve all tool permissions",
        danger: true,
      }),
      Object.freeze({
        id: "model",
        type: "text" as const,
        flag: "--model",
        label: "Model",
        placeholder: "Default model",
      }),
    ]),
    buildSpawnArgv(session: HarnessArgvSession, binPath: string, optArgs: readonly string[]) {
      const argv = [binPath, ...optArgs];
      if (session.initialPrompt) argv.push("-i", session.initialPrompt);
      return argv;
    },
    buildColdResumeArgv(session: HarnessArgvSession, binPath: string, optArgs: readonly string[]) {
      if (session.harnessResumeId)
        return [binPath, "--resume", session.harnessResumeId, ...optArgs];
      return [binPath, "--continue", ...optArgs];
    },
  });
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
      Object.freeze({
        id: "noProfile",
        type: "toggle" as const,
        flag: "--noprofile",
        windowsFlag: "-NoProfile",
        label: "Clean shell (skip profile)",
      }),
    ]),
    buildSpawnArgv(session: HarnessArgvSession, binPath: string, optArgs: readonly string[]) {
      if (session.environment === "windows") return [binPath, "-NoLogo", ...optArgs];
      return [binPath, ...optArgs, "-i", "-l"];
    },
    buildColdResumeArgv(session: HarnessArgvSession, binPath: string, optArgs: readonly string[]) {
      if (session.environment === "windows") return [binPath, "-NoLogo", ...optArgs];
      return [binPath, ...optArgs, "-i", "-l"];
    },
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
