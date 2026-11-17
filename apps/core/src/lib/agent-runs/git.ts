/**
 * Git around agent runs: the diff baseline, optional isolated worktrees, and
 * the diff itself.
 */
import fs from "node:fs";
import path from "node:path";
import { clip } from "./events";
import type { AgentRunSpec, AgentRunWorktree } from "./run-files";
import { resolveDefaultRemoteBranch, runGitRepoAsync } from "../git/repo-local";
import { getReposScanDir } from "../repos/index";
import { worktreePathError,worktreeSlug } from "../../../../../packages/shared/ui-lib/repos/worktree-parsers";

const PATCH_MAX = 60_000;

/** Update only the remote ref; the shared branch and local edits belong to other work. */
export async function fetchTaskBase(cwd: string): Promise<{ branch: string; sha: string }> {
  // Not every repo's trunk is `main`; a hardcoded name fails the fetch on a `master` repo.
  const branch = ((await resolveDefaultRemoteBranch(cwd)) ?? "origin/main").replace(/^origin\//, "");
  const fetched = await runGitRepoAsync(cwd, ["fetch", "--no-tags", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  if (fetched.status !== 0) throw new Error(fetched.stderr.trim() || `Could not fetch origin/${branch} before starting the task.`);
  const base = await runGitRepoAsync(cwd, ["rev-parse", "--verify", `refs/remotes/origin/${branch}^{commit}`]);
  if (base.status !== 0) throw new Error(`The fetched origin/${branch} base is unavailable.`);
  return { branch, sha: base.stdout.trim() };
}

export async function gitHead(cwd: string): Promise<string | undefined> {
  const r = await runGitRepoAsync(cwd, ["rev-parse", "HEAD"]);
  return r.status === 0 ? r.stdout.trim() || undefined : undefined;
}

export interface AgentWorktreeLabel {
  repoName?: string;
  jiraKey?: string;
  title?: string;
}

/**
 * Folder/branch leaf for an agent worktree.
 *
 * Readable prefix (repo + ticket or task) for the Cursor sidebar, with the
 * run id always as the suffix so resume / task-agent-runs matching can still
 * find `run-…` in the path. Do not drop the suffix.
 */
export function agentWorktreeDirName(
  runId: string,
  repoRoot: string,
  label?: AgentWorktreeLabel,
): string {
  const repo = worktreeSlug(
    label?.repoName?.trim() || path.basename(repoRoot.replace(/\/+$/, "")),
  );
  const ticket = label?.jiraKey?.trim().toUpperCase();
  const task = !ticket && label?.title?.trim()
    ? worktreeSlug(label.title).toLowerCase().slice(0, 40)
    : "";
  const human = ticket
    ? `${repo}-${ticket}`
    : task && task !== "worktree"
      ? `${repo}-${task}`
      : repo && repo !== "worktree"
        ? repo
        : "";
  return human ? `${human}-${runId}` : runId;
}

/**
 * Where agent worktrees live: a hidden folder beside the repos, not inside one.
 *
 * These used to sit under the repo's own `.git/`, which hid them from the IDE
 * tree and repo scans but also hid them from every tool that skips
 * dot-directories — Jest among them, so an agent could not run the suite in the
 * tree it had just edited. A hidden sibling keeps tooling working, and because
 * `listRepos` only accepts direct children of the scan dir that contain a
 * `.git`, neither this folder nor the worktrees one level inside it are listed
 * as repos.
 */
export function agentWorktreeRoot(repoRoot: string): string {
  const repo = path.basename(repoRoot.replace(/\/+$/, ""));
  return path.join(getReposScanDir(), ".devhub-worktrees", repo);
}

/**
 * A worktree on a fresh `devhub/agent/<name>` branch, under
 * {@link agentWorktreeRoot}. Used when several agents work the same repo at
 * once; otherwise runs edit the checkout the user already has open.
 */
export async function createRunWorktree(
  cwd: string,
  runId: string,
  label?: AgentWorktreeLabel,
  baseRef?: string,
): Promise<{ worktree: AgentRunWorktree; baseSha: string; cwd: string }> {
  const top = await runGitRepoAsync(cwd, ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0) throw new Error(`worktree: ${cwd} is not inside a git repository`);
  const repoRoot = top.stdout.trim();

  const resolvedBase = baseRef ? await runGitRepoAsync(repoRoot, ["rev-parse", "--verify", `${baseRef}^{commit}`]) : null;
  if (resolvedBase && resolvedBase.status !== 0) throw new Error("The approved worktree base is unavailable.");
  const baseSha = resolvedBase?.stdout.trim() || await gitHead(repoRoot);
  if (!baseSha) throw new Error(`worktree: ${repoRoot} has no commits to branch from`);

  const leaf = agentWorktreeDirName(runId, repoRoot, label);
  const worktreePath = path.join(agentWorktreeRoot(repoRoot), leaf);
  // Same rule the manual worktree UI enforces, so both paths agree on what a
  // legal target is rather than each carrying its own idea.
  const pathError = worktreePathError(repoRoot, worktreePath);
  if (pathError) throw new Error(`worktree: ${pathError}`);

  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
  const branch = `devhub/agent/${leaf}`;
  const add = await runGitRepoAsync(repoRoot, ["worktree", "add", "-b", branch, worktreePath, baseSha]);
  if (add.status !== 0) throw new Error(`worktree: ${add.stderr.trim() || "git worktree add failed"}`);

  // Keep the agent in the same subdirectory it was asked to work in.
  const relative = path.relative(fs.realpathSync(repoRoot), fs.realpathSync(cwd));
  return { worktree: { path: worktreePath, branch, repoRoot }, baseSha, cwd: path.join(worktreePath, relative) };
}

export interface AgentRunDiff {
  cwd: string;
  baseSha: string | null;
  stat: string;
  patch: string | null;
  untracked: string[];
  truncated: boolean;
  note: string | null;
}

export async function ensureRunWorktree(spec: Pick<AgentRunSpec, "cwd" | "worktree">): Promise<Pick<AgentRunSpec, "cwd" | "worktree">> {
  const tree = spec.worktree;
  if (!tree) {
    if (!fs.existsSync(spec.cwd)) throw new Error("The previous checkout is missing. Restore the repository before resuming.");
    return { cwd: spec.cwd };
  }
  const relative = path.relative(tree.path, spec.cwd);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("The saved checkout is outside its worktree.");
  const pathError = worktreePathError(tree.repoRoot, tree.path);
  if (pathError) throw new Error(pathError);
  const listed = await runGitRepoAsync(tree.repoRoot, ["worktree", "list", "--porcelain"]);
  if (listed.status !== 0) throw new Error(listed.stderr.trim() || "Cannot inspect the saved worktree.");
  const { parseWorktreeList } = await import("../../../../../packages/shared/ui-lib/repos/worktree-parsers");
  const attached = parseWorktreeList(listed.stdout).find((item) => item.branch === tree.branch && fs.existsSync(item.path));
  if (attached) return { cwd: path.join(attached.path, relative), worktree: { ...tree, path: attached.path } };
  if (fs.existsSync(tree.path)) throw new Error("The saved worktree path is occupied by a different checkout.");
  const valid = await runGitRepoAsync(tree.repoRoot, ["check-ref-format", "--branch", tree.branch]);
  if (valid.status !== 0) throw new Error("The saved worktree branch is invalid.");
  fs.mkdirSync(path.dirname(tree.path), { recursive: true });
  const restored = await runGitRepoAsync(tree.repoRoot, ["worktree", "add", tree.path, tree.branch]);
  if (restored.status !== 0) throw new Error(restored.stderr.trim() || "Cannot restore the saved branch. No branch was overwritten.");
  return { cwd: path.join(tree.path, relative), worktree: tree };
}

/** Working tree against HEAD-at-dispatch, so commits the agent made are included. */
export async function agentRunDiff(spec: AgentRunSpec, includePatch: boolean): Promise<AgentRunDiff> {
  const cwd = spec.worktree?.path ?? spec.cwd;
  if (!spec.baseSha) {
    return {
      cwd,
      baseSha: null,
      stat: "",
      patch: null,
      untracked: [],
      truncated: false,
      note: "Not a git repository (or no commits) when dispatched, so there is no diff baseline.",
    };
  }
  const [stat, untracked, patch] = await Promise.all([
    runGitRepoAsync(cwd, ["diff", "--stat", spec.baseSha]),
    runGitRepoAsync(cwd, ["ls-files", "--others", "--exclude-standard"]),
    includePatch ? runGitRepoAsync(cwd, ["diff", spec.baseSha]) : Promise.resolve(null),
  ]);
  if (stat.status !== 0) throw new Error(stat.stderr.trim() || "git diff failed");
  const fullPatch = patch?.stdout ?? null;
  return {
    cwd,
    baseSha: spec.baseSha,
    stat: stat.stdout.trim(),
    patch: fullPatch === null ? null : clip(fullPatch, PATCH_MAX),
    untracked: untracked.stdout.split("\n").filter(Boolean),
    truncated: (fullPatch?.length ?? 0) > PATCH_MAX,
    note: spec.worktree
      ? null
      : "Shared checkout: this diff is against HEAD at dispatch, so it includes any other edits made there since.",
  };
}
