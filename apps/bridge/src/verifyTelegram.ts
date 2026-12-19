import crypto from "node:crypto";
export interface TelegramUser {
  id: number;
  first_name: string;
}
/** Telegram keeps initData for the Mini App's lifetime; default accepts up to 24 h. */
export const DEFAULT_INITDATA_MAX_AGE_SECONDS = 86_400;

export function initDataMaxAge(env: NodeJS.ProcessEnv): number {
  const value = Number(env.INITDATA_MAX_AGE_SECONDS);
  return Number.isInteger(value) && value > 0 && value <= 7 * 86_400
    ? value
    : DEFAULT_INITDATA_MAX_AGE_SECONDS;
}

export function verifyInitData(
  initData: unknown,
  botToken: string,
  now = Math.floor(Date.now() / 1000),
  maxAgeSeconds = DEFAULT_INITDATA_MAX_AGE_SECONDS,
): TelegramUser | null {
  if (typeof initData !== "string" || initData.length > 12000) return null;
  const params = new URLSearchParams(initData);
  const keys = [...params.keys()];
  if (new Set(keys).size !== keys.length) return null;
  const hash = params.get("hash");
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) return null;
  params.delete("hash");
  const canonical = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secret = crypto
    .createHmac("sha256", "WebAppData")
    .update(botToken)
    .digest();
  const expected = crypto
    .createHmac("sha256", secret)
    .update(canonical)
    .digest();
  if (!crypto.timingSafeEqual(expected, Buffer.from(hash, "hex"))) return null;
  const date = Number(params.get("auth_date"));
  if (
    !Number.isFinite(date) ||
    date <= 0 ||
    date > now + 30 ||
    now - date > maxAgeSeconds
  )
    return null;
  try {
    const user = JSON.parse(params.get("user") ?? "null");
    if (
      !user ||
      !Number.isSafeInteger(user.id) ||
      user.id <= 0 ||
      typeof user.first_name !== "string" ||
      user.first_name.length > 256
    )
      return null;
    return { id: user.id, first_name: user.first_name };
  } catch {
    return null;
  }
}
export function devAuthEnabled(env: NodeJS.ProcessEnv) {
  return env.NODE_ENV === "development" && env.ALLOW_DEV_AUTH === "true";
}
