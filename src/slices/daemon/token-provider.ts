/**
 * Credential provider seam for `automation-console`:
 * Honors explicit `--token-cmd`, `GH_TOKEN`, `GITHUB_TOKEN`, `gh-token-exec`, or
 * `gh auth token` (only when `gh-token-exec` is absent or explicitly opted in).
 * Hosts GitHub does not operate accept only `--token-cmd` or `GH_ENTERPRISE_TOKEN`.
 * Never logs or exposes token values and never invokes a shell for `--token-cmd`.
 */

import { execFileSync } from "node:child_process";

/**
 * Scrub known credential strings and GitHub token shapes from error messages.
 */
export function scrubToken(text: string, token?: string | null | undefined): string {
  let clean = text
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/gu, "[REDACTED]")
    .replace(/Bearer\s+\S+/giu, "Bearer [REDACTED]");
  if (typeof token === "string" && token.length >= 6) {
    clean = clean.replaceAll(token, "[REDACTED]");
  }
  return clean;
}

/**
 * Split a simple command string into `[executable, ...args]` without invoking a shell.
 */
export function parseTokenCommand(commandLine: string): readonly string[] {
  const args: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < commandLine.length; i += 1) {
    const ch = commandLine[i] ?? "";
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (quote !== null) {
    throw new RangeError("Unterminated quote in --token-cmd");
  }
  if (current.length > 0) {
    args.push(current);
  }
  return Object.freeze(args);
}

type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: Record<string, unknown>,
) => string;

export interface ResolveGitHubTokenOptions {
  /** Host that will receive the token; defaults to `github.com`. */
  readonly host?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly tokenCmd?: string;
  readonly execFile?: ExecFileFn;
}

export interface ResolvedGitHubToken {
  readonly token: string | null;
  readonly source: string;
}

interface ExecTokenAttempt {
  readonly token: string | null;
  readonly missingBinary: boolean;
}

function isMissingBinaryError(error: unknown): boolean {
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT") return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /\bENOENT\b/u.test(message);
}

function tryExecToken(
  runExec: ExecFileFn,
  file: string,
  args: readonly string[],
): ExecTokenAttempt {
  try {
    const out = String(
      runExec(file, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5000,
      }),
    ).trim();
    if (out !== "" && !/\s/u.test(out)) {
      return { token: out, missingBinary: false };
    }
    return { token: null, missingBinary: false };
  } catch (error) {
    return { token: null, missingBinary: isMissingBinaryError(error) };
  }
}

/**
 * Whether `GH_TOKEN` and other github.com credentials may be sent to `host`. Matches the `gh` CLI,
 * which also applies `GH_TOKEN` to `ghe.com` subdomains.
 */
export function acceptsGitHubComToken(host: string): boolean {
  const clean = host.trim().toLowerCase();
  return clean === "github.com" || clean.endsWith(".ghe.com");
}

function resolveCommandToken(
  host: string,
  commandLine: string,
  runExec: ExecFileFn,
): ResolvedGitHubToken {
  const parts = parseTokenCommand(commandLine);
  const bin = parts[0];
  if (!bin) {
    throw new RangeError("--token-cmd must not be empty");
  }
  const attempt = tryExecToken(runExec, bin, parts.slice(1));
  if (attempt.token !== null) {
    return Object.freeze({ token: attempt.token, source: "token-cmd" });
  }
  if (!acceptsGitHubComToken(host)) {
    throw new Error(`--token-cmd returned no token for GitHub host "${host}"`);
  }
  return Object.freeze({ token: null, source: "token-cmd-failed" });
}

function resolveEnterpriseEnvToken(
  host: string,
  env: Readonly<Record<string, string | undefined>>,
): ResolvedGitHubToken {
  const token = env.GH_ENTERPRISE_TOKEN?.trim() ?? "";
  if (token === "" || /\s/u.test(token)) {
    throw new Error(
      `No token configured for GitHub host "${host}": set GH_ENTERPRISE_TOKEN or pass --token-cmd (github.com credentials are never sent to other hosts)`,
    );
  }
  return Object.freeze({ token, source: "enterprise-env" });
}

/**
 * Resolve an optional GitHub token using `--token-cmd`, `GH_TOKEN` / `GITHUB_TOKEN`,
 * `gh-token-exec`, or `gh auth token` (when `gh-token-exec` is missing or explicitly allowed).
 * Throws when `host` is not operated by GitHub and has no token of its own.
 */
export function resolveGitHubToken(options: ResolveGitHubTokenOptions = {}): ResolvedGitHubToken {
  const { env = process.env, host = "github.com" } = options;
  const runExec =
    options.execFile ??
    ((file: string, args: readonly string[], opts: Record<string, unknown>) =>
      String(execFileSync(file, args, opts)));

  const tokenCmdRaw = (options.tokenCmd ?? "").trim();
  if (tokenCmdRaw !== "") return resolveCommandToken(host, tokenCmdRaw, runExec);
  if (!acceptsGitHubComToken(host)) return resolveEnterpriseEnvToken(host, env);

  const direct = env.GH_TOKEN?.trim() || env.GITHUB_TOKEN?.trim() || "";
  if (direct !== "" && !/\s/u.test(direct)) {
    return Object.freeze({ token: direct, source: "env" });
  }

  const providerMode = (env.GH_TOKEN_PROVIDER ?? "").trim();
  const brokerArgs =
    providerMode === ""
      ? ["--optional", "--", "gh", "auth", "token"]
      : ["--provider", providerMode, "--optional", "--", "gh", "auth", "token"];
  const fromBroker = tryExecToken(runExec, "gh-token-exec", brokerArgs);
  if (fromBroker.token !== null) {
    return Object.freeze({ token: fromBroker.token, source: "gh-token-exec" });
  }

  const allowGhFallback =
    fromBroker.missingBinary || env.AUTOMATION_CONSOLE_ALLOW_GH_AUTH_FALLBACK === "1";
  if (allowGhFallback) {
    const fromGhCli = tryExecToken(runExec, "gh", ["auth", "token"]);
    if (fromGhCli.token !== null) {
      return Object.freeze({ token: fromGhCli.token, source: "gh-auth-token" });
    }
  }

  return Object.freeze({ token: null, source: "unauthenticated" });
}
