import { repoGitStatus, type RepoGitStatusResult } from "../../../../../../../../../packages/shared/actions/repos";
import fs from "node:fs";
import path from "node:path";
import { resolveGitCommonDir } from "../../../../../../lib/git/mutation-queue";
import { httpAction } from "../../../../../../lib/actions/http";
import { runGitRepoAsync } from "../../../../../../lib/git/repo-local";
import {
  buildContentBuckets,
  isDevhubRepoRoot,
  matchContentBucket,
} from "../../../../../../lib/content/sync-dirs";
import { fileStatusGlyph, isUnmergedFile, parsePorcelainStatus } from "../../../../../../../../../packages/shared/ui-lib/repos/git-parsers";
import { parseBranchHeader } from "../../../../../../lib/repos/git-overview";
import { withScannedRepo, type RepoParams } from "../_shared";

export async function GET(req: Request, { params }: RepoParams) {
  const { name } = await params;
  const resolved = withScannedRepo(name);
  if (!resolved.ok) return resolved.response;
  return httpAction(repoGitStatus, {
    input: () => ({ name }),
    context: () => ({ getStatus: () => readRepoStatus(resolved.repoRoot) }),
    response: (result) => result.ok
      ? Response.json(result.data)
      : Response.json({ error: result.error }, { status: 500 }),
  })(req);
}

/**
 * How many files each untracked directory holds. `git status` collapses an
 * untracked directory to one row, so a list of 80 rows could stage 34,000
 * files; the count makes the row say what it will really add. One extra
 * process, and only when there is a directory to count.
 */
async function countUntrackedDirFiles(repoRoot: string, dirs: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>(dirs.map((dir) => [dir, 0]));
  if (dirs.length === 0) return counts;
  const listed = await runGitRepoAsync(
    repoRoot,
    ["ls-files", "--others", "--exclude-standard", "-z", "--", ...dirs],
    { timeout: 5_000 },
  );
  // Too big or too slow to count: say nothing rather than a wrong number.
  if (listed.status !== 0) return new Map();
  // Longest first so a nested untracked directory is not credited to its parent.
  const ordered = [...dirs].sort((a, b) => b.length - a.length);
  for (const file of listed.stdout.split("\0")) {
    if (!file) continue;
    const dir = ordered.find((candidate) => file.startsWith(candidate));
    if (dir) counts.set(dir, (counts.get(dir) ?? 0) + 1);
  }
  return counts;
}

const REF_STAMP_PATHS = ["HEAD", "logs/HEAD", "FETCH_HEAD", "ORIG_HEAD", "packed-refs", "refs/heads", "refs/tags", "refs/remotes", "refs/stash"];

/**
 * Cheap "did history move?" signal. The working-tree watcher fires on every
 * saved file, and the client used to reload branches and the whole graph each
 * time; with this it reloads them only when a ref actually changed.
 */
function readRefsStamp(repoRoot: string): number {
  const gitDir = resolveGitCommonDir(repoRoot);
  let newest = 0;
  for (const relative of REF_STAMP_PATHS) {
    try {
      newest = Math.max(newest, Math.round(fs.statSync(path.join(gitDir, relative)).mtimeMs));
    } catch {
      // not every repo has every one of these
    }
  }
  return newest;
}

async function readRepoStatus(repoRoot: string): Promise<RepoGitStatusResult> {
  // `--branch` carries the branch, upstream and ahead/behind in the same
  // process that lists the files; this used to be three.
  const status = await runGitRepoAsync(repoRoot, ["status", "--porcelain=v1", "-z", "--branch"]);

  if (status.status !== 0) return { ok: false, error: status.stderr.trim() || status.stdout.trim() || "Status failed" };

  const [header = "", ...entries] = (status.stdout || "").split("\0");
  const tracking = parseBranchHeader(header);
  const parsed = parsePorcelainStatus(entries.join("\0"));
  const dirCounts = await countUntrackedDirFiles(
    repoRoot,
    parsed.filter((f) => f.untracked && f.path.endsWith("/")).map((f) => f.path),
  );
  const allFiles = parsed.map((f) => ({
    ...f,
    status: fileStatusGlyph(f),
    ...(dirCounts.has(f.path) ? { fileCount: dirCounts.get(f.path) } : {}),
  }));

  // In the DevHub repo itself, personal content (notes / tasks / docs /
  // diagrams…) syncs via the top-bar content-sync button — it is not a
  // workspace "change". Other repos keep every file.
  const contentBuckets = isDevhubRepoRoot(repoRoot) ? buildContentBuckets(repoRoot) : [];
  const files =
    contentBuckets.length > 0
      ? allFiles.filter((f) => !matchContentBucket(contentBuckets, f.path))
      : allFiles;
  const contentSyncCount = allFiles.length - files.length;
  const conflictCount = allFiles.filter(isUnmergedFile).length;

  return { ok: true, data: {
    currentBranch: tracking.branch ?? "HEAD",
    // A deleted upstream is still named in the header; treat it as none, as `@{u}` does.
    upstream: /\[gone\]\s*$/.test(header) ? null : tracking.upstream,
    ahead: tracking.ahead,
    behind: tracking.behind,
    refsStamp: readRefsStamp(repoRoot),
    files,
    staged: files.filter((f) => f.staged),
    unstaged: files.filter((f) => f.unstaged),
    untracked: files.filter((f) => f.untracked),
    conflictCount,
    contentSyncCount,
    clean: files.length === 0,
  } };
}
