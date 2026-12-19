import crypto from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import {
  verifyInitData,
  devAuthEnabled,
  initDataMaxAge,
} from "./verifyTelegram.js";
const now = 1700000000;
const token = "test-token";
function signed(date: number, user: unknown = { id: 123, first_name: "User" }) {
  const params = new URLSearchParams({
    auth_date: String(date),
    user: JSON.stringify(user),
  });
  const data = [...params]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const key = crypto.createHmac("sha256", "WebAppData").update(token).digest();
  params.set(
    "hash",
    crypto.createHmac("sha256", key).update(data).digest("hex"),
  );
  return params.toString();
}
test("valid signed identity is accepted; stale, future, malformed and tampered data fail", () => {
  assert.deepEqual(verifyInitData(signed(now), token, now), {
    id: 123,
    first_name: "User",
  });
  for (const input of [
    signed(now - 86_401),
    signed(now + 31),
    signed(now, { id: "123", first_name: "User" }),
    signed(now) + "&user=oops",
    signed(now).replace("User", "Evil"),
    { initData: signed(now) },
  ])
    assert.equal(verifyInitData(input, token, now), null);
});
test("initData stays valid for 24 hours and the limit is configurable", () => {
  assert.ok(verifyInitData(signed(now - 86_000), token, now));
  assert.equal(verifyInitData(signed(now - 301), token, now, 300), null);
  assert.equal(initDataMaxAge({}), 86_400);
  assert.equal(initDataMaxAge({ INITDATA_MAX_AGE_SECONDS: "3600" }), 3600);
  for (const bad of ["0", "-5", "abc", "99999999"])
    assert.equal(initDataMaxAge({ INITDATA_MAX_AGE_SECONDS: bad }), 86_400);
});
test("development shortcut cannot be enabled in production or an unspecified environment", () => {
  assert.equal(
    devAuthEnabled({ NODE_ENV: "production", ALLOW_DEV_AUTH: "true" }),
    false,
  );
  assert.equal(devAuthEnabled({ ALLOW_DEV_AUTH: "true" }), false);
  assert.equal(
    devAuthEnabled({ NODE_ENV: "development", ALLOW_DEV_AUTH: "true" }),
    true,
  );
});
