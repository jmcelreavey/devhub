import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { runGitRepoAsync } from "../git/repo-local";

/** Includes staged, unstaged and untracked work; stores hashes, never file contents. */
export async function worktreeFingerprint(cwd: string): Promise<string> {
  const hash = createHash("sha256");
  for (const args of [["rev-parse", "HEAD"], ["diff", "--binary", "--no-ext-diff", "--no-textconv", "HEAD"], ["diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv"]]) {
    const result = await runGitRepoAsync(cwd, args);
    if (result.status !== 0) throw new Error(result.stderr || "Cannot inspect the worktree");
    hash.update(JSON.stringify(args)).update(result.stdout);
  }
  const untracked = await runGitRepoAsync(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (untracked.status !== 0) throw new Error(untracked.stderr);
  let bytes = 0;
  for (const name of untracked.stdout.split("\0").filter(Boolean).sort()) {
    const file = path.resolve(cwd, name);
    if (!file.startsWith(path.resolve(cwd) + path.sep)) throw new Error("File escaped the worktree");
    const stat = await fs.lstat(file);
    hash.update(name);
    if (stat.isSymbolicLink()) {
      hash.update(await fs.readlink(file));
      continue;
    }
    bytes += stat.size;
    if (!stat.isFile() || bytes > 50 * 1024 * 1024) throw new Error("Untracked files are too large to verify. Ignore generated files first.");
    hash.update(await fs.readFile(file));
  }
  return hash.digest("hex");
}

/** Content identity survives a local commit; the reviewed integration base stays pinned. */
export async function artifactContentFingerprint(cwd: string, base: string): Promise<string> {
  if (!/^[0-9a-f]{40,64}$/.test(base)) throw new Error("Invalid artifact base");
  const hash = createHash("sha256").update(base);
  const diff = await runGitRepoAsync(cwd, ["diff", "--name-only", "--no-renames", "-z", base]);
  if (diff.status !== 0) throw new Error("Cannot inspect artifact content");
  const untracked = await runGitRepoAsync(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (untracked.status !== 0) throw new Error("Cannot inspect untracked artifact files");
  let bytes = 0;
  const names = [...new Set([...diff.stdout.split("\0"), ...untracked.stdout.split("\0")].filter(Boolean))].sort();
  for (const name of names) {
    const file = path.resolve(cwd, name);
    if (!file.startsWith(path.resolve(cwd) + path.sep)) throw new Error("File escaped the worktree");
    hash.update(JSON.stringify(name));
    let stat;
    try { stat = await fs.lstat(file); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      hash.update("deleted"); continue;
    }
    hash.update(stat.isSymbolicLink() ? "symlink" : String(stat.mode & 0o111));
    if (stat.isSymbolicLink()) { hash.update(await fs.readlink(file)); continue; }
    bytes += stat.size;
    if (!stat.isFile() || bytes > 50 * 1024 * 1024) throw new Error("Untracked files are too large to verify");
    hash.update(await fs.readFile(file));
  }
  return hash.digest("hex");
}
