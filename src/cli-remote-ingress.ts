import { parseBoundedInt } from "./shared/guards.ts";
import type { RemoteIngressOptions } from "./slices/web-ui/index.ts";

const MIN_PORT = 1;
const MAX_PORT = 65_535;
const ENV_PREFIX = "AUTOMATION_CONSOLE_REMOTE_INGRESS_";

export const REMOTE_INGRESS_PARSE_OPTIONS = {
  "remote-ingress-port": { type: "string" },
  "remote-ingress-origin": { type: "string" },
  "remote-ingress-access-team": { type: "string" },
  "remote-ingress-access-aud": { type: "string" },
  "remote-ingress-allow-hil": { type: "boolean", default: false },
  "remote-ingress-allowed-email": { type: "string", multiple: true },
  "remote-ingress-require-jwt-reads": { type: "boolean", default: false },
} as const;

export const REMOTE_INGRESS_OPTION_KEYS = Object.keys(REMOTE_INGRESS_PARSE_OPTIONS);

export const REMOTE_INGRESS_OPTION_DOCS = {
  "remote-ingress-port": {
    flag: "--remote-ingress-port",
    arg: "<n>",
    summary: "Opt-in loopback proxy port for cloudflared (read-only by default)",
  },
  "remote-ingress-origin": {
    flag: "--remote-ingress-origin",
    arg: "<url>",
    summary: "Public https origin served by the tunnel",
  },
  "remote-ingress-access-team": {
    flag: "--remote-ingress-access-team",
    arg: "<team>",
    summary: "Cloudflare Access team name",
  },
  "remote-ingress-access-aud": {
    flag: "--remote-ingress-access-aud",
    arg: "<aud>",
    summary: "Cloudflare Access application AUD tag",
  },
  "remote-ingress-allow-hil": {
    flag: "--remote-ingress-allow-hil",
    summary:
      "Allow JWT-verified remote HIL async-resume and release-hold (requires an allowed email)",
  },
  "remote-ingress-allowed-email": {
    flag: "--remote-ingress-allowed-email",
    arg: "<email>",
    summary:
      "Restrict JWT-verified requests to these Access emails (repeatable; required for remote HIL)",
  },
  "remote-ingress-require-jwt-reads": {
    flag: "--remote-ingress-require-jwt-reads",
    summary: "Require a verified Access JWT on remote reads",
  },
} as const;

export const REMOTE_INGRESS_ENV_HELP = `  ${ENV_PREFIX}PORT            Same as --remote-ingress-port
  ${ENV_PREFIX}ORIGIN          Same as --remote-ingress-origin
  ${ENV_PREFIX}ACCESS_TEAM     Same as --remote-ingress-access-team
  ${ENV_PREFIX}ACCESS_AUD      Same as --remote-ingress-access-aud
  ${ENV_PREFIX}ALLOW_HIL       on or off: same as --remote-ingress-allow-hil
  ${ENV_PREFIX}ALLOWED_EMAILS  Comma/space-separated, same as --remote-ingress-allowed-email
  ${ENV_PREFIX}REQUIRE_JWT_READS
    on or off: same as --remote-ingress-require-jwt-reads
`;

interface RemoteIngressValues {
  readonly "remote-ingress-port"?: string | undefined;
  readonly "remote-ingress-origin"?: string | undefined;
  readonly "remote-ingress-access-team"?: string | undefined;
  readonly "remote-ingress-access-aud"?: string | undefined;
  readonly "remote-ingress-allow-hil"?: boolean | undefined;
  readonly "remote-ingress-allowed-email"?: readonly string[] | undefined;
  readonly "remote-ingress-require-jwt-reads"?: boolean | undefined;
}

type Env = Readonly<Record<string, string | undefined>>;

function pick(flag: string | undefined, env: Env, name: string): string | undefined {
  return flag?.trim() || env[`${ENV_PREFIX}${name}`]?.trim() || undefined;
}

function resolveSwitch(flag: boolean | undefined, env: Env, name: string): boolean {
  if (flag) return true;
  const raw = env[`${ENV_PREFIX}${name}`]?.trim().toLowerCase();
  if (!raw || ["off", "false", "0"].includes(raw)) return false;
  if (["on", "true", "1"].includes(raw)) return true;
  throw new RangeError(`${ENV_PREFIX}${name} must be on or off (got "${raw}")`);
}

const splitEmails = (value: string): string[] => value.split(/[\s,]+/u).filter(Boolean);

function resolveAllowedEmails(flag: readonly string[] | undefined, env: Env): string[] {
  const emails = (flag ?? []).flatMap(splitEmails);
  return emails.length > 0 ? emails : splitEmails(env[`${ENV_PREFIX}ALLOWED_EMAILS`] ?? "");
}

export function resolveRemoteIngressOptions(
  values: RemoteIngressValues,
  env: Env,
): RemoteIngressOptions | undefined {
  const rawPort = pick(values["remote-ingress-port"], env, "PORT");
  const port = parseBoundedInt(rawPort, "--remote-ingress-port", { min: MIN_PORT, max: MAX_PORT });
  const allowHilMutations = resolveSwitch(values["remote-ingress-allow-hil"], env, "ALLOW_HIL");
  const requireJwtForReads = resolveSwitch(
    values["remote-ingress-require-jwt-reads"],
    env,
    "REQUIRE_JWT_READS",
  );
  if (port === undefined) {
    if (allowHilMutations) {
      throw new RangeError("--remote-ingress-allow-hil requires --remote-ingress-port");
    }
    if (requireJwtForReads) {
      throw new RangeError("--remote-ingress-require-jwt-reads requires --remote-ingress-port");
    }
    return undefined;
  }
  const allowedEmails = resolveAllowedEmails(values["remote-ingress-allowed-email"], env);
  if (allowHilMutations && allowedEmails.length === 0) {
    throw new RangeError(
      `--remote-ingress-allow-hil requires --remote-ingress-allowed-email or ${ENV_PREFIX}ALLOWED_EMAILS; otherwise leave remote HIL off`,
    );
  }
  return {
    port,
    allowHilMutations,
    requireJwtForReads,
    allowedOrigin: pick(values["remote-ingress-origin"], env, "ORIGIN"),
    accessTeamDomain: pick(values["remote-ingress-access-team"], env, "ACCESS_TEAM"),
    accessAud: pick(values["remote-ingress-access-aud"], env, "ACCESS_AUD"),
    allowedEmails,
  };
}
