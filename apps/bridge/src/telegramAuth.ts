import { readEnv } from "@goprava/config";
import { signLearnerToken } from "./supabaseSigning.js";
import { adminClient } from "./supabaseAdmin.js";
import type { GoogleUser } from "./googleAuth.js";
import {
  verifyInitData,
  devAuthEnabled,
  initDataMaxAge,
  type TelegramUser,
} from "./verifyTelegram.js";
const telegramBotToken = readEnv(process.env, "TELEGRAM_BOT_TOKEN");
interface Profile {
  id: string;
  telegram_id: number | null;
  first_name: string | null;
  blocked_at?: string | null;
}

const PROFILE_COLUMNS = "id,telegram_id,first_name,blocked_at";

/** An admin blocked this learner: no new sessions until they are unblocked. */
export class BlockedLearnerError extends Error {
  constructor() {
    super("learner is blocked");
    this.name = "BlockedLearnerError";
  }
}

export interface AuthExchangeResult {
  accessToken: string;
  profile: { id: string; firstName: string | null };
}

export async function mintSession(
  verified: TelegramUser,
): Promise<AuthExchangeResult> {
  const { data: existing, error: fetchError } = await adminClient
    .from("profiles")
    .select(PROFILE_COLUMNS)
    .eq("telegram_id", verified.id)
    .maybeSingle();

  if (fetchError) throw fetchError;

  let profile = existing as Profile | null;

  if (!profile) {
    const { error: insertError } = await adminClient
      .from("profiles")
      .upsert(
        { telegram_id: verified.id, first_name: verified.first_name },
        { onConflict: "telegram_id", ignoreDuplicates: true },
      );
    if (insertError) throw insertError;
    const { data: created, error: readError } = await adminClient
      .from("profiles")
      .select(PROFILE_COLUMNS)
      .eq("telegram_id", verified.id)
      .single();
    if (readError) throw readError;
    profile = created as Profile;
  }

  return sessionForProfile(profile);
}

export async function mintProfileSession(
  profileId: string,
): Promise<AuthExchangeResult> {
  const { data, error } = await adminClient
    .from("profiles")
    .select(PROFILE_COLUMNS)
    .eq("id", profileId)
    .single();
  if (error || !data) throw new Error("profile unavailable");
  return sessionForProfile(data as Profile);
}

/** Sign in with Google: the profile with this Google account, created on first sign-in. */
export async function mintGoogleSession(
  user: GoogleUser,
): Promise<AuthExchangeResult> {
  const find = () =>
    adminClient
      .from("profiles")
      .select(PROFILE_COLUMNS)
      .eq("google_sub", user.sub)
      .maybeSingle();
  const { data: existing, error } = await find();
  if (error) throw error;
  if (existing) return sessionForProfile(existing as Profile);
  const { error: insertError } = await adminClient
    .from("profiles")
    .upsert(
      { google_sub: user.sub, first_name: user.firstName ?? "Foydalanuvchi" },
      { onConflict: "google_sub", ignoreDuplicates: true },
    );
  if (insertError) throw insertError;
  const { data: created, error: readError } = await find();
  if (readError || !created)
    throw readError ?? new Error("profile unavailable");
  return sessionForProfile(created as Profile);
}

/**
 * Adds a sign-in method to a signed-in profile. "taken" when another profile already
 * uses that Google account or Telegram id (profiles are not merged automatically).
 */
export async function linkSignIn(
  profileId: string,
  identity: { google_sub: string } | { telegram_id: number },
): Promise<"linked" | "taken"> {
  const [column, value] = Object.entries(identity)[0] as [
    string,
    string | number,
  ];
  const { data: owner, error } = await adminClient
    .from("profiles")
    .select("id")
    .eq(column, value)
    .maybeSingle();
  if (error) throw error;
  if (owner) return owner.id === profileId ? "linked" : "taken";
  const updated = await adminClient
    .from("profiles")
    .update(identity)
    .eq("id", profileId)
    .is(column, null)
    .select("id");
  // 23505: the identity was linked elsewhere between the lookup and the update.
  if (updated.error?.code === "23505") return "taken";
  if (updated.error) throw updated.error;
  return updated.data?.length ? "linked" : "taken";
}

function sessionForProfile(profile: Profile): AuthExchangeResult {
  if (profile.blocked_at) throw new BlockedLearnerError();
  // The `sub` claim becomes auth.uid() for every RLS policy and RPC call
  // this user's session makes -- role must be "authenticated" so PostgREST
  // maps the request onto that Postgres role. `gp_learner` marks a learner token.
  const accessToken = signLearnerToken(
    {
      sub: profile.id,
      role: "authenticated",
      gp_learner: true,
      ...(profile.telegram_id ? { telegram_id: profile.telegram_id } : {}),
    },
    process.env,
  );

  return {
    accessToken,
    profile: { id: profile.id, firstName: profile.first_name },
  };
}

export async function exchangeTelegramAuth(
  initData: string,
): Promise<AuthExchangeResult> {
  if (!telegramBotToken) throw new Error("Telegram auth is not configured");
  const verified = verifyInitData(
    initData,
    telegramBotToken,
    Math.floor(Date.now() / 1000),
    initDataMaxAge(process.env),
  );
  if (!verified) {
    throw new Error("invalid Telegram initData");
  }
  return mintSession(verified);
}

// Dev-only shortcut so the learner app can be exercised end-to-end from a plain
// browser tab (no Telegram, no tunnel) while building/testing screens.
// A fixed negative id keeps this test profile clearly separate from any real
// Telegram user id (Telegram ids are always positive).
const DEV_USER: TelegramUser = { id: -1, first_name: "Test foydalanuvchi" };

export async function exchangeDevAuth(): Promise<AuthExchangeResult> {
  // Opt-in (fail closed): a forgotten NODE_ENV must never expose this.
  if (!devAuthEnabled(process.env)) {
    throw new Error("dev auth is disabled");
  }
  return mintSession(DEV_USER);
}
