import fs from "node:fs";
import path from "node:path";
import { execExternal } from "../exec-external";
import { parsePorcelainStatus, isUnmergedFile, isGitNoisePath } from "../../../../../packages/shared/ui-lib/repos/git-parsers";
import type { RepoGitOverviewPayload, RepoGitOverviewRepo } from "../../../../../packages/shared/repos/types";
import { getReposScanDir, listRepoNames } from "./index";
import { pMap } from "../p-limit";
import { runBackground } from "../../http/background";
import { onGitMutation } from "../git/mutation-listeners";
import { runGitRepoAsync } from "../git/repo-local";

const STATUS_TIMEOUT_MS = 8_000;
// Short, because git run outside DevHub (a terminal, an agent) cannot
// invalidate the cache; DevHub's own commands drop a repo's entry directly.
const OVERVIEW_TTL_MS = 20_000;
const SYNC_CONCURRENCY = 4;
const OVERVIEW_CONCURRENCY = 8;

interface CachedOverview {
  at: number;
  payload: RepoGitOverviewPayload;
}

let cached: CachedOverview | null = null;
/** Kept after `cached` expires or is invalidated, to answer with while a rescan runs. */
let lastPayload: RepoGitOverviewPayload | null = null;

/**
 * Per-repo snapshots, so one pathological clone cannot make every scan pay for
 * it. A repo whose status timed out is retried on a much longer interval.
 */
interface RepoCacheEntry {
  at: number;
  repo: RepoGitOverviewRepo;
  ttl: number;
}
const repoCache = new Map<string, RepoCacheEntry>();
const SLOW_REPO_TTL_MS = 5 * 60_000;

/**
 * A git command DevHub ran against a repo drops that repo's snapshot, so the
 * rail's counts follow a fetch, pull or checkout immediately instead of waiting
 * out the TTL — the rail said "5 behind" while the open repo said "10 to pull".
 */
onGitMutation((mutatedRoot) => {
  const root = path.resolve(mutatedRoot);
  for (const repoPath of repoCache.keys()) {
    if (root === repoPath || root.startsWith(repoPath + path.sep)) {
      repoCache.delete(repoPath);
      cached = null;
    }
  }
});

/**
 * The branch `origin/HEAD` points at, read from the ref files so the rail can
 * offer "switch to main" without a process per repo. Null when the clone has no
 * origin/HEAD and neither conventional name exists.
 */
function readDefaultBranch(repoPath: string): string | null {
  const gitDir = path.join(repoPath, ".git");
  try {
    const head = fs.readFileSync(path.join(gitDir, "refs/remotes/origin/HEAD"), "utf8");
    const match = /^ref:\s*refs\/remotes\/origin\/(.+)$/m.exec(head);
    if (match?.[1]) return match[1].trim();
  } catch {
    // no origin/HEAD — fall through to the conventional names
  }
  let packed = "";
  try {
    packed = fs.readFileSync(path.join(gitDir, "packed-refs"), "utf8");
  } catch {
    // no packed refs
  }
  for (const candidate of ["main", "master"]) {
    if (fs.existsSync(path.join(gitDir, "refs/heads", candidate)) || packed.includes(` refs/heads/${candidate}\n`)) {
      return candidate;
    }
  }
  return null;
}

/**
 * One `git status --branch` per repo is enough for the rail: it carries the
 * branch, the upstream and its ahead/behind, plus every changed path and its
 * unmerged state. The full /api/repos card scan runs three or more git
 * processes per repo and is not what this page needs.
 */
async function readOverviewRepo(name: string, repoPath: string): Promise<RepoGitOverviewRepo> {
  const fallback: RepoGitOverviewRepo = {
    name,
    path: repoPath,
    branch: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    dirtyCount: 0,
    conflictCount: 0,
    lastActivityMs: lastActivity(repoPath),
    error: true,
  };
  try {
    const { stdout } = await execExternal(
      "git",
      ["-C", repoPath, "status", "--porcelain=v1", "-z", "--branch"],
      { timeoutMs: STATUS_TIMEOUT_MS, label: "git:overview" },
    );
    const [header, ...entries] = stdout.split("\0");
    const tracking = parseBranchHeader(header ?? "");
    const files = parsePorcelainStatus(entries.join("\0")).filter((file) => !isGitNoisePath(file.path));
    return {
      name,
      path: repoPath,
      branch: tracking.branch,
      upstream: tracking.upstream,
      ahead: tracking.ahead,
      behind: tracking.behind,
      dirtyCount: files.length,
      conflictCount: files.filter(isUnmergedFile).length,
      lastActivityMs: lastActivity(repoPath),
      defaultBranch: readDefaultBranch(repoPath),
    };
  } catch {
    return fallback;
  }
}

interface BranchHeader {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
}

/** `## main...origin/main [ahead 1, behind 2]`, `## HEAD (no branch)`, `## No commits yet on x`. */
export function parseBranchHeader(header: string): BranchHeader {
  const empty: BranchHeader = { branch: null, upstream: null, ahead: 0, behind: 0 };
  const match = /^##\s+(.+)$/.exec(header.trim());
  if (!match) return empty;
  const [, rest] = match;
  if (!rest) return empty;
  if (rest.startsWith("HEAD (no branch)")) return empty;
  const body = rest.replace(/^No commits yet on\s+/, "");
  const tracking = /^(.*?)(?:\.\.\.(\S+))?(?:\s+\[(.+)\])?$/.exec(body);
  if (!tracking) return empty;
  const branch = tracking[1] || null;
  const upstream = tracking[2] ?? null;
  const flags = tracking[3] ?? "";
  const ahead = Number(/ahead (\d+)/.exec(flags)?.[1] ?? 0);
  const behind = Number(/behind (\d+)/.exec(flags)?.[1] ?? 0);
  return { branch, upstream, ahead, behind };
}

function lastActivity(repoPath: string): number {
  // The reflog's mtime is the cheapest honest "last touched" signal: it moves
  // on commit, checkout and pull but not on a plain edit.
  const candidates = [".git/logs/HEAD", ".git/HEAD", ".git"];
  let newest = 0;
  for (const relative of candidates) {
    try {
      const stat = fs.statSync(path.join(repoPath, relative));
      newest = Math.max(newest, Math.round(stat.mtimeMs));
    } catch {
      // missing candidate — try the next
    }
  }
  return newest;
}

function attentionScore(repo: RepoGitOverviewRepo): number {
  const conflicts = repo.conflictCount > 0 ? 1000 : 0;
  const dirty = repo.dirtyCount > 0 ? 100 : 0;
  const behind = repo.behind > 0 ? 10 : 0;
  const ahead = repo.ahead > 0 ? 1 : 0;
  return conflicts + dirty + behind + ahead;
}

let scanning: Promise<RepoGitOverviewPayload> | null = null;

async function scanOverview(refresh: boolean): Promise<RepoGitOverviewPayload> {
  const now = Date.now();
  const scanDir = getReposScanDir();
  const names = listRepoNames();
  for (const key of repoCache.keys()) {
    if (!names.some((name) => path.join(scanDir, name) === key)) repoCache.delete(key);
  }
  const repos = await pMap(names, OVERVIEW_CONCURRENCY, async (name) => {
    const repoPath = path.join(scanDir, name);
    const entry = repoCache.get(repoPath);
    if (!refresh && entry && now - entry.at < entry.ttl) return entry.repo;
    const repo = await readOverviewRepo(name, repoPath);
    repoCache.set(repoPath, {
      at: now,
      repo,
      ttl: repo.error ? SLOW_REPO_TTL_MS : OVERVIEW_TTL_MS,
    });
    return repo;
  });
  repos.sort((a, b) => attentionScore(b) - attentionScore(a) || b.lastActivityMs - a.lastActivityMs || a.name.localeCompare(b.name));
  const payload: RepoGitOverviewPayload = { scanDir, repos, scannedAt: new Date().toISOString() };
  lastPayload = payload;
  cached = { at: now, payload };
  return payload;
}

/** One scan at a time; callers that arrive mid-scan share it. */
function rescan(refresh: boolean): Promise<RepoGitOverviewPayload> {
  scanning ??= scanOverview(refresh).finally(() => { scanning = null; });
  return scanning;
}

/**
 * The rail's snapshot. Answers from memory whenever it has anything: a stale
 * snapshot goes out at once and a rescan runs behind it, so the rail never
 * waits on 44 `git status` calls. Only an explicit refresh (the rescan button,
 * pull-all) or the very first read waits for the scan.
 */
export async function readGitOverview(options: { refresh?: boolean } = {}): Promise<RepoGitOverviewPayload> {
  if (options.refresh) return withSync(await rescan(true));
  if (cached && Date.now() - cached.at < OVERVIEW_TTL_MS) return withSync(cached.payload);
  if (lastPayload) {
    void rescan(false).catch((error: unknown) => console.warn("[git] overview rescan failed", error));
    return withSync(lastPayload);
  }
  return withSync(await rescan(false));
}

/** Remote refs newer than this are left alone by a background fetch. */
const FETCH_FRESH_MS = 10 * 60_000;
const BACKGROUND_FETCH_CONCURRENCY = 2;
const fetchProgress = { running: false, done: 0, total: 0 };

function withSync(payload: RepoGitOverviewPayload): RepoGitOverviewPayload {
  return fetchProgress.running ? { ...payload, sync: { ...fetchProgress } } : payload;
}

function fetchedRecently(repoPath: string): boolean {
  try {
    return Date.now() - fs.statSync(path.join(repoPath, ".git", "FETCH_HEAD")).mtimeMs < FETCH_FRESH_MS;
  } catch {
    return false;
  }
}

function hasRemote(repoPath: string): boolean {
  try {
    return /^\[remote "/m.test(fs.readFileSync(path.join(repoPath, ".git", "config"), "utf8"));
  } catch {
    return false;
  }
}

/**
 * Fetch every clone's remotes without anyone waiting on it.
 *
 * As a request this held a connection open for the half minute 44 fetches
 * take, and at four at a time it starved the git calls the open repository
 * was making. Here it runs two at a time on the server, skips clones fetched
 * in the last ten minutes, and each finished fetch drops that repo's cached
 * snapshot, so the rail's counts move as it goes. One run at a time.
 */
export function startBackgroundFetchAll(options: { force?: boolean } = {}): { started: boolean } {
  if (fetchProgress.running) return { started: false };
  fetchProgress.running = true;
  fetchProgress.done = 0;
  fetchProgress.total = 0;
  runBackground("git fetch-all", async () => {
    try {
      const scanDir = getReposScanDir();
      const targets = listRepoNames()
        .map((name) => path.join(scanDir, name))
        .filter((repoPath) => hasRemote(repoPath) && (options.force || !fetchedRecently(repoPath)));
      fetchProgress.total = targets.length;
      await pMap(targets, BACKGROUND_FETCH_CONCURRENCY, async (repoPath) => {
        await runGitRepoAsync(repoPath, ["fetch", "--all", "--prune", "--quiet"], { timeout: 90_000 });
        fetchProgress.done += 1;
      });
    } finally {
      fetchProgress.running = false;
    }
  });
  return { started: true };
}

export type GitSyncAction = "fetch-all" | "pull-all";

export interface GitSyncRepoResult {
  name: string;
  outcome: "fetched" | "pulled" | "up-to-date" | "skipped" | "failed";
  /** Why a repo was skipped, or git's own words when it failed. */
  detail?: string;
}

function lastLine(text: string): string {
  return text.trim().split("\n").filter(Boolean).at(-1)?.slice(0, 240) ?? "";
}

/**
 * Fetch every clone, or fast-forward every clone that can take it.
 *
 * Pull is deliberately the timid kind: `--ff-only`, and only where the branch
 * has an upstream and nothing unpushed. A diverged branch or a detached HEAD
 * is a decision, not a chore, so it is reported and left alone.
 */
export async function syncAllRepos(action: GitSyncAction, only?: readonly string[]): Promise<{ results: GitSyncRepoResult[]; overview: RepoGitOverviewPayload }> {
  const before = await readGitOverview({ refresh: action === "pull-all" });
  const wanted = only?.length ? new Set(only) : null;
  const targets = before.repos.filter((repo) => !wanted || wanted.has(repo.name));
  const results = await pMap(targets, SYNC_CONCURRENCY, async (repo): Promise<GitSyncRepoResult> => {
    if (repo.error) return { name: repo.name, outcome: "skipped", detail: "git status failed" };
    if (action === "fetch-all") {
      const fetch = await runGitRepoAsync(repo.path, ["fetch", "--all", "--prune", "--quiet"], { timeout: 90_000 });
      return fetch.status === 0
        ? { name: repo.name, outcome: "fetched" }
        : { name: repo.name, outcome: "failed", detail: lastLine(fetch.stderr) || "Fetch failed" };
    }
    if (!repo.upstream) return { name: repo.name, outcome: "skipped", detail: "no upstream" };
    if (repo.behind === 0) return { name: repo.name, outcome: "up-to-date" };
    if (repo.ahead > 0) return { name: repo.name, outcome: "skipped", detail: "diverged from upstream" };
    if (repo.conflictCount > 0) return { name: repo.name, outcome: "skipped", detail: "has conflicts" };
    const pull = await runGitRepoAsync(repo.path, ["pull", "--ff-only", "--autostash"], { timeout: 120_000 });
    return pull.status === 0
      ? { name: repo.name, outcome: "pulled", detail: `${repo.behind} commit${repo.behind === 1 ? "" : "s"}` }
      : { name: repo.name, outcome: "failed", detail: lastLine(pull.stderr) || "Pull failed" };
  });
  return { results, overview: await readGitOverview({ refresh: true }) };
}
