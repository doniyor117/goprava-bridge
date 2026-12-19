import { readEnv } from "@goprava/config";
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.SUPABASE_URL!;
const supabaseSecretKey = readEnv(process.env, "SUPABASE_SECRET_KEY");

if (!SUPABASE_URL) throw new Error("Missing required env var: SUPABASE_URL");
if (!supabaseSecretKey)
  throw new Error("Missing required env var: SUPABASE_SECRET_KEY");

// service_role bypasses RLS entirely -- this client must never be exposed
// to, or its key shipped to, any frontend.
export const adminClient = createClient(SUPABASE_URL, supabaseSecretKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});
