import { REDACTED_VALUE, scrubSecretText } from "../../shared/secret-text.ts";

export { REDACTED_VALUE, scrubSecretText };

const MAX_SCRUB_DEPTH = 32;

const EXACT_SENSITIVE_KEYS = new Set([
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "authtoken",
  "bearertoken",
  "oauthtoken",
  "githubtoken",
  "ghtoken",
  "sessiontoken",
  "apitoken",
  "bottoken",
  "xconsoletoken",
  "secret",
  "secrets",
  "clientsecret",
  "appsecret",
  "webhooksecret",
  "signingsecret",
  "secretkey",
  "secretvalue",
  "password",
  "passwd",
  "passphrase",
  "pwd",
  "authorization",
  "proxyauthorization",
  "authheader",
  "apikey",
  "xapikey",
  "privatekey",
  "signingkey",
  "encryptionkey",
  "masterkey",
  "accesskey",
  "secretaccesskey",
  "credentials",
  "credentialvalue",
  "credentialsecret",
  "authcredential",
  "cookie",
  "setcookie",
]);

const SENSITIVE_KEY_SUFFIXES = [
  "password",
  "passphrase",
  "secret",
  "apikey",
  "privatekey",
  "credentialvalue",
  "token",
];

function normalizeKeyName(key: string): string {
  return key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/gu, "");
}

export function isSensitiveKey(key: string): boolean {
  const norm = normalizeKeyName(key);
  return (
    EXACT_SENSITIVE_KEYS.has(norm) || SENSITIVE_KEY_SUFFIXES.some((suffix) => norm.endsWith(suffix))
  );
}

const CREDENTIAL_LABEL_MAP_KEYS = new Set(["spendbycredential"]);
const HEALTH_PILLAR_STATES = new Set(["healthy", "degraded", "failing", "unconfigured"]);

function isHealthPillarCredentialsStatus(key: string, value: unknown): boolean {
  if (normalizeKeyName(key) !== "credentials" || !value || typeof value !== "object") return false;
  if (Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length !== 2) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.state === "string" &&
    HEALTH_PILLAR_STATES.has(rec.state) &&
    typeof rec.detail === "string"
  );
}

interface ScrubContext {
  readonly seen: WeakSet<object>;
  readonly preserveHealthPillarCredentials: boolean;
}

function scrubObject(
  value: Record<string, unknown>,
  ctx: ScrubContext,
  depth: number,
  options: { readonly preserveCredMap: boolean; readonly inPillars: boolean },
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [rawKey, rawVal] of Object.entries(value)) {
    const scrubbedKey = scrubSecretText(rawKey);
    const safeKey = scrubbedKey === rawKey ? scrubbedKey : REDACTED_VALUE;
    const normKey = normalizeKeyName(rawKey);
    const isCredMap = CREDENTIAL_LABEL_MAP_KEYS.has(normKey);
    const allowHealthPillarCred =
      ctx.preserveHealthPillarCredentials &&
      options.inPillars &&
      isHealthPillarCredentialsStatus(rawKey, rawVal);
    const redactValue =
      !options.preserveCredMap && isSensitiveKey(rawKey) && !allowHealthPillarCred;
    out[safeKey] = redactValue
      ? rawVal === null || rawVal === undefined
        ? rawVal
        : REDACTED_VALUE
      : scrubNode(rawVal, ctx, depth + 1, {
          preserveCredMap: isCredMap,
          inPillars: ctx.preserveHealthPillarCredentials && normKey === "pillars",
        });
  }
  return out;
}

function scrubNode(
  value: unknown,
  ctx: ScrubContext,
  depth: number,
  options: { readonly preserveCredMap: boolean; readonly inPillars: boolean },
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return scrubSecretText(value);
  if (typeof value !== "object") return value;
  if (depth >= MAX_SCRUB_DEPTH) return REDACTED_VALUE;
  if (value instanceof Date) return value.toISOString();
  if (ctx.seen.has(value)) return "[Circular]";
  ctx.seen.add(value);
  try {
    return Array.isArray(value)
      ? value.map((item) =>
          scrubNode(item, ctx, depth + 1, { preserveCredMap: false, inPillars: false }),
        )
      : scrubObject(value as Record<string, unknown>, ctx, depth, options);
  } finally {
    ctx.seen.delete(value);
  }
}

export function scrubSecrets<T>(
  value: T,
  options?: { readonly preserveHealthPillarCredentials?: boolean },
): T {
  const ctx: ScrubContext = {
    seen: new WeakSet<object>(),
    preserveHealthPillarCredentials: Boolean(options?.preserveHealthPillarCredentials),
  };
  return scrubNode(value, ctx, 0, { preserveCredMap: false, inPillars: false }) as T;
}
