import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import jwt from "jsonwebtoken";
import { signLearnerToken } from "./supabaseSigning.js";

const claims = {
  sub: "profile-fixture",
  role: "authenticated",
  gp_learner: true,
  telegram_id: 1234,
} as const;

test("a Supabase ES256 key signs the same learner identity with the imported kid", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const supabaseUrl = "https://staging.supabase.example";
  const token = signLearnerToken(claims, {
    SUPABASE_URL: supabaseUrl,
    SUPABASE_JWT_SIGNING_JWK: JSON.stringify({
      ...privateKey.export({ format: "jwk" }),
      kid: "staging-fixture",
    }),
    SUPABASE_JWT_SECRET: "unused-legacy-test-value",
  });
  const result = jwt.verify(token, publicKey, {
    algorithms: ["ES256"],
    audience: "authenticated",
    issuer: supabaseUrl + "/auth/v1",
    complete: true,
  });
  assert.equal(result.header.kid, "staging-fixture");
  assert.equal(typeof result.payload, "object");
  if (typeof result.payload !== "object") return;
  assert.equal(result.payload.sub, claims.sub);
  assert.equal(result.payload.role, claims.role);
  assert.equal(result.payload.telegram_id, claims.telegram_id);
  assert.equal(result.payload.exp! - result.payload.iat!, 12 * 3600);
});

test("legacy tokens still verify and a broken ES256 key cannot fall back silently", () => {
  const secret = "only-a-legacy-signing-test-value";
  const token = signLearnerToken(claims, { SUPABASE_JWT_SECRET: secret });
  const result = jwt.verify(token, secret, {
    algorithms: ["HS256"],
  }) as jwt.JwtPayload;
  assert.equal(result.sub, claims.sub);
  assert.equal(result.telegram_id, claims.telegram_id);
  assert.equal(result.iss, undefined);
  assert.throws(
    () =>
      signLearnerToken(claims, {
        SUPABASE_JWT_SECRET: secret,
        SUPABASE_JWT_SIGNING_JWK: "bad-private-key-fixture",
      }),
    (error) =>
      error instanceof Error &&
      /SUPABASE_JWT_SIGNING_JWK/.test(error.message) &&
      !error.message.includes("bad-private-key-fixture"),
  );
});
