// This module is also used by Vite. Pass only the environment the caller is
// allowed to read. Never load process.env from code shared with the browser.
const legacyNames = {
  LEARNER_APP_URL: "MINI_APP_URL",
  VITE_AUTH_BRIDGE_URL: "VITE_BRIDGE_URL",
  TELEGRAM_BOT_TOKEN: "BOT_TOKEN",
  TELEGRAM_BOT_DELIVERY_MODE: "BOT_DELIVERY_MODE",
  VITE_SUPABASE_PUBLISHABLE_KEY: "VITE_SUPABASE_ANON_KEY",
  SUPABASE_SECRET_KEY: "SUPABASE_SERVICE_ROLE_KEY",
  SUPABASE_PUBLISHABLE_KEY: "SUPABASE_ANON_KEY",
};

/** A blank value is unset. Preserve the exact bytes of a configured value. */
export function readEnv(env, preferredName) {
  const preferred = env[preferredName];
  if (preferred?.trim()) return preferred;
  const legacyName = Object.prototype.hasOwnProperty.call(
    legacyNames,
    preferredName,
  )
    ? legacyNames[preferredName]
    : undefined;
  const legacy = legacyName ? env[legacyName] : undefined;
  return legacy?.trim() ? legacy : undefined;
}

export function findEnvConflicts(env) {
  return Object.entries(legacyNames)
    .filter(([preferred, legacy]) => {
      const value = env[preferred];
      return value?.trim() && env[legacy]?.trim() && value !== env[legacy];
    })
    .map(
      ([preferred, legacy]) => `${preferred} takes precedence over ${legacy}.`,
    );
}

const reportedConflicts = new Set();
export function warnEnvConflicts(env, warn = console.warn) {
  for (const message of findEnvConflicts(env)) {
    if (reportedConflicts.has(message)) continue;
    reportedConflicts.add(message);
    warn(message);
  }
}

/** Supabase accepts either a modern publishable key or its legacy anon JWT. */
export function readPublicSupabaseConfig(env) {
  return {
    supabaseUrl: readEnv(env, "VITE_SUPABASE_URL"),
    supabasePublicKey: readEnv(env, "VITE_SUPABASE_PUBLISHABLE_KEY"),
  };
}
