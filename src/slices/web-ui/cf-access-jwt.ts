import { createPublicKey, type KeyObject, verify } from "node:crypto";

import { isPlainObject, tryParseJson } from "../../shared/guards.ts";

export const CF_ACCESS_CLOCK_SKEW_SECONDS = 30;
const JWKS_CACHE_TTL_MS = 60 * 60 * 1000;
const JWKS_MIN_REFETCH_MS = 60 * 1000;
const JWKS_FETCH_TIMEOUT_MS = 5000;
const MAX_TOKEN_CHARS = 16 * 1024;
const JWT_SEGMENT_COUNT = 3;
const TEAM_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

export interface CfAccessVerifierOptions {
  readonly team: string;
  readonly audience: string;
  readonly allowedEmails?: readonly string[] | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly now?: (() => number) | undefined;
}

export type CfAccessVerifier = (token: string) => Promise<boolean>;

/** `email` and `exp` are claims from a signature-verified token, never from an unverified one. */
export type CfAccessIdentity =
  | {
      readonly valid: true;
      readonly email: string | undefined;
      readonly exp: number;
    }
  | { readonly valid: false };

export type CfAccessIdentityVerifier = (token: string) => Promise<CfAccessIdentity>;

const REJECTED: CfAccessIdentity = Object.freeze({ valid: false });

type KeySet = ReadonlyMap<string, KeyObject>;

function decodeSegment(segment: string): Record<string, unknown> | null {
  const parsed = tryParseJson(Buffer.from(segment, "base64url").toString("utf8"));
  return parsed.ok && isPlainObject(parsed.value) ? parsed.value : null;
}

function importRsaKey(jwk: unknown): [string, KeyObject] | null {
  if (!isPlainObject(jwk) || jwk.kty !== "RSA" || typeof jwk.kid !== "string") return null;
  try {
    return [jwk.kid, createPublicKey({ key: jwk, format: "jwk" })];
  } catch {
    return null;
  }
}

async function fetchKeys(url: string, fetchImpl: typeof fetch): Promise<KeySet> {
  const res = await fetchImpl(url, {
    redirect: "error",
    signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Cloudflare Access certs request failed (${res.status})`);
  const body: unknown = await res.json();
  const jwks = isPlainObject(body) && Array.isArray(body.keys) ? body.keys : [];
  return new Map(jwks.map(importRsaKey).filter((entry) => entry !== null));
}

function createKeyLookup(url: string, options: CfAccessVerifierOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  let keys: KeySet = new Map();
  let fetchedAt = Number.NEGATIVE_INFINITY;
  let attemptedAt = Number.NEGATIVE_INFINITY;
  let pending: Promise<void> | null = null;

  const refresh = (): Promise<void> => {
    attemptedAt = now();
    pending ??= fetchKeys(url, fetchImpl)
      .then((next) => {
        keys = next;
        fetchedAt = now();
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  };

  return async (kid: string): Promise<KeyObject | null> => {
    const fresh = now() - fetchedAt < JWKS_CACHE_TTL_MS;
    if (fresh && keys.has(kid)) return keys.get(kid) ?? null;
    if (pending !== null) await pending;
    else if (now() - attemptedAt >= JWKS_MIN_REFETCH_MS) await refresh();
    const stillFresh = now() - fetchedAt < JWKS_CACHE_TTL_MS;
    return stillFresh ? (keys.get(kid) ?? null) : null;
  };
}

function hasValidTimes(claims: Record<string, unknown>, nowSeconds: number): boolean {
  const { exp, nbf } = claims;
  if (typeof exp !== "number" || nowSeconds >= exp + CF_ACCESS_CLOCK_SKEW_SECONDS) return false;
  if (nbf === undefined) return true;
  return typeof nbf === "number" && nowSeconds >= nbf - CF_ACCESS_CLOCK_SKEW_SECONDS;
}

function hasAllowedEmail(email: unknown, allowed: ReadonlySet<string>): boolean {
  if (allowed.size === 0) return true;
  return typeof email === "string" && allowed.has(email.toLowerCase());
}

/** Build a fail-closed verifier for `Cf-Access-Jwt-Assertion` tokens (RS256 only). */
export function createCfAccessVerifier(options: CfAccessVerifierOptions): CfAccessVerifier {
  const verifyWithIdentity = createCfAccessIdentityVerifier(options);
  return async (token) => (await verifyWithIdentity(token)).valid;
}

/** Same checks as `createCfAccessVerifier`, also returning the verified email claim. */
export function createCfAccessIdentityVerifier(
  options: CfAccessVerifierOptions,
): CfAccessIdentityVerifier {
  const team = options.team.trim().toLowerCase();
  if (!TEAM_LABEL_PATTERN.test(team)) {
    throw new RangeError("Cloudflare Access team must be a bare team name (<team> only)");
  }
  const audience = options.audience.trim();
  if (!audience) throw new RangeError("Cloudflare Access AUD must not be empty");
  const issuer = `https://${team}.cloudflareaccess.com`;
  const lookupKey = createKeyLookup(`${issuer}/cdn-cgi/access/certs`, options);
  const emails = new Set((options.allowedEmails ?? []).map((e) => e.trim().toLowerCase()));
  const now = options.now ?? Date.now;

  const hasValidClaims = (claims: Record<string, unknown>): boolean => {
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    return (
      claims.iss === issuer &&
      audiences.includes(audience) &&
      hasValidTimes(claims, now() / 1000) &&
      hasAllowedEmail(claims.email, emails)
    );
  };

  const identityFrom = (claims: Record<string, unknown>): CfAccessIdentity => {
    if (!hasValidClaims(claims) || typeof claims.exp !== "number") return REJECTED;
    return {
      valid: true,
      email: typeof claims.email === "string" ? claims.email : undefined,
      exp: claims.exp,
    };
  };

  return async (token) => {
    if (token.length > MAX_TOKEN_CHARS) return REJECTED;
    const segments = token.split(".");
    if (segments.length !== JWT_SEGMENT_COUNT) return REJECTED;
    const [head = "", payload = "", signature = ""] = segments;
    const header = decodeSegment(head);
    const claims = decodeSegment(payload);
    if (header?.alg !== "RS256" || typeof header.kid !== "string" || !claims) return REJECTED;
    try {
      const key = await lookupKey(header.kid);
      if (!key) return REJECTED;
      const signed = Buffer.from(`${head}.${payload}`);
      if (!verify("RSA-SHA256", signed, key, Buffer.from(signature, "base64url"))) return REJECTED;
    } catch {
      return REJECTED;
    }
    return identityFrom(claims);
  };
}
