import assert from "node:assert/strict";
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { test } from "node:test";

import {
  type CfAccessVerifierOptions,
  createCfAccessIdentityVerifier,
  createCfAccessVerifier,
} from "./cf-access-jwt.ts";

const NOW_MS = 1_800_000_000_000;
const NOW_S = NOW_MS / 1000;
const ISSUER = "https://acme.cloudflareaccess.com";
const AUD = "aud-tag";
const KID = "key-1";

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function mint(
  claims: Record<string, unknown> = {},
  header: Record<string, unknown> = {},
  key: KeyObject = pair.privateKey,
): string {
  const head = encode({ alg: "RS256", kid: KID, ...header });
  const body = encode({ iss: ISSUER, aud: [AUD], exp: NOW_S + 600, ...claims });
  const signature = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), key).toString("base64url");
  return `${head}.${body}.${signature}`;
}

function verifier(options: Partial<CfAccessVerifierOptions> = {}) {
  const calls: string[] = [];
  const jwk = { ...pair.publicKey.export({ format: "jwk" }), kid: KID };
  const fetchImpl: typeof fetch = async (input) => {
    calls.push(String(input));
    return Response.json({ keys: [jwk] });
  };
  const verify = createCfAccessVerifier({
    team: "acme",
    audience: AUD,
    now: () => NOW_MS,
    fetchImpl,
    ...options,
  });
  const identify = createCfAccessIdentityVerifier({
    team: "acme",
    audience: AUD,
    now: () => NOW_MS,
    fetchImpl,
    ...options,
  });
  return { verify, identify, calls };
}

test("accepts a valid token and caches the team JWKS", async () => {
  const { verify, calls } = verifier();
  assert.equal(await verify(mint()), true);
  assert.equal(await verify(mint({ aud: AUD, nbf: NOW_S + 10 })), true);
  assert.deepEqual(calls, [`${ISSUER}/cdn-cgi/access/certs`]);
});

test("rejects bad claims, algorithms, signatures, and shapes", async () => {
  const { verify, calls } = verifier();
  const rejected = [
    mint({ aud: ["someone-else"] }),
    mint({ iss: "https://evil.cloudflareaccess.com" }),
    mint({ exp: NOW_S - 120 }),
    mint({ exp: undefined }),
    mint({ nbf: NOW_S + 120 }),
    mint({}, { alg: "none" }),
    mint({}, { alg: "HS256" }),
    mint({}, {}, other.privateKey),
    "not-a-jwt",
    "",
  ];
  for (const token of rejected) assert.equal(await verify(token), false, token);
  assert.equal(calls.length, 1);
});

test("throttles refetches for unknown key ids", async () => {
  const { verify, calls } = verifier();
  assert.equal(await verify(mint({}, { kid: "nope" })), false);
  assert.equal(await verify(mint({}, { kid: "nope-2" })), false);
  assert.equal(calls.length, 1);
});

test("fails closed when the certs endpoint is unavailable", async () => {
  const { verify } = verifier({ fetchImpl: async () => new Response("", { status: 500 }) });
  assert.equal(await verify(mint()), false);
});

test("enforces the optional email allowlist case-insensitively", async () => {
  const { verify } = verifier({ allowedEmails: ["Op@Example.org"] });
  assert.equal(await verify(mint({ email: "op@example.ORG" })), true);
  assert.equal(await verify(mint({ email: "other@example.org" })), false);
  assert.equal(await verify(mint()), false);
});

test("refuses a team value that could redirect the JWKS fetch", () => {
  for (const team of ["", "evil.example/", "acme.cloudflareaccess.com"]) {
    assert.throws(() => createCfAccessVerifier({ team, audience: AUD }), RangeError);
  }
});

test("returns the email and exp claims only from a verified token", async () => {
  const { identify } = verifier();
  const email = "op@example.org";
  const exp = 2_000_000_000;
  assert.deepEqual(await identify(mint({ email, exp })), { valid: true, email, exp });
  assert.deepEqual(await identify(mint({ email: 7, exp })), {
    valid: true,
    email: undefined,
    exp,
  });
  assert.deepEqual(await identify(mint({ email, exp }, {}, other.privateKey)), { valid: false });
});
