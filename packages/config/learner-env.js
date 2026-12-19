import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

export function envFilesForMode(mode) {
  return [
    ".env",
    ".env.local",
    ...(mode ? [`.env.${mode}`, `.env.${mode}.local`] : []),
  ];
}

function legacyLearnerDir(learnerDir) {
  return join(learnerDir, "..", "miniapp");
}

export function hasLegacyLearnerEnv(learnerDir) {
  const legacyDir = legacyLearnerDir(learnerDir);
  return (
    existsSync(legacyDir) &&
    readdirSync(legacyDir, { withFileTypes: true }).some(
      (entry) =>
        (entry.isFile() || entry.isSymbolicLink()) &&
        (entry.name === ".env" ||
          (entry.name.startsWith(".env.") && entry.name !== ".env.example")),
    )
  );
}

// Choose a directory as a unit so Supabase URL/key pairs cannot be mixed
// across projects. Vite still handles precedence inside the selected directory.
export function selectLearnerEnvDir(learnerDir, mode, log = console.info) {
  const legacyDir = legacyLearnerDir(learnerDir);
  const files = envFilesForMode(mode);
  const hasEnv = (dir) => files.some((file) => existsSync(join(dir, file)));
  if (!hasEnv(legacyDir)) return learnerDir;
  if (hasEnv(learnerDir)) {
    log(
      "Learner env selected: apps/learner (apps/miniapp also has env files).",
    );
    return learnerDir;
  }
  log("Learner env selected: apps/miniapp (legacy env files).");
  return legacyDir;
}
