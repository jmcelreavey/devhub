import fs from "node:fs";
import path from "node:path";
import { augmentedPathEnv } from "../../local/process-env";

function isExecutableFile(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** PATH lookup without spawning `which` — this runs on every providers listing. */
export function resolveBinary(candidates: readonly string[], envPath = augmentedPathEnv().PATH ?? ""): string | null {
  const dirs = envPath.split(path.delimiter).filter(Boolean);
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) {
      if (isExecutableFile(candidate)) return candidate;
      continue;
    }
    for (const dir of dirs) {
      const full = path.join(dir, candidate);
      if (isExecutableFile(full)) return full;
    }
  }
  return null;
}
