import { mutate } from "swr";

/** List-only key used by Repos ownership toggles and the Own detail switcher. */
export const OWNED_REPOS_SWR_KEY = "/api/own?scope=identity";

/** Index key — includes obligation summaries (`?summary=1`). */
export const OWNED_REPOS_SUMMARY_SWR_KEY = "/api/own?summary=1";

/**
 * True for the owned-repos list endpoints only — not `/api/own/:owner/:name/...`.
 */
export function isOwnedReposListKey(key: unknown): key is string {
  return typeof key === "string" && (key === "/api/own" || key.startsWith("/api/own?"));
}

/**
 * Soft-invalidate every owned-repos list cache after claim/unclaim.
 * Repos mutates `/api/own`; Own index reads `/api/own?summary=1` — without this
 * the index stays stale until a hard refresh.
 */
export function revalidateOwnedRepos(): void {
  void mutate(isOwnedReposListKey);
  void mutate("/api/capability/radar?scope=owned");
  void mutate("/api/radar/releases?scope=owned");
  void mutate("/api/conventions");
}
