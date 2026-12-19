export function envFilesForMode(mode?: string): string[];
export function hasLegacyLearnerEnv(learnerDir: string): boolean;
export function selectLearnerEnvDir(
  learnerDir: string,
  mode: string,
  log?: (message: string) => void,
): string;
