import path from "node:path";
import { resolveContentDir as resolveSharedContentDir } from "../../../../../packages/shared/vault/content-dirs.ts";
import { resolveActiveTasksDir } from "../../../../../packages/shared/vault/task-profiles.ts";
import { scopedNotesDirectory, scopedTaskDirectory } from "../../domains/tasks/profile-context";
import {
  getAppDataDir,
  getCheckoutRoot,
  getResourceRoot,
  getWorkspaceRoot,
  isDesktopRuntime,
} from "../desktop/runtime-paths";

/**
 * The historical do-everything root.
 *
 * Kept because ~60 call sites use it, but its meaning is now narrowed: it is
 * the *content* base, i.e. the thing `NOTES_DIR` and friends default under. In
 * a checkout that is the checkout, unchanged. In the installed app it is the
 * writable app-data directory or the private content checkout selected in setup —
 * never the read-only bundle, because callers
 * that reach `path.join(getRepoRoot(), "notes")` are trying to write.
 *
 * For packaged assets use `getResourceRoot()`; for "do I have a real git
 * checkout" use `getCheckoutRoot()`. Reaching for this function to answer
 * either of those questions is the bug this split exists to prevent.
 */
export function getRepoRoot(): string {
  if (isDesktopRuntime() || (process.env.DEVHUB_CORE_SERVER === "1" && process.env.DEVHUB_APP_DATA?.trim())) {
    const contentRoot = process.env.DEVHUB_CONTENT_ROOT?.trim();
    return contentRoot ? path.resolve(contentRoot) : getAppDataDir();
  }
  const root = process.env.REPO_ROOT;
  if (!root) return getWorkspaceRoot();
  return path.resolve(root);
}

export { getAppDataDir, getCheckoutRoot, getResourceRoot, isDesktopRuntime };

export function getHome(): string {
  const home = process.env.HOME;
  if (!home) {
    throw new Error("HOME environment variable is not set");
  }
  return home;
}

/** Env override, else `<content root>/<relativeSegment>`. */
export function resolveContentDir(envKey: string, relativeSegment: string): string {
  return resolveSharedContentDir(envKey, getRepoRoot(), relativeSegment);
}

/**
 * The notes vault.
 *
 * This used to throw when `NOTES_DIR` was unset while every sibling directory
 * quietly defaulted — an inconsistency that only held up because `postinstall`
 * writes `NOTES_DIR` into `.env.local`, so nothing ever hit the throw in
 * practice. It became load-bearing once call sites that had been building
 * `path.join(getRepoRoot(), "notes", …)` by hand were routed through here:
 * paths that had always resolved started throwing.
 *
 * Defaulting to `<content root>/notes` is both the documented behaviour and
 * exactly what those hand-built joins did.
 */
export function getNotesDir(): string {
  const root = resolveContentDir("NOTES_DIR", "notes");
  return scopedNotesDirectory(root) ?? root;
}

/** Repo documentation tree; defaults to `REPO_ROOT/docs` when `DOCS_DIR` is unset. */
export function getDocsDir(): string {
  return resolveContentDir("DOCS_DIR", "docs");
}

/**
 * Personal daily tasks; defaults to `REPO_ROOT/tasks` when `TASKS_DIR` is unset.
 * Point it elsewhere (e.g. a separate private repo) to keep personal data out of the
 * shared tree — see the personal-data boundary in CONTRIBUTING.md.
 */
export function getTasksDir(): string {
  return resolveContentDir("TASKS_DIR", "tasks");
}

/**
 * Where THIS machine reads and writes day-files: `<tasks root>/<active profile>`,
 * or the root itself in the legacy (profile-less) layout. Use this for task
 * data; `getTasksDir()` is the root that holds every profile.
 */
export function getActiveTasksDir(): string {
  const root = getTasksDir();
  return scopedTaskDirectory(root) ?? resolveActiveTasksDir(root);
}

/** Checklist collections; defaults to `REPO_ROOT/collections` when `COLLECTIONS_DIR` is unset. */
export function getCollectionsDir(): string {
  return resolveContentDir("COLLECTIONS_DIR", "collections");
}

/** Daily review reps; defaults to `REPO_ROOT/reps` when `REPS_DIR` is unset. */
export function getRepsDir(): string {
  return resolveContentDir("REPS_DIR", "reps");
}

/**
 * Per-repo Upstart scripts owned by the DevHub private mirror (not the target
 * project). Defaults to `REPO_ROOT/upstarts` when `UPSTARTS_DIR` is unset.
 */
export function getUpstartsDir(): string {
  return resolveContentDir("UPSTARTS_DIR", "upstarts");
}
