export type Env = Readonly<Record<string, string | undefined>>;
export function readEnv(env: Env, preferredName: string): string | undefined;
export function findEnvConflicts(env: Env): string[];
export function warnEnvConflicts(
  env: Env,
  warn?: (message: string) => void,
): void;
export function readPublicSupabaseConfig(env: Env): {
  supabaseUrl: string | undefined;
  supabasePublicKey: string | undefined;
};
