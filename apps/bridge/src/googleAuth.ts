import { readEnv } from "@goprava/config";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

/** A Google account as the bridge keeps it: the stable account id and a first name. */
export interface GoogleUser {
  sub: string;
  firstName: string | null;
}

let remoteKeys: JWTVerifyGetKey | undefined;
const googleKeys = () =>
  (remoteKeys ??= createRemoteJWKSet(
    new URL("https://www.googleapis.com/oauth2/v3/certs"),
    { timeoutDuration: 10_000 },
  ));

/** Web OAuth client id of the learner app (public; the button uses it too). */
export function googleClientId(env: Record<string, string | undefined>) {
  const id = readEnv(env, "GOOGLE_CLIENT_ID")?.trim();
  return id && /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(id)
    ? id
    : undefined;
}

/**
 * Verifies a Google Identity Services ID token (signature, issuer, audience, expiry) and
 * returns the account id. The email is not read: sign-in needs only the stable `sub`.
 */
export async function verifyGoogleCredential(
  credential: unknown,
  clientId: string,
  keys: JWTVerifyGetKey = googleKeys(),
): Promise<GoogleUser> {
  if (
    typeof credential !== "string" ||
    credential.length > 4096 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(credential)
  )
    throw new Error("invalid Google credential");
  const { payload } = await jwtVerify(credential, keys, {
    issuer: ["https://accounts.google.com", "accounts.google.com"],
    audience: clientId,
    algorithms: ["RS256"],
    clockTolerance: 30,
  });
  if (typeof payload.sub !== "string" || !/^[!-~]{1,255}$/.test(payload.sub))
    throw new Error("invalid Google credential");
  const name = [payload.given_name, payload.name].find(
    (v): v is string => typeof v === "string" && v.trim().length > 0,
  );
  return {
    sub: payload.sub,
    firstName: name ? name.trim().slice(0, 200) : null,
  };
}
