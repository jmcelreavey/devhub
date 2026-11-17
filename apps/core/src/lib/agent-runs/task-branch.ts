/**
 * One writer per repo checkout: a task that needs a branch borrows the repo's own checkout, on its branch
 * from latest main, and hands it back on main when it stops. Nothing here stashes, resets, rebases, cleans,
 * commits or forces. Anything unexpected is a wait the caller shows, not a change to someone's files.
 */
import fs from "node:fs";
import path from "node:path";
import { getNotesDir, getTasksDir } from "../content/dirs";
import { resolveDefaultRemoteBranch, runGitRepoAsync } from "../git/repo-local";
import { withPluginMutationLock } from "../plugins/lock";

export const CLEAN_CHECKOUT_WAIT = "Waiting for a clean checkout on main";
const GIT_OPERATIONS = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer", "index.lock"];

export type EnterTaskBranch = { ok: true; branch: string; baseSha: string } | { ok: false; wait: string };

/** Same task, same branch: retries and resumes find their earlier commits. */
export function taskBranchName(task: { id: string; jiraKey?: string }): string {
  const key = task.jiraKey && /^[A-Z][A-Z0-9_]*-\d+$/.test(task.jiraKey) ? task.jiraKey.toLowerCase() : task.id.slice(0, 8).toLowerCase();
  return `devhub/task-${key}`;
}

async function git(root: string, args: string[]): Promise<string> {
  const result = await runGitRepoAsync(root, args, { timeout: 60_000, useGhCredentials: args[0] === "fetch" });
  if (result.status !== 0) throw new Error(result.stderr.trim() || `git ${args[0]} failed`);
  return result.stdout.trim();
}

const real = (dir: string) => { try { return fs.realpathSync(dir); } catch { return path.resolve(dir); } };

/** Notes and tasks are committed by the app itself, so their edits never make the checkout "dirty" here. */
function autoSyncedPrefixes(root: string): string[] {
  return [getNotesDir(), getTasksDir()].map((dir) => path.relative(root, real(dir)))
    .filter((rel) => rel && !rel.startsWith("..") && !path.isAbsolute(rel))
    .map((rel) => rel.split(path.sep).join("/") + "/");
}

/** Changed paths, tracked or untracked, that DevHub doesn't own. Exported for the guard's test. */
export function foreignChanges(porcelain: string, autoSynced: readonly string[]): string[] {
  return porcelain.split("\n").filter(Boolean)
    .map((line) => line.slice(3).split(" -> ").at(-1)!.replace(/^"|"$/g, ""))
    .filter((file) => !autoSynced.some((prefix) => file.startsWith(prefix)));
}

async function inspect(cwd: string) {
  const root = real(await git(cwd, ["rev-parse", "--show-toplevel"]));
  const gitDir = await git(root, ["rev-parse", "--absolute-git-dir"]);
  const remoteRef = await resolveDefaultRemoteBranch(root);
  if (!remoteRef) throw new Error("Could not resolve the remote default branch.");
  const status = await runGitRepoAsync(root, ["status", "--porcelain", "--untracked-files=all"]);
  if (status.status !== 0) throw new Error(status.stderr.trim() || "git status failed");
  return {
    root, gitDir, remoteRef,
    main: remoteRef.replace(/^origin\//, ""),
    head: (await runGitRepoAsync(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim(),
    operation: GIT_OPERATIONS.find((entry) => fs.existsSync(path.join(gitDir, entry))),
    foreign: foreignChanges(status.stdout, autoSyncedPrefixes(root)),
  };
}

const listed = (files: string[]) => files.slice(0, 3).join(", ") + (files.length > 3 ? ` and ${files.length - 3} more` : "");
const locked = <T>(gitDir: string, fn: () => Promise<T>) => withPluginMutationLock(path.join(gitDir, "devhub-task-branch"), fn, { waitMs: 30_000 });

export type TaskCheckoutInspection = {
  root: string;
  main: string;
  head: string;
  operation?: string;
  foreign: string[];
};

/** Read-only view of whether the shared checkout can be borrowed. Does not change any files. */
export async function inspectTaskCheckout(cwd: string): Promise<TaskCheckoutInspection> {
  const state = await inspect(cwd);
  return { root: state.root, main: state.main, head: state.head, ...(state.operation ? { operation: state.operation } : {}), foreign: state.foreign };
}

/**
 * Why enterTaskBranch would wait, or null if the checkout can be used.
 * Already being on `taskBranch` is not a block (retries resume there).
 */
export function taskCheckoutBorrowBlock(
  state: TaskCheckoutInspection,
  taskBranch?: string,
): string | null {
  if (state.operation) return `a Git operation is in progress (${state.operation})`;
  if (taskBranch && state.head === taskBranch) return null;
  if (state.head !== state.main) return `the checkout is on ${state.head || "a detached HEAD"}, not ${state.main}`;
  if (state.foreign.length) return `it has changes DevHub doesn't own (${listed(state.foreign)})`;
  return null;
}

/**
 * Put the checkout on this task's branch. Already there: carry on. Otherwise only from a clean default branch:
 * fast-forward it, then switch to the existing branch or create it from `base` (default: latest main).
 */
export async function enterTaskBranch(cwd: string, branch: string, base?: string): Promise<EnterTaskBranch> {
  const first = await inspect(cwd);
  return locked(first.gitDir, async () => {
    const state = await inspect(cwd);
    const wait = (why: string): EnterTaskBranch => ({ ok: false, wait: `${CLEAN_CHECKOUT_WAIT}: ${why}.` });
    if (state.operation) return wait(`a Git operation is in progress (${state.operation})`);
    if (state.head === branch) return { ok: true, branch, baseSha: base ?? await git(state.root, ["merge-base", "HEAD", state.remoteRef]) };
    if (state.head !== state.main) return wait(`the checkout is on ${state.head || "a detached HEAD"}, not ${state.main}`);
    if (state.foreign.length) return wait(`it has changes DevHub doesn't own (${listed(state.foreign)})`);
    await git(state.root, ["fetch", "--no-tags", "origin", `+refs/heads/${state.main}:refs/remotes/${state.remoteRef}`]);
    const ff = await runGitRepoAsync(state.root, ["merge", "--ff-only", "--no-overwrite-ignore", state.remoteRef]);
    if (ff.status !== 0) return wait(`${state.main} has local commits and can't fast-forward to ${state.remoteRef}`);
    const exists = (await runGitRepoAsync(state.root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).status === 0;
    await git(state.root, exists ? ["switch", "--no-overwrite-ignore", branch] : ["switch", "--no-overwrite-ignore", "-c", branch, base ?? state.remoteRef]);
    return { ok: true, branch, baseSha: base ?? await git(state.root, ["merge-base", "HEAD", state.remoteRef]) };
  });
}

/**
 * Hand the checkout back on latest main, leaving the task branch for its PR. Returns why it couldn't, or null.
 * Someone else's branch, or already back on main, is left alone.
 */
export async function leaveTaskBranch(cwd: string, branch: string): Promise<string | null> {
  const first = await inspect(cwd);
  return locked(first.gitDir, async () => {
    const state = await inspect(cwd);
    if (state.head !== branch) return null;
    if (state.operation) return `The checkout stays on ${branch}: a Git operation is in progress (${state.operation}).`;
    if (state.foreign.length) return `The checkout stays on ${branch}: it has uncommitted changes (${listed(state.foreign)}). Commit or discard them, then Retry; other tasks wait until it is back on ${state.main}.`;
    const switched = await runGitRepoAsync(state.root, ["switch", "--no-overwrite-ignore", state.main]);
    if (switched.status !== 0) return `The checkout stays on ${branch}: ${switched.stderr.trim() || `couldn't switch to ${state.main}`}.`;
    try {
      await git(state.root, ["fetch", "--no-tags", "origin", `+refs/heads/${state.main}:refs/remotes/${state.remoteRef}`]);
      await runGitRepoAsync(state.root, ["merge", "--ff-only", "--no-overwrite-ignore", state.remoteRef]);
    } catch { /* Back on main is what matters; the next task fast-forwards. */ }
    return null;
  });
}
