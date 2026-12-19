import assert from "node:assert/strict";
import { test } from "node:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { googleClientId, verifyGoogleCredential } from "./googleAuth.js";

const clientId = "123456789012-abcdefghijklmnop.apps.googleusercontent.com";

async function fixture() {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
  const keys = createLocalJWKSet({ keys: [jwk] });
  const sign = (
    claims: Record<string, unknown>,
    opts: { exp?: string; iss?: string; aud?: string } = {},
  ) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(opts.iss ?? "https://accounts.google.com")
      .setAudience(opts.aud ?? clientId)
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? "5m")
      .sign(privateKey);
  return { keys, sign };
}

test("a valid Google ID token gives the account id and first name, not the email", async () => {
  const { keys, sign } = await fixture();
  const token = await sign({
    sub: "109876543210987654321",
    email: "someone@example.com",
    given_name: "Aziz",
    name: "Aziz Karimov",
  });
  assert.deepEqual(await verifyGoogleCredential(token, clientId, keys), {
    sub: "109876543210987654321",
    firstName: "Aziz",
  });
  const short = await sign({ sub: "42" }, { iss: "accounts.google.com" });
  assert.deepEqual(await verifyGoogleCredential(short, clientId, keys), {
    sub: "42",
    firstName: null,
  });
});

test("wrong audience, issuer, expired, forged or malformed tokens are rejected", async () => {
  const { keys, sign } = await fixture();
  const other = await fixture();
  const bad = [
    await sign({ sub: "1" }, { aud: "999-other.apps.googleusercontent.com" }),
    await sign({ sub: "1" }, { iss: "https://evil.example" }),
    await sign({ sub: "1" }, { exp: "-5m" }),
    await other.sign({ sub: "1" }), // signed with a key Google does not publish
    await sign({ sub: "has space" }),
    await sign({}),
  ];
  for (const token of bad)
    await assert.rejects(verifyGoogleCredential(token, clientId, keys));
  for (const token of [undefined, 42, "", "a.b", "x".repeat(5000)])
    await assert.rejects(verifyGoogleCredential(token, clientId, keys));
});

test("the client id must look like a Google web client id", () => {
  assert.equal(googleClientId({ GOOGLE_CLIENT_ID: ` ${clientId} ` }), clientId);
  assert.equal(googleClientId({ GOOGLE_CLIENT_ID: "nonsense" }), undefined);
  assert.equal(googleClientId({}), undefined);
});
