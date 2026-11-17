/**
 * "A git command that can change this repository just finished."
 *
 * Caches of git state (the Git hub overview) subscribe here instead of waiting
 * out a TTL, so a fetch, checkout or commit made through DevHub shows up in
 * every view straight away. Kept dependency-free: exec-external emits, and the
 * caches that listen import exec-external themselves.
 */
type GitMutationListener = (repoRoot: string) => void;

const shared = globalThis as typeof globalThis & { __devhubGitMutationListeners?: Set<GitMutationListener> };
const listeners = shared.__devhubGitMutationListeners ??= new Set<GitMutationListener>();

export function onGitMutation(listener: GitMutationListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyGitMutation(repoRoot: string): void {
  for (const listener of listeners) {
    try {
      listener(repoRoot);
    } catch (error) {
      // A broken cache listener must never fail the git command that fired it.
      console.warn("[git] mutation listener failed", error);
    }
  }
}
