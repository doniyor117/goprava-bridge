import { createPrivateKey, type JsonWebKey, type KeyObject } from "node:crypto";
import { readEnv } from "@goprava/config";
import jwt from "jsonwebtoken";

type LearnerClaims = {
  sub: string;
  role: "authenticated";
  /** Marks a bridge-minted learner token (public.current_profile_id checks it). */
  gp_learner: true;
  /** Present when the profile has Telegram (older tokens were checked against it). */
  telegram_id?: number;
};
let cachedKey: { source: string; key: KeyObject; kid: string } | undefined;

function signingKey(source: string) {
  if (cachedKey?.source === source) return cachedKey;
  try {
    const jwk = JSON.parse(source) as JsonWebKey & { kid?: string };
    if (
      jwk.kty !== "EC" ||
      jwk.crv !== "P-256" ||
      !jwk.d ||
      !jwk.kid ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(jwk.kid)
    )
      throw new Error("Invalid key");
    const key = createPrivateKey({ key: jwk, format: "jwk" });
    cachedKey = { source, key, kid: jwk.kid };
    return cachedKey;
  } catch {
    throw new Error(
      "SUPABASE_JWT_SIGNING_JWK must be a private ES256 key with a kid",
    );
  }
}

export function signLearnerToken(
  claims: LearnerClaims,
  env: NodeJS.ProcessEnv,
) {
  const jwk = readEnv(env, "SUPABASE_JWT_SIGNING_JWK");
  if (jwk) {
    const { key, kid } = signingKey(jwk);
    const issuer = new URL("/auth/v1", env.SUPABASE_URL).href;
    return jwt.sign(claims, key, {
      algorithm: "ES256",
      keyid: kid,
      issuer,
      audience: "authenticated",
      expiresIn: "12h",
    });
  }

  const legacySecret = readEnv(env, "SUPABASE_JWT_SECRET");
  if (!legacySecret)
    throw new Error("Supabase learner JWT signing is not configured");
  return jwt.sign(claims, legacySecret, {
    algorithm: "HS256",
    expiresIn: "12h",
  });
}
