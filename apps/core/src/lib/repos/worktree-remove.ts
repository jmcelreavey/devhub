import fs from "node:fs";
import path from "node:path";
import { runGitRepoAsync } from "../git/repo-local";
import { parseWorktreeList } from "../../../../../packages/shared/ui-lib/repos/worktree-parsers";

export type FastWorktreeRemoval =
  | { ok: true }
  | { ok: false; dirty: boolean; error: string };

/**
 * Remove a worktree without waiting for its files to be deleted.
 *
 * `git worktree remove` deletes the directory before it returns, and a
 * checkout with node_modules is hundreds of thousands of files: tens of
 * seconds, with the repository's git lock held throughout. Renaming the
 * directory aside is instant; `worktree prune` then forgets it and the files
 * are deleted in the background. The checks git would have made come first:
 * registered, not the main tree, not locked, and clean unless forced.
 *
 * Returns null when this path cannot be taken, so the caller falls back to
 * plain `git worktree remove` and git's own error messages.
 */
export async function removeWorktreeFast(repoRoot: string, target: string, force = false): Promise<FastWorktreeRemoval | null> {
  const list = await runGitRepoAsync(repoRoot, ["worktree", "list", "--porcelain"]);
  if (list.status !== 0) return null;
  const real = (candidate: string) => {
    try { return fs.realpathSync(candidate); } catch { return path.resolve(candidate); }
  };
  const wanted = real(target);
  const entry = parseWorktreeList(list.stdout || "").find((tree) => real(tree.path) === wanted);
  if (!entry || entry.isMain || entry.locked || entry.prunable) return null;
  if (!force) {
    const status = await runGitRepoAsync(entry.path, ["status", "--porcelain", "--ignore-submodules=none"]);
    if (status.status !== 0) return null;
    if (status.stdout.trim()) {
      return { ok: false, dirty: true, error: `'${target}' contains modified or untracked files, use --force to delete it` };
    }
  }
  const trash = `${entry.path.replace(/\/+$/, "")}.devhub-removing-${Date.now()}`;
  try {
    await fs.promises.rename(entry.path, trash);
  } catch {
    return null;
  }
  const prune = await runGitRepoAsync(repoRoot, ["worktree", "prune"]);
  if (prune.status !== 0) {
    // Put it back: a directory git still tracks must not sit under another name.
    await fs.promises.rename(trash, entry.path).catch(() => {});
    return { ok: false, dirty: false, error: prune.stderr.trim() || "Could not remove the worktree" };
  }
  void fs.promises.rm(trash, { recursive: true, force: true }).catch((error: unknown) => {
    console.warn(`[git] could not delete removed worktree files at ${trash}`, error);
  });
  return { ok: true };
}
