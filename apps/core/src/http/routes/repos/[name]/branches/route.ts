import { repoGitBranch, repoGitBranchInput, repoGitBranches, repoGitCommit, repoGitCommitInput, repoGitDashboardBranch, repoGitDashboardBranchInput, type RepoGitMutationResponse } from "../../../../../../../../packages/shared/actions/repos";
import { httpAction } from "../../../../../lib/actions/http";
import fs from "node:fs";
import path from "node:path";
import {
  readOriginRemoteUrl,
  readRemoteUrl,
  remoteWebUrl,
  resolveDefaultRemoteBranch,
  runGitRepoAsync,
  type GitRepoRunResult,
} from "../../../../../lib/git/repo-local";
import { detectUnmergedFiles } from "../../../../../lib/git/conflicts";
import { withRepoGitMutation } from "../../../../../lib/git/mutation-queue";
import { isSafeRemoteName, parseRemotes, remoteOfUpstream } from "../../../../../../../../packages/shared/ui-lib/repos/remote-parsers";
import { parsePorcelainStatus } from "../../../../../../../../packages/shared/ui-lib/repos/git-parsers";
import {
  formatIndexLockError,
  looksLikeIndexLockError,
  prepareGitIndexWrite,
} from "../../../../../lib/git/index-lock";
import { detectGitHookFailure, type GitHookPhase } from "../../../../../../../../packages/shared/git/hook-failure";
import { withPersistedLog } from "../../../../../lib/git/hook-failure-persist";
import { resolveScannedRepo } from "../../../../../lib/repos/scanned-repo";
import type { CheckoutConflictPayload } from "../../../../../../../../packages/shared/repos/types";
import { looksLikeStashConflict, stashConflictResponse } from "../git/_shared";
import {
  isSafeBranchName,
  parseChangedFiles,
  parseLeftRightCount,
  parseUnpushedCommits,
  parseUpstreamTrack,
} from "./parsers";


/** Progress reporter for streamed network ops: raw git stderr lines, throttled. */
interface GitOpStream {
  emit: (line: string) => void;
  signal?: AbortSignal;
  onStderr?: (chunk: Buffer) => void;
}

function makeProgress(emit: (line: string) => void): (chunk: Buffer) => void {
  let last = "";
  return (chunk: Buffer) => {
    for (const raw of chunk.toString("utf8").split(/[\r\n]+/)) {
      // eslint-disable-next-line no-control-regex -- strip ANSI color codes from git progress
      const line = raw.replace(/\x1b\[[0-9;]*m/g, "").trim();
      if (!line || line === last) continue;
      last = line;
      emit(line.slice(0, 200));
    }
  };
}

const STREAMABLE_ACTIONS = new Set([
  "push",
  "pull",
  "pull-rebase",
  "pull-merge",
  "fetch",
  "force-push-with-lease",
]);

function indexLockResponse(repoRoot: string, gitError?: string): Response {
  return Response.json(
    { error: formatIndexLockError(repoRoot, gitError), code: "index_lock" as const },
    { status: 409 },
  );
}

type Params = { params: Promise<{ name: string }> };

interface BranchActionBody {
  action?: string;
  branch?: string;
  newBranch?: string;
  message?: string;
  force?: boolean;
  amend?: boolean;
  commit?: string;
  mode?: "soft" | "mixed" | "hard";
  checkout?: boolean;
  remote?: string;
  strategy?: "stash" | "merge";
  /** fetch only: skip when the last fetch is recent. */
  ifStale?: boolean;
}

function mutationResponse(result: { kind: "preview"; message: string } | { kind: "executed"; response: RepoGitMutationResponse }): Response {
  return result.kind === "executed"
    ? Response.json(result.response.body, { status: result.response.status })
    : Response.json({ error: result.message }, { status: 400 });
}

function looksLikeCheckoutConflict(stderr: string, stdout: string): boolean {
  const text = `${stderr}\n${stdout}`;
  return /local changes[\s\S]*would be overwritten|would be overwritten by checkout|untracked working tree files[\s\S]*would be overwritten/i.test(text);
}

async function resolveUpstream(repoRoot: string): Promise<string | null> {
  const upstream = await runGitRepoAsync(repoRoot, [
    "rev-parse",
    "--abbrev-ref",
    "--symbolic-full-name",
    "@{u}",
  ]);
  const ref = upstream.stdout.trim();
  return upstream.status === 0 && ref ? ref : null;
}


function unpushedLogArgs(upstream: string | null): string[] {
  return upstream ? [`${upstream}..HEAD`] : ["HEAD", "--not", "--remotes"];
}

/**
 * Timestamped `devhub/backup-*` ref, taken before anything that rewrites the
 * branch pointer. Cheaper to reason about than reflog archaeology.
 */
function devhubBackupBranchName(): string {
  return `devhub/backup-${new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "")
    .replace("T", "-")}`;
}

function invalidBranch(): Response {
  return Response.json({ error: "Invalid branch name" }, { status: 400 });
}

async function currentBranchName(repoRoot: string): Promise<string | null> {
  const head = await runGitRepoAsync(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const branch = head.stdout.trim();
  return head.status === 0 && branch && branch !== "HEAD" ? branch : null;
}

/**
 * Turn git's push diagnostics into something actionable.
 *
 * The raw "fatal: The current branch X has no upstream branch" is accurate and
 * useless — DevHub now sets the upstream itself, so if the user still sees a
 * push error it should say what *they* have to do about it.
 */
function pushFailureMessage(stderr: string, stdout: string): string {
  const text = `${stderr}\n${stdout}`.trim();
  if (/no upstream branch|has no upstream/i.test(text)) {
    return "No upstream branch and DevHub could not create one — check that this repo has an `origin` remote.";
  }
  if (/non-fast-forward|fetch first|rejected.*behind/i.test(text)) {
    return "Push rejected: upstream has commits you don't have. Pull (or sync) first, then push.";
  }
  if (/authentication|could not read|permission denied|403/i.test(text)) {
    return "Push rejected by the remote (auth). Run `gh auth login`, or check your credentials for this remote.";
  }
  if (/timed out after/i.test(text)) return text;
  return text || "Push failed";
}

/**
 * Push a branch, creating the upstream when it has none.
 *
 * Bare `git push` fatals on a branch that has never been pushed, which is
 * exactly the branch you most want to push. `sync-main` had always handled
 * this; the standalone push button had not, so the header Push button on a
 * fresh branch could only ever fail.
 */
async function pushBranch(
  repoRoot: string,
  branch: string | null,
  hasUpstream: boolean,
  remote?: string,
  op?: GitOpStream,
): Promise<GitRepoRunResult> {
  // `origin` remains the default, but it is now a default rather than an
  // assumption: on a fork-based workflow the branch belongs on your fork, and
  // hardcoding origin either pushed to the wrong place or failed outright.
  const target = remote && isSafeRemoteName(remote) ? remote : "origin";
  const args =
    hasUpstream && !remote
      ? ["push"]
      : branch
        ? ["push", "--set-upstream", target, branch]
        : ["push"];
  return runGitRepoAsync(repoRoot, args, { timeout: 300_000, onStderr: op?.onStderr, signal: op?.signal });
}

function hookFailureResponse(
  repoRoot: string,
  stdout: string,
  stderr: string,
  phase: GitHookPhase,
): Response | null {
  const detected = detectGitHookFailure(stdout, stderr, phase);
  if (!detected) return null;
  const payload = withPersistedLog(repoRoot, detected);
  return Response.json(
    {
      ...payload,
      error: payload.summary ?? `${payload.hook ?? "Git hook"} failed`,
    },
    { status: 422 },
  );
}

function pullFailureMessage(stderr: string, stdout: string): string {
  const text = `${stderr}\n${stdout}`.trim();
  if (/no tracking information|no upstream/i.test(text)) {
    return "No upstream branch — set upstream or push with -u first.";
  }
  if (/not possible to fast-forward|diverged/i.test(text)) {
    return "Branch has diverged from upstream — fetch, then merge or rebase (fast-forward pull won't work).";
  }
  if (/your local changes|would be overwritten/i.test(text)) {
    return "Local changes would be overwritten by pull — stash or commit first.";
  }
  return text || "Pull failed";
}

/**
 * Name what is blocking a pull.
 *
 * "Local changes would be overwritten" is baffling beside a clean working
 * tree, and that is exactly what happens when the changed files are flagged
 * skip-worktree or assume-unchanged: status hides them, `--autostash` skips
 * them, and the merge still refuses to write over them.
 */
/** Files git names as blocking a merge that carry a skip-worktree or assume-unchanged flag. */
async function hiddenPullBlockers(repoRoot: string, stderr: string, stdout: string): Promise<string[]> {
  const text = `${stderr}\n${stdout}`;
  if (!/would be overwritten/i.test(text)) return [];
  const files = text.split("\n").filter((line) => line.startsWith("\t")).map((line) => line.trim()).filter(Boolean);
  if (files.length === 0) return [];
  const flags = await runGitRepoAsync(repoRoot, ["ls-files", "-v", "-z", "--", ...files.slice(0, 500)]);
  if (flags.status !== 0) return [];
  const hidden = flags.stdout.split("\0").filter((row) => /^(S|[a-z]) /.test(row)).map((row) => row.slice(2));
  // Only when the hidden files are the whole problem; visible changes are the user's call.
  return hidden.length === files.length ? hidden : [];
}

async function pullFailureDetail(repoRoot: string, stderr: string, stdout: string): Promise<string> {
  const message = pullFailureMessage(stderr, stdout);
  const text = `${stderr}\n${stdout}`;
  if (!/would be overwritten/i.test(text)) return message;
  const files = text
    .split("\n")
    .filter((line) => line.startsWith("\t"))
    .map((line) => line.trim())
    .filter(Boolean);
  if (files.length === 0) return message;
  const flags = await runGitRepoAsync(repoRoot, ["ls-files", "-v", "-z", "--", ...files.slice(0, 200)]);
  // `S` is skip-worktree, a lowercase tag is assume-unchanged.
  const hidden = flags.status === 0
    ? flags.stdout.split("\0").filter((row) => /^(S|[a-z]) /.test(row)).map((row) => row.slice(2))
    : [];
  const shown = (hidden.length > 0 ? hidden : files).slice(0, 5).join(", ");
  const more = (hidden.length > 0 ? hidden : files).length > 5 ? "…" : "";
  if (hidden.length > 0) {
    return `Pull blocked by ${hidden.length} file${hidden.length === 1 ? "" : "s"} hidden from status (skip-worktree): ${shown}${more}. ` +
      "Run `git update-index --no-skip-worktree <file>` on them, then stash or discard the changes and pull again.";
  }
  return `Pull blocked by local changes in ${shown}${more}. Stash or commit them first.`;
}

export async function GET(req: Request, routeParams: Params) {
  const { name } = await routeParams.params;
  return httpAction(repoGitBranches, {
    input: () => ({ name }),
    context: () => ({ listBranches: async () => {
      const result = await readRepoBranches(req, routeParams);
      return { status: result.status, body: await result.json() };
    } }),
    response: (result) => Response.json(result.body, { status: result.status }),
  })(req);
}

async function readRepoBranches(_req: Request, { params }: Params) {
  const { name } = await params;
  const rp = resolveScannedRepo(name);
  if (!rp) {
    return Response.json({ error: "Unknown repo" }, { status: 404 });
  }

  const [branchResult, remoteBranchResult, stashResult, statusResult, upstream, mainBranch, tagsResult, worktreeResult, currentResult] =
    await Promise.all([
    // NUL-separated so branch metadata survives names with odd characters, and
    // so the context menu can tell "has an upstream" from "never pushed"
    // without a round trip per branch. committerdate powers zombie dimming.
    runGitRepoAsync(rp, [
      "branch",
      "--list",
      "--format=%(refname:short)%00%(upstream:short)%00%(objectname:short)%00%(upstream:track)%00%(committerdate:unix)",
    ]),
    runGitRepoAsync(rp, [
      "branch",
      "--remotes",
      "--format=%(refname:short)%00%(objectname:short)",
    ]),
    runGitRepoAsync(rp, ["stash", "list"]),
    runGitRepoAsync(rp, ["status", "--porcelain"], { env: { GIT_OPTIONAL_LOCKS: "0" } }),
    resolveUpstream(rp),
    resolveDefaultRemoteBranch(rp),
    // Newest first, capped — the rail shows recent tags, not the full tag dump.
    runGitRepoAsync(rp, ["tag", "--list", "--sort=-creatordate", "--format=%(refname:short)"]),
    // Which branches are checked out in linked worktrees — checking those out
    // here is refused by git until the other worktree moves off them.
    runGitRepoAsync(rp, ["worktree", "list", "--porcelain"]),
    runGitRepoAsync(rp, ["rev-parse", "--abbrev-ref", "HEAD"]),
    ]);
  const [unpushedResult, aheadBehindResult, mainAheadBehindResult] = await Promise.all([
    runGitRepoAsync(rp, [
      "log",
      ...unpushedLogArgs(upstream),
      "--format=%x1e%H%x00%h%x00%s",
      "--name-only",
    ]),
    upstream
      ? runGitRepoAsync(rp, ["rev-list", "--left-right", "--count", `${upstream}...HEAD`])
      : Promise.resolve({ status: 1, stdout: "", stderr: "" }),
    mainBranch
      ? runGitRepoAsync(rp, ["rev-list", "--left-right", "--count", `${mainBranch}...HEAD`])
      : Promise.resolve({ status: 1, stdout: "", stderr: "" }),
  ]);

  // Needed to resolve which remote the current branch's web links belong to.
  const remotesResult = await runGitRepoAsync(rp, ["remote", "-v"]);

  const branches = (branchResult.stdout || "")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name = "", branchUpstream = "", shortHash = "", trackRaw = "", dateRaw = ""] =
        line.split("\0");
      return {
        name: name.trim(),
        upstream: branchUpstream.trim() || null,
        shortHash,
        track: parseUpstreamTrack(trackRaw),
        lastCommitUnix: Number(dateRaw) > 0 ? Number(dateRaw) : undefined,
      };
    })
    .filter((b) => b.name);

  /**
   * Branch → worktree path for every branch checked out somewhere other than
   * this checkout. Git refuses a second checkout of those, so the rail can
   * warn before the attempt instead of after.
   */
  const worktreeElsewhere = new Map<string, string>();
  {
    let currentPath = "";
    const rpReal = path.resolve(rp);
    for (const line of (worktreeResult.stdout || "").split("\n")) {
      if (line.startsWith("worktree ")) {
        currentPath = line.slice("worktree ".length).trim();
        continue;
      }
      if (line.startsWith("branch refs/heads/") && path.resolve(currentPath) !== rpReal) {
        worktreeElsewhere.set(line.slice("branch refs/heads/".length).trim(), currentPath);
      }
    }
  }

  const currentBranch = (currentResult.stdout || "").trim() || "HEAD";

  const stashCount = (stashResult.stdout || "").trim()
    ? (stashResult.stdout.trim().split("\n").filter(Boolean).length)
    : 0;

  const hasChanges = (statusResult.stdout || "").trim().length > 0;

  const branchList = branches.map((b) => {
    const staleDays =
      b.lastCommitUnix !== undefined
        ? Math.floor((Date.now() / 1000 - b.lastCommitUnix) / 86_400)
        : undefined;
    return {
      name: b.name,
      current: b.name === currentBranch,
      remote: b.upstream,
      upstream: b.upstream,
      shortHash: b.shortHash,
      ahead: b.upstream ? b.track.ahead : undefined,
      behind: b.upstream ? b.track.behind : undefined,
      upstreamGone: b.upstream && b.track.gone ? true : undefined,
      pushedElsewhereRef: undefined as string | undefined,
      /** Checked out in another linked worktree — checkout here will be refused. */
      worktreePath: worktreeElsewhere.get(b.name),
      /** Days since the last commit; the rail dims zombies (30+). */
      staleDays: staleDays !== undefined && staleDays >= 30 ? staleDays : undefined,
    };
  });

  /**
   * An ahead-count can be a lie: rebased/rebranched work often leaves old
   * local branches whose commits all live on some OTHER remote branch, yet
   * the stale upstream pointer still says "[ahead 2]". For every branch that
   * claims ahead-commits, ask git how many are reachable from NO remote ref —
   * zero means nothing to push, and the containing remote ref names where the
   * work actually landed. Only runs for the few diverged branches.
   */
  for (const b of branchList) {
    if (!b.ahead || !b.upstream) continue;
    const orphaned = await runGitRepoAsync(rp, [
      "rev-list",
      "--count",
      b.name,
      "--not",
      "--glob=refs/remotes",
    ]);
    const n = Number((orphaned.stdout || "").trim());
    if (orphaned.status !== 0 || !Number.isFinite(n) || n > 0) continue;
    const container = await runGitRepoAsync(rp, ["branch", "-r", "--contains", b.shortHash]);
    if (container.status !== 0) continue;
    const ref = (container.stdout || "")
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l && !l.includes("HEAD"));
    if (ref) b.pushedElsewhereRef = ref;
  }
  const remoteBranches = (remoteBranchResult.stdout || "")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name = "", shortHash = ""] = line.split("\0");
      const slash = name.indexOf("/");
      if (slash < 1) return null;
      const remote = name.slice(0, slash);
      const localName = name.slice(slash + 1);
      if (!localName || localName === "HEAD") return null;
      return {
        name,
        remote,
        localName,
        shortHash,
        trackedLocalName: branches.find((branch) => branch.upstream === name)?.name ?? null,
      };
    })
    .filter((branch): branch is NonNullable<typeof branch> => branch !== null);

  let ahead = 0;
  let behind = 0;
  let unpushedCommits = parseUnpushedCommits(unpushedResult.stdout || "");
  const currentUpstreamGone = branchList.some((b) => b.current && b.upstreamGone);
  if (currentUpstreamGone) {
    // The remote branch was deleted. Counting HEAD --not --remotes makes
    // those commits look unpushed, which is how a merged PR reads as 5 unpushed.
    ahead = 0;
    unpushedCommits = [];
  } else if (upstream && aheadBehindResult.status === 0) {
    // left = commits on upstream not in HEAD (behind); right = commits on HEAD not in upstream (ahead)
    const counts = parseLeftRightCount(aheadBehindResult.stdout || "");
    behind = counts.left;
    ahead = counts.right;
  } else if (!upstream) {
    ahead = unpushedCommits.length;
  }
  const mainCounts = mainAheadBehindResult.status === 0 ? parseLeftRightCount(mainAheadBehindResult.stdout) : { left: 0, right: 0 };

  return Response.json({
    branches: branchList,
    remoteBranches,
    currentBranch,
    upstream,
    ahead,
    behind,
    stashCount,
    hasChanges,
    changedFiles: parseChangedFiles(statusResult.stdout || ""),
    unpushedCommits,
    mainBranch,
    aheadMain: mainCounts.right,
    behindMain: mainCounts.left,
    // Follows the branch's own upstream rather than always origin: on a fork
    // workflow the code is on the fork, and an origin-shaped link 404s.
    remoteWebUrl: remoteWebUrl(
      readRemoteUrl(rp, remoteOfUpstream(upstream, parseRemotes(remotesResult.stdout || "")) ?? "origin") ??
        readOriginRemoteUrl(rp),
    ),
    remotes: parseRemotes(remotesResult.stdout || ""),
    tags: (tagsResult.stdout || "")
      .split("\n")
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 30),
    /**
     * When the repo last fetched. Ahead/behind arrows compare against the
     * last-known remote state, so a day-old fetch makes ↑2 read as "push
     * pending" when the truth has since moved on. Surfacing the age lets the
     * UI say so.
     */
    lastFetchAt: await (async () => {
      const fetchHead = await runGitRepoAsync(rp, ["rev-parse", "--git-path", "FETCH_HEAD"]);
      if (fetchHead.status !== 0) return null;
      try {
        const stat = await fs.promises.stat(path.resolve(rp, fetchHead.stdout.trim()));
        return stat.mtime.toISOString();
      } catch {
        return null;
      }
    })(),
  });
}

export async function POST(req: Request, { params }: Params) {
  const { name } = await params;
  const rp = resolveScannedRepo(name);
  if (!rp) {
    return Response.json({ error: "Unknown repo" }, { status: 404 });
  }

  const body = await req.json().catch(() => ({})) as BranchActionBody;
  const wantsStream = STREAMABLE_ACTIONS.has(String(body?.action ?? ""))
    && (req.headers.get("accept") ?? "").includes("application/x-ndjson");
  if (wantsStream) {
    return streamBranchAction(rp, body, req);
  }
  if (body && typeof body === "object") {
    const keys = Object.keys(body);
    const branchInput = { name, action: body.action, branch: body.branch, confirm: true };
    const commitInput = { name, message: body.message, amend: body.amend, confirm: true };
    const executeMutation = async () => {
      const response = await withRepoGitMutation(rp, () => applyBranchAction(rp, body));
      return { status: response.status, body: await response.json() };
    };
    if (keys.every((key) => key === "action" || key === "branch") && repoGitBranchInput.safeParse(branchInput).success) {
      return httpAction(repoGitBranch, {
        input: () => branchInput,
        context: () => ({ branch: executeMutation }),
        response: mutationResponse,
      })(req);
    }
    if (body.action === "commit" && keys.every((key) => key === "action" || key === "message" || key === "amend") && repoGitCommitInput.safeParse(commitInput).success) {
      return httpAction(repoGitCommit, {
        input: () => commitInput,
        context: () => ({ commit: executeMutation }),
        response: mutationResponse,
      })(req);
    }
    const dashboardInput = { name, body };
    if (repoGitDashboardBranchInput.safeParse(dashboardInput).success) {
      return httpAction(repoGitDashboardBranch, {
        input: () => dashboardInput,
        context: () => ({ mutate: executeMutation }),
        response: ({ status, body: responseBody }) => Response.json(responseBody, { status }),
      })(req);
    }
  }
  return withRepoGitMutation(rp, () => applyBranchAction(rp, body));
}

async function applyBranchAction(rp: string, body: BranchActionBody, op?: GitOpStream) {
  switch (body.action) {
    case "checkout":
    case "checkout-remote": {
      if (!body.branch || typeof body.branch !== "string") {
        return Response.json({ error: "Missing branch name" }, { status: 400 });
      }
      const remoteCheckout = body.action === "checkout-remote";
      if (!isSafeBranchName(body.branch)) return invalidBranch();
      if (remoteCheckout) {
        if (!isSafeBranchName(body.newBranch)) return invalidBranch();
        const exists = await runGitRepoAsync(rp, [
          "show-ref",
          "--verify",
          "--quiet",
          `refs/remotes/${body.branch}`,
        ]);
        if (exists.status !== 0) {
          return Response.json(
            { error: `Remote branch ${body.branch} no longer exists. Fetch and try again.` },
            { status: 404 },
          );
        }
      }
      const checkoutName = remoteCheckout ? body.newBranch! : body.branch;
      const unmerged = await detectUnmergedFiles(rp);
      if (unmerged.length > 0) {
        return Response.json(
          {
            error:
              `Cannot switch branches: ${unmerged.length} unmerged path${unmerged.length === 1 ? "" : "s"}. ` +
              "Resolve conflicts in the Conflicts tab (or abort the conflicted merge/stash) first.",
            conflictFiles: unmerged.map((f) => f.path),
          },
          { status: 409 },
        );
      }
      let stashed = false;

      if (body.strategy === "stash") {
        const prep = prepareGitIndexWrite(rp);
        if (!prep.ok) return indexLockResponse(rp, prep.error);

        // `stash push` on a clean tree exits 0 without creating anything, so
        // "it succeeded" is not "we stashed". Compare the stash tip instead —
        // otherwise the pop below would apply someone's older, unrelated stash.
        const stashTipBefore = await runGitRepoAsync(rp, ["rev-parse", "-q", "--verify", "refs/stash"]);
        const stash = await runGitRepoAsync(rp, [
          "stash",
          "push",
          "--include-untracked",
          "-m",
          `DevHub auto-stash before switching to ${checkoutName}`,
        ]);
        if (stash.status !== 0) {
          const gitError = stash.stderr.trim() || stash.stdout.trim() || "Stash failed";
          if (looksLikeIndexLockError(stash.stderr, stash.stdout)) {
            return indexLockResponse(rp, gitError);
          }
          return Response.json({ error: gitError }, { status: 500 });
        }
        const stashTipAfter = await runGitRepoAsync(rp, ["rev-parse", "-q", "--verify", "refs/stash"]);
        stashed = stashTipAfter.status === 0 && stashTipAfter.stdout.trim() !== stashTipBefore.stdout.trim();
      }

      if (body.strategy === "merge") {
        const prep = prepareGitIndexWrite(rp);
        if (!prep.ok) return indexLockResponse(rp, prep.error);
      }

      const checkoutArgs = remoteCheckout
        ? ["checkout", ...(body.strategy === "merge" ? ["-m"] : []), "--track", "-b", checkoutName, body.branch]
        : ["checkout", ...(body.strategy === "merge" ? ["-m"] : []), body.branch];
      const out = await runGitRepoAsync(
        rp,
        checkoutArgs,
      );
      if (out.status !== 0) {
        // Auto-stash already ran — pop it so a failed checkout doesn't leave
        // a clean tree and a hidden stash the user never asked for.
        if (stashed) {
          await runGitRepoAsync(rp, ["stash", "pop", "--index", "stash@{0}"]);
        }
        const conflictFiles = await detectUnmergedFiles(rp);
        if (body.strategy === "merge" && conflictFiles.length > 0) {
          return stashConflictResponse("checkout", rp, out.stderr.trim() || out.stdout.trim(), {
            branch: checkoutName,
            switched: true,
            stashed: false,
          });
        }
        if (!body.strategy && looksLikeCheckoutConflict(out.stderr, out.stdout)) {
          const text = `${out.stderr}\n${out.stdout}`;
          const payload: CheckoutConflictPayload = {
            code: "checkout_would_conflict",
            branch: checkoutName,
            error: out.stderr.trim() || out.stdout.trim() || "Local changes block checkout",
            canMerge: !/untracked working tree files[\s\S]*would be overwritten/i.test(text),
          };
          return Response.json(payload, { status: 409 });
        }
        return Response.json(
          {
            error: out.stderr.trim() || out.stdout.trim() || "Checkout failed",
            stashed,
          },
          { status: 500 },
        );
      }

      if (body.strategy === "merge" && (await detectUnmergedFiles(rp)).length > 0) {
        return stashConflictResponse("checkout", rp, "Switched branches with local merge conflicts", {
          branch: checkoutName,
          switched: true,
          stashed: false,
        });
      }

      if (stashed) {
        // --index brings staged files back staged; plain pop would hand every
        // change back unstaged. It refuses when the index can't be restored
        // cleanly (and leaves the stash alone), so fall back to a plain pop then.
        let pop = await runGitRepoAsync(rp, ["stash", "pop", "--index", "stash@{0}"]);
        if (pop.status !== 0 && (await detectUnmergedFiles(rp)).length === 0) {
          pop = await runGitRepoAsync(rp, ["stash", "pop", "stash@{0}"]);
        }
        if (pop.status !== 0) {
          const gitError =
            pop.stderr.trim() || pop.stdout.trim() || "Switched branch, but stash apply failed";
          const conflictFiles = await detectUnmergedFiles(rp);
          if (conflictFiles.length > 0 || looksLikeStashConflict(pop.stderr, pop.stdout)) {
            return stashConflictResponse("checkout", rp, gitError, {
              branch: checkoutName,
              switched: true,
            });
          }
          return Response.json({ error: gitError }, { status: 500 });
        }
      }

      return Response.json({ ok: true, stashed, branch: checkoutName });
    }

    case "stash-save": {
      const prep = prepareGitIndexWrite(rp);
      if (!prep.ok) return indexLockResponse(rp, prep.error);

      const args = ["stash", "push", "--include-untracked"];
      if (body.message?.trim()) args.push("-m", body.message.trim());
      const out = await runGitRepoAsync(rp, args);
      if (out.status !== 0) {
        const gitError = out.stderr.trim() || out.stdout.trim() || "Stash failed";
        if (looksLikeIndexLockError(out.stderr, out.stdout)) {
          return indexLockResponse(rp, gitError);
        }
        return Response.json({ error: gitError }, { status: 500 });
      }
      return Response.json({ ok: true });
    }

    case "stash-apply": {
      const out = await runGitRepoAsync(rp, ["stash", "apply"]);
      if (out.status !== 0) {
        const gitError = out.stderr.trim() || out.stdout.trim() || "Stash apply failed";
        const conflictFiles = await detectUnmergedFiles(rp);
        if (conflictFiles.length > 0 || looksLikeStashConflict(out.stderr, out.stdout)) {
          return stashConflictResponse("stash-apply", rp, gitError, { switched: false });
        }
        return Response.json({ error: gitError }, { status: 500 });
      }
      return Response.json({ ok: true });
    }

    case "discard": {
      const reset = await runGitRepoAsync(rp, ["reset", "--hard", "HEAD"]);
      if (reset.status !== 0) {
        return Response.json(
          { error: reset.stderr.trim() || reset.stdout.trim() || "Reset failed" },
          { status: 500 },
        );
      }
      const clean = await runGitRepoAsync(rp, ["clean", "-fd"]);
      if (clean.status !== 0) {
        return Response.json(
          { error: clean.stderr.trim() || clean.stdout.trim() || "Clean failed" },
          { status: 500 },
        );
      }
      return Response.json({ ok: true });
    }

    case "commit": {
      if (!body.message || typeof body.message !== "string") {
        return Response.json({ error: "Missing commit message" }, { status: 400 });
      }
      const staged = await runGitRepoAsync(rp, ["diff", "--cached", "--name-only"]);
      if (staged.status !== 0) {
        return Response.json(
          {
            error:
              staged.stderr.trim() || staged.stdout.trim() || "Could not inspect staged changes",
          },
          { status: 500 },
        );
      }
      if ((staged.stdout || "").trim().length === 0 && !body.amend) {
        return Response.json(
          { error: "Nothing is staged — stage the files you want to commit first." },
          { status: 400 },
        );
      }
      const commitArgs = body.amend
        ? ["commit", "--amend", "-m", body.message]
        : ["commit", "-m", body.message];
      if (body.amend) {
        const dirty = await runGitRepoAsync(rp, ["status", "--porcelain"]);
        // Amend only when working tree is clean or we have staged changes — refuse dirty unstaged-only amend.
        // Parse raw stdout — trimming it eats the first line's leading space
        // and hides an unstaged change on that row.
        const hasUnstaged = parsePorcelainStatus(dirty.stdout || "").some((f) => f.unstaged);
        const hasStaged = (staged.stdout || "").trim().length > 0;
        if (hasUnstaged && !hasStaged) {
          return Response.json(
            { error: "Working tree has unstaged changes — stage or discard before amend." },
            { status: 400 },
          );
        }
      }
      const prep = prepareGitIndexWrite(rp);
      if (!prep.ok) return indexLockResponse(rp, prep.error);

      // HEAD before the commit/amend — the client's one-click undo resets to it.
      let headBefore: string | null = null;
      if (!body.amend) {
        const before = await runGitRepoAsync(rp, ["rev-parse", "HEAD"]);
        headBefore = before.status === 0 ? (before.stdout || "").trim() || null : null;
      }

      const commit = await runGitRepoAsync(rp, commitArgs);
      if (commit.status !== 0) {
        const gitError = commit.stderr.trim() || commit.stdout.trim() || "Commit failed";
        if (looksLikeIndexLockError(commit.stderr, commit.stdout)) {
          return indexLockResponse(rp, gitError);
        }
        const phase: GitHookPhase = body.amend ? "amend" : "commit";
        const hookRes = hookFailureResponse(rp, commit.stdout, commit.stderr, phase);
        if (hookRes) return hookRes;
        return Response.json(
          { error: gitError },
          { status: 500 },
        );
      }
      return Response.json({ ok: true, amended: Boolean(body.amend), headBefore });
    }

    case "push": {
      const upstream = await resolveUpstream(rp);
      const branch = await currentBranchName(rp);
      if (!upstream && !branch) {
        return Response.json(
          { error: "Cannot push a detached HEAD — check out a branch first." },
          { status: 400 },
        );
      }
      const push = await pushBranch(rp, branch, Boolean(upstream), body.remote, op);
      if (push.status !== 0) {
        const hookRes = hookFailureResponse(rp, push.stdout, push.stderr, "push");
        if (hookRes) return hookRes;
        const detail = pushFailureMessage(push.stderr, push.stdout);
        const timedOut = /timed out after/i.test(detail);
        return Response.json({ error: detail }, { status: timedOut ? 504 : 500 });
      }
      const combined = `${push.stdout}\n${push.stderr}`;
      if (/everything up-to-date/i.test(combined)) {
        return Response.json({
          ok: true,
          alreadyUpToDate: true,
          message: "Already up to date — nothing to push.",
        });
      }
      return Response.json({
        ok: true,
        // Surfaced so the toast can say "Pushed and tracking origin/<branch>"
        // the first time a branch leaves this machine.
        setUpstream: !upstream && Boolean(branch),
        branch,
      });
    }

    case "force-push-with-lease": {
      const upstream = await resolveUpstream(rp);
      const branch = await currentBranchName(rp);
      if (!branch) {
        return Response.json(
          { error: "Cannot force-push a detached HEAD. Check out a branch first." },
          { status: 400 },
        );
      }
      if (!upstream) {
        return Response.json(
          { error: "This branch has no upstream. Push it normally first to create one." },
          { status: 400 },
        );
      }
      const [expected, remoteResult, mergeRefResult] = await Promise.all([
        runGitRepoAsync(rp, ["rev-parse", upstream]),
        runGitRepoAsync(rp, ["config", "--get", `branch.${branch}.remote`]),
        runGitRepoAsync(rp, ["config", "--get", `branch.${branch}.merge`]),
      ]);
      const expectedOid = expected.stdout.trim();
      const remote = remoteResult.stdout.trim();
      const remoteRef = mergeRefResult.stdout.trim();
      if (
        expected.status !== 0 ||
        !/^[0-9a-f]{40}$/i.test(expectedOid) ||
        remoteResult.status !== 0 ||
        !remote ||
        mergeRefResult.status !== 0 ||
        !remoteRef.startsWith("refs/heads/")
      ) {
        return Response.json(
          { error: "Could not read the upstream branch and reviewed remote revision. Fetch and try again." },
          { status: 400 },
        );
      }
      const push = await runGitRepoAsync(rp, [
        "push",
        `--force-with-lease=${remoteRef}:${expectedOid}`,
        remote,
        `HEAD:${remoteRef}`,
      ], {
        timeout: 300_000,
        onStderr: op?.onStderr,
        signal: op?.signal,
      });
      if (push.status !== 0) {
        const hookRes = hookFailureResponse(rp, push.stdout, push.stderr, "push");
        if (hookRes) return hookRes;
        const detail = `${push.stderr}\n${push.stdout}`.trim();
        const error = /stale info|force-with-lease/i.test(detail)
          ? "Force push rejected: the remote changed since your last fetch. Fetch and review it before trying again."
          : pushFailureMessage(push.stderr, push.stdout);
        return Response.json({ error }, { status: 500 });
      }
      return Response.json({ ok: true, branch, upstream });
    }

    case "set-upstream": {
      if (!isSafeBranchName(body.branch)) return invalidBranch();
      const remote =
        body.remote && isSafeRemoteName(body.remote) ? body.remote : "origin";
      const remoteRef = `${remote}/${body.branch}`;
      const exists = await runGitRepoAsync(rp, ["rev-parse", "--verify", "--quiet", remoteRef]);
      if (exists.status !== 0) {
        return Response.json(
          { error: `${remoteRef} does not exist — push the branch first (that sets the upstream).` },
          { status: 400 },
        );
      }
      const set = await runGitRepoAsync(rp, [
        "branch",
        `--set-upstream-to=${remoteRef}`,
        body.branch,
      ]);
      if (set.status !== 0) {
        return Response.json(
          { error: set.stderr.trim() || set.stdout.trim() || "Set upstream failed" },
          { status: 500 },
        );
      }
      return Response.json({ ok: true, branch: body.branch, upstream: remoteRef });
    }

    case "merge-branch": {
      // Merge another branch *into* the checked-out one — the "get their work"
      // half of the context menu. Conflicts route to the Conflicts tab rather
      // than aborting, because a merge conflict is normal work, not an error.
      if (!isSafeBranchName(body.branch)) return invalidBranch();
      const current = await currentBranchName(rp);
      if (!current) {
        return Response.json({ error: "Cannot merge into a detached HEAD." }, { status: 400 });
      }
      if (current === body.branch) {
        return Response.json(
          { error: "That branch is already checked out — nothing to merge." },
          { status: 400 },
        );
      }
      const dirty = await runGitRepoAsync(rp, ["status", "--porcelain"]);
      if ((dirty.stdout || "").trim().length > 0) {
        return Response.json(
          { error: "Working tree is dirty — commit or stash before merging." },
          { status: 400 },
        );
      }
      // HEAD before the merge — the client's one-click undo resets to it.
      const before = await runGitRepoAsync(rp, ["rev-parse", "HEAD"]);
      const headBefore = before.status === 0 ? (before.stdout || "").trim() || null : null;
      const merge = await runGitRepoAsync(rp, ["merge", "--no-edit", body.branch], {
        timeout: 120_000,
      });
      if (merge.status !== 0) {
        const error = merge.stderr.trim() || merge.stdout.trim() || `Merge ${body.branch} failed`;
        if ((await detectUnmergedFiles(rp)).length || looksLikeStashConflict(merge.stderr, merge.stdout)) {
          return stashConflictResponse("merge-branch", rp, error, {
            branch: current,
            switched: false,
            syncTarget: body.branch,
            stashed: false,
          });
        }
        await runGitRepoAsync(rp, ["merge", "--abort"]);
        return Response.json({ error }, { status: 500 });
      }
      const alreadyUpToDate = /already up to date/i.test(`${merge.stdout}\n${merge.stderr}`);
      return Response.json({
        ok: true,
        branch: body.branch,
        current,
        alreadyUpToDate,
        headBefore: alreadyUpToDate ? null : headBefore,
      });
    }

    case "rebase-branch": {
      // Replay the current branch on top of another. Rewrites local history,
      // so it refuses on a dirty tree and aborts cleanly on conflict — an
      // interactive conflicted rebase is not something a modal can babysit.
      if (!isSafeBranchName(body.branch)) return invalidBranch();
      const current = await currentBranchName(rp);
      if (!current) {
        return Response.json({ error: "Cannot rebase a detached HEAD." }, { status: 400 });
      }
      if (current === body.branch) {
        return Response.json({ error: "Cannot rebase a branch onto itself." }, { status: 400 });
      }
      const dirty = await runGitRepoAsync(rp, ["status", "--porcelain"]);
      if ((dirty.stdout || "").trim().length > 0) {
        return Response.json(
          { error: "Working tree is dirty — commit or stash before rebasing." },
          { status: 400 },
        );
      }
      const backupName = devhubBackupBranchName();
      const backup = await runGitRepoAsync(rp, ["branch", backupName, "HEAD"]);
      if (backup.status !== 0) {
        return Response.json(
          { error: backup.stderr.trim() || backup.stdout.trim() || "Could not create backup branch; rebase cancelled." },
          { status: 500 },
        );
      }
      const backupBranch = backupName;

      const rebase = await runGitRepoAsync(rp, ["rebase", body.branch], { timeout: 300_000 });
      if (rebase.status !== 0) {
        const error = rebase.stderr.trim() || rebase.stdout.trim() || "Rebase failed";
        await runGitRepoAsync(rp, ["rebase", "--abort"]);
        return Response.json(
          {
            error: `${error}\nRebase aborted — the branch is back where it started${
              backupBranch ? ` (backup: ${backupBranch})` : ""
            }.`,
            backupBranch,
          },
          { status: 500 },
        );
      }
      return Response.json({ ok: true, branch: body.branch, current, backupBranch });
    }

    case "branch-from": {
      // Create a branch at another branch's tip *without* switching to it.
      // Checking out would need the auto-stash dance, and "make me a branch
      // here" rarely means "and abandon what I'm doing".
      if (!isSafeBranchName(body.branch)) return invalidBranch();
      if (!isSafeBranchName(body.newBranch)) return invalidBranch();
      const create = await runGitRepoAsync(rp, ["branch", body.newBranch, body.branch]);
      if (create.status !== 0) {
        return Response.json(
          { error: create.stderr.trim() || create.stdout.trim() || "Create branch failed" },
          { status: 500 },
        );
      }
      if (body.checkout) {
        const checkout = await runGitRepoAsync(rp, ["checkout", body.newBranch]);
        if (checkout.status !== 0) {
          return Response.json(
            {
              error: `Created ${body.newBranch}, but checkout failed: ${
                checkout.stderr.trim() || checkout.stdout.trim()
              }`,
            },
            { status: 500 },
          );
        }
      }
      return Response.json({
        ok: true,
        branch: body.newBranch,
        from: body.branch,
        checkedOut: Boolean(body.checkout),
      });
    }

    case "rename-branch": {
      if (!isSafeBranchName(body.branch)) return invalidBranch();
      if (!isSafeBranchName(body.newBranch)) return invalidBranch();
      if (body.branch === body.newBranch) {
        return Response.json({ error: "That is already the branch name." }, { status: 400 });
      }
      const rename = await runGitRepoAsync(rp, ["branch", "-m", body.branch, body.newBranch]);
      if (rename.status !== 0) {
        return Response.json(
          { error: rename.stderr.trim() || rename.stdout.trim() || "Rename failed" },
          { status: 500 },
        );
      }
      return Response.json({ ok: true, branch: body.newBranch, from: body.branch });
    }

    case "reset-to-branch": {
      // "Reset current branch to here". Hard mode discards the working tree, so
      // it only runs on a clean tree and always leaves a backup branch behind.
      if (!isSafeBranchName(body.branch)) return invalidBranch();
      const mode = body.mode === "hard" ? "hard" : body.mode === "soft" ? "soft" : "mixed";
      const current = await currentBranchName(rp);
      if (!current) {
        return Response.json({ error: "Cannot reset a detached HEAD." }, { status: 400 });
      }
      if (current === body.branch) {
        return Response.json({ error: "Cannot reset a branch to itself." }, { status: 400 });
      }
      if (mode === "hard") {
        const dirty = await runGitRepoAsync(rp, ["status", "--porcelain"]);
        if ((dirty.stdout || "").trim().length > 0) {
          return Response.json(
            {
              error:
                "Working tree is dirty — a hard reset would delete those changes. Commit or stash first.",
            },
            { status: 400 },
          );
        }
      }
      const backupName = devhubBackupBranchName();
      const backup = await runGitRepoAsync(rp, ["branch", backupName, "HEAD"]);
      if (backup.status !== 0) {
        return Response.json(
          { error: backup.stderr.trim() || backup.stdout.trim() || "Could not create backup branch; reset cancelled." },
          { status: 500 },
        );
      }
      const backupBranch = backupName;

      const prep = prepareGitIndexWrite(rp);
      if (!prep.ok) return indexLockResponse(rp, prep.error);

      const reset = await runGitRepoAsync(rp, ["reset", `--${mode}`, body.branch]);
      if (reset.status !== 0) {
        return Response.json(
          {
            error: reset.stderr.trim() || reset.stdout.trim() || "Reset failed",
            backupBranch,
          },
          { status: 500 },
        );
      }
      return Response.json({ ok: true, branch: body.branch, current, mode, backupBranch });
    }

    case "fetch": {
      // Opening a repo asks for a fetch every time; one from the last few
      // minutes is as good, and skipping it keeps the open off the network.
      if (body.ifStale) {
        try {
          const age = Date.now() - fs.statSync(path.join(rp, ".git", "FETCH_HEAD")).mtimeMs;
          if (age < 10 * 60_000) return Response.json({ ok: true, skipped: true });
        } catch {
          // never fetched — fall through and fetch
        }
      }
      const fetch = await runGitRepoAsync(rp, ["fetch", "--all", "--prune"], { timeout: 120_000, onStderr: op?.onStderr, signal: op?.signal });
      if (fetch.status !== 0) {
        return Response.json(
          { error: fetch.stderr.trim() || fetch.stdout.trim() || "Fetch failed" },
          { status: 500 },
        );
      }
      return Response.json({ ok: true });
    }

    case "pull": {
      const upstream = await resolveUpstream(rp);
      if (!upstream) {
        return Response.json(
          { error: "No upstream branch — set upstream or push with -u first." },
          { status: 400 },
        );
      }
      // --autostash: a dirty tree used to fail with "local changes would be
      // overwritten"; Git now stashes, pulls and re-applies (as GitKraken does).
      let pull = await runGitRepoAsync(rp, ["pull", "--ff-only", "--autostash"], { timeout: 120_000, onStderr: op?.onStderr, signal: op?.signal });
      // Files flagged skip-worktree are invisible to status and to --autostash,
      // yet still block the merge: a "clean" repo that cannot pull. Stash just
      // those files (nothing is lost) and pull again.
      let hiddenStashed: string[] = [];
      if (pull.status !== 0) {
        const hidden = await hiddenPullBlockers(rp, pull.stderr, pull.stdout);
        if (hidden.length > 0) {
          const unflag = await runGitRepoAsync(rp, ["update-index", "--no-skip-worktree", "--no-assume-unchanged", "--", ...hidden]);
          const stash = unflag.status === 0
            ? await runGitRepoAsync(rp, ["stash", "push", "-m", "devhub: hidden local changes set aside before pull", "--", ...hidden])
            : unflag;
          if (stash.status === 0) {
            hiddenStashed = hidden;
            pull = await runGitRepoAsync(rp, ["pull", "--ff-only", "--autostash"], { timeout: 120_000, onStderr: op?.onStderr, signal: op?.signal });
          }
        }
      }
      const unmerged = await detectUnmergedFiles(rp);
      if (pull.status !== 0 || unmerged.length > 0) {
        // A re-apply that conflicts leaves markers and keeps the stash — the
        // same situation as any other stash conflict, so route it there.
        if (unmerged.length || looksLikeStashConflict(pull.stderr, pull.stdout)) {
          return stashConflictResponse("pull-merge", rp, pullFailureMessage(pull.stderr, pull.stdout), {
            switched: false,
            stashed: true,
          });
        }
        return Response.json(
          { error: await pullFailureDetail(rp, pull.stderr, pull.stdout) },
          { status: 500 },
        );
      }
      const msg = (pull.stdout || "").trim();
      return Response.json({
        ok: true,
        alreadyUpToDate: /already up to date/i.test(msg),
        message: hiddenStashed.length > 0
          ? `Pulled. ${hiddenStashed.length} file${hiddenStashed.length === 1 ? " was" : "s were"} hidden from status (skip-worktree) and blocking the pull; ${hiddenStashed.length === 1 ? "it is" : "they are"} in the newest stash.`
          : msg || undefined,
        hiddenStashed: hiddenStashed.length > 0 ? hiddenStashed : undefined,
      });
    }

    case "pull-rebase":
    case "pull-merge": {
      const upstream = await resolveUpstream(rp);
      if (!upstream) {
        return Response.json(
          { error: "No upstream branch — set upstream or push with -u first." },
          { status: 400 },
        );
      }
      // HEAD before the merge pull — the client's one-click undo resets to it.
      let headBefore: string | null = null;
      if (body.action === "pull-merge") {
        const before = await runGitRepoAsync(rp, ["rev-parse", "HEAD"]);
        headBefore = before.status === 0 ? (before.stdout || "").trim() || null : null;
      }
      const pull = await runGitRepoAsync(
        rp,
        body.action === "pull-rebase"
          ? ["pull", "--rebase", "--autostash"]
          : ["pull", "--no-rebase", "--autostash"],
        { timeout: 120_000, onStderr: op?.onStderr, signal: op?.signal },
      );
      const unmerged = await detectUnmergedFiles(rp);
      if (pull.status !== 0 || unmerged.length > 0) {
        const error = pullFailureMessage(pull.stderr, pull.stdout);
        if (unmerged.length || looksLikeStashConflict(pull.stderr, pull.stdout)) {
          return stashConflictResponse(
            body.action === "pull-merge" ? "pull-merge" : "pull-rebase",
            rp,
            error,
            { switched: false, stashed: false },
          );
        }
        if (body.action === "pull-rebase") {
          await runGitRepoAsync(rp, ["rebase", "--abort"]);
        }
        return Response.json({ error }, { status: 500 });
      }
      const rebaseMsg = (pull.stdout || "").trim();
      const upToDate = /already up to date/i.test(rebaseMsg);
      return Response.json({
        ok: true,
        alreadyUpToDate: upToDate,
        message: rebaseMsg || undefined,
        headBefore:
          body.action === "pull-merge" && !upToDate ? headBefore : null,
      });
    }

    case "prune-backup-branches": {
      const current = await currentBranchName(rp);
      const listed = await runGitRepoAsync(rp, [
        "for-each-ref",
        "--format=%(refname:short)%00%(committerdate:unix)",
        "refs/heads/devhub/backup-*",
      ]);
      if (listed.status !== 0) {
        return Response.json(
          { error: listed.stderr.trim() || listed.stdout.trim() || "Could not list backup branches" },
          { status: 500 },
        );
      }
      const backups: { name: string; timestamp: number }[] = [];
      for (const line of listed.stdout.split("\n")) {
        if (!line) continue;
        const nul = line.indexOf("\0");
        const name = nul === -1 ? line : line.slice(0, nul);
        const timestamp = nul === -1 ? 0 : Number(line.slice(nul + 1));
        if (!name.startsWith("devhub/backup-")) continue;
        backups.push({ name, timestamp: Number.isFinite(timestamp) ? timestamp : 0 });
      }
      backups.sort((a, b) => b.timestamp - a.timestamp);
      const cutoff = Math.floor(Date.now() / 1000) - 14 * 24 * 60 * 60;
      const newest = new Set(backups.slice(0, 10).map((b) => b.name));
      const deleted: string[] = [];
      for (const backup of backups) {
        if (backup.name === current) continue;
        if (newest.has(backup.name) || backup.timestamp >= cutoff) continue;
        if (!isSafeBranchName(backup.name)) continue;
        const del = await runGitRepoAsync(rp, ["branch", "-D", "--", backup.name]);
        if (del.status === 0) deleted.push(backup.name);
      }
      return Response.json({ ok: true, deleted, kept: backups.length - deleted.length });
    }

    case "sync-main": {
      const current = await runGitRepoAsync(rp, ["rev-parse", "--abbrev-ref", "HEAD"]);
      const currentBranch = current.stdout.trim();
      if (current.status !== 0 || !currentBranch || currentBranch === "HEAD") return Response.json({ error: "Cannot sync a detached HEAD." }, { status: 400 });
      const mainBranch = await resolveDefaultRemoteBranch(rp);
      if (!mainBranch) return Response.json({ error: "Could not find origin/main or origin/master." }, { status: 400 });

      const status = await runGitRepoAsync(rp, ["status", "--porcelain"]);
      const stashed = status.stdout.trim().length > 0;
      if (stashed) {
        const prep = prepareGitIndexWrite(rp);
        if (!prep.ok) return indexLockResponse(rp, prep.error);
        const stash = await runGitRepoAsync(rp, ["stash", "push", "--include-untracked", "-m", `DevHub auto-stash before syncing ${currentBranch} with ${mainBranch}`]);
        if (stash.status !== 0) return Response.json({ error: stash.stderr.trim() || stash.stdout.trim() || "Stash failed" }, { status: 500 });
      }

      const remoteBranch = mainBranch.slice("origin/".length);
      const fetch = await runGitRepoAsync(rp, ["fetch", "origin", remoteBranch, "--prune"], { timeout: 120_000 });
      if (fetch.status !== 0) {
        if (stashed) {
          const pop = await runGitRepoAsync(rp, ["stash", "pop", "stash@{0}"]);
          if (pop.status !== 0) return stashConflictResponse("sync-main", rp, pop.stderr.trim() || pop.stdout.trim(), { branch: currentBranch, switched: false, syncTarget: mainBranch, stashed: true });
        }
        return Response.json({ error: fetch.stderr.trim() || fetch.stdout.trim() || "Fetch failed" }, { status: 500 });
      }

      const merge = await runGitRepoAsync(rp, ["merge", "--no-edit", mainBranch], { timeout: 120_000 });
      if (merge.status !== 0) {
        const error = merge.stderr.trim() || merge.stdout.trim() || `Merge ${mainBranch} failed`;
        if ((await detectUnmergedFiles(rp)).length || looksLikeStashConflict(merge.stderr, merge.stdout)) {
          return stashConflictResponse("sync-main", rp, error, { branch: currentBranch, switched: false, syncTarget: mainBranch, stashed });
        }
        await runGitRepoAsync(rp, ["merge", "--abort"]);
        if (stashed) {
          const pop = await runGitRepoAsync(rp, ["stash", "pop", "stash@{0}"]);
          if (pop.status !== 0) return stashConflictResponse("sync-main", rp, pop.stderr.trim() || pop.stdout.trim(), { branch: currentBranch, switched: false, syncTarget: mainBranch, stashed: true });
        }
        return Response.json({ error }, { status: 500 });
      }

      const push = await runGitRepoAsync(rp, (await resolveUpstream(rp)) ? ["push"] : ["push", "-u", "origin", currentBranch], { timeout: 300_000 });
      if (stashed) {
        const pop = await runGitRepoAsync(rp, ["stash", "pop", "stash@{0}"]);
        if (pop.status !== 0) return stashConflictResponse("sync-main", rp, pop.stderr.trim() || pop.stdout.trim(), { branch: currentBranch, switched: false, syncTarget: mainBranch, stashed: true });
      }
      if (push.status !== 0) {
        const hook = hookFailureResponse(rp, push.stdout, push.stderr, "push");
        if (hook) return hook;
        return Response.json({ error: push.stderr.trim() || push.stdout.trim() || "Push failed" }, { status: 500 });
      }
      return Response.json({ ok: true, mainBranch, currentBranch, stashed });
    }

    case "create-branch": {
      if (!body.branch || typeof body.branch !== "string") {
        return Response.json({ error: "Missing branch name" }, { status: 400 });
      }
      if (!isSafeBranchName(body.branch)) return invalidBranch();
      const create = await runGitRepoAsync(rp, ["checkout", "-b", body.branch]);
      if (create.status !== 0) {
        return Response.json(
          { error: create.stderr.trim() || create.stdout.trim() || "Create branch failed" },
          { status: 500 },
        );
      }
      return Response.json({ ok: true, branch: body.branch });
    }

    case "delete-branch": {
      if (!body.branch || typeof body.branch !== "string") {
        return Response.json({ error: "Missing branch name" }, { status: 400 });
      }
      if (!isSafeBranchName(body.branch)) return invalidBranch();
      const current = await runGitRepoAsync(rp, ["rev-parse", "--abbrev-ref", "HEAD"]);
      if ((current.stdout || "").trim() === body.branch) {
        return Response.json({ error: "Cannot delete the current branch" }, { status: 400 });
      }
      const del = await runGitRepoAsync(rp, ["branch", body.force ? "-D" : "-d", "--", body.branch]);
      if (del.status !== 0) {
        return Response.json(
          { error: del.stderr.trim() || del.stdout.trim() || "Delete branch failed" },
          { status: 500 },
        );
      }
      return Response.json({ ok: true });
    }

    case "undo-commit": {
      // Soft reset — keep changes staged.
      const log = await runGitRepoAsync(rp, ["rev-list", "--count", "HEAD"]);
      const count = Number((log.stdout || "").trim());
      if (!Number.isFinite(count) || count < 2) {
        return Response.json({ error: "Nothing to undo" }, { status: 400 });
      }
      const reset = await runGitRepoAsync(rp, ["reset", "--soft", "HEAD~1"]);
      if (reset.status !== 0) {
        return Response.json(
          { error: reset.stderr.trim() || reset.stdout.trim() || "Undo failed" },
          { status: 500 },
        );
      }
      return Response.json({ ok: true });
    }

    case "reset-stash-ahead": {
      // Soft-reset to an ancestor, then stash the staged ahead work. No force-push.
      const commit =
        typeof body.commit === "string" ? body.commit.trim() : "";
      if (
        !commit ||
        commit.length > 128 ||
        commit.includes("..") ||
        commit.includes("\0") ||
        /\s/.test(commit) ||
        !/^[0-9a-fA-F]{4,40}$/.test(commit)
      ) {
        return Response.json({ error: "Invalid commit" }, { status: 400 });
      }

      const resolvedCommit = await runGitRepoAsync(rp, ["rev-parse", "--verify", `${commit}^{commit}`]);
      if (resolvedCommit.status !== 0) {
        return Response.json(
          { error: resolvedCommit.stderr.trim() || "Commit not found" },
          { status: 400 },
        );
      }
      const targetHash = (resolvedCommit.stdout || "").trim();
      const short = await runGitRepoAsync(rp, ["rev-parse", "--short", targetHash]);
      const targetShort =
        short.status === 0 ? (short.stdout || "").trim() : targetHash.slice(0, 7);

      const head = await runGitRepoAsync(rp, ["rev-parse", "HEAD"]);
      if (head.status !== 0) {
        return Response.json(
          { error: head.stderr.trim() || "Could not resolve HEAD" },
          { status: 500 },
        );
      }
      const headHash = (head.stdout || "").trim();
      if (headHash === targetHash) {
        return Response.json(
          { error: "Already at this commit — nothing to reset." },
          { status: 400 },
        );
      }

      const ancestor = await runGitRepoAsync(rp, [
        "merge-base",
        "--is-ancestor",
        targetHash,
        "HEAD",
      ]);
      if (ancestor.status !== 0) {
        return Response.json(
          {
            error:
              "Selected commit is not an ancestor of HEAD — diverged history can't use stash-ahead reset.",
          },
          { status: 400 },
        );
      }

      const countRes = await runGitRepoAsync(rp, [
        "rev-list",
        "--count",
        `${targetHash}..HEAD`,
      ]);
      const aheadCount = Number((countRes.stdout || "").trim());
      if (countRes.status !== 0 || !Number.isFinite(aheadCount) || aheadCount < 1) {
        return Response.json(
          { error: "No commits ahead of the selected commit." },
          { status: 400 },
        );
      }

      const dirty = await runGitRepoAsync(rp, ["status", "--porcelain"]);
      if ((dirty.stdout || "").trim().length > 0) {
        return Response.json(
          {
            error:
              "Working tree is dirty — commit or stash your changes before resetting with stash-ahead.",
          },
          { status: 400 },
        );
      }

      const prep = prepareGitIndexWrite(rp);
      if (!prep.ok) return indexLockResponse(rp, prep.error);

      const backupName = devhubBackupBranchName();
      const backup = await runGitRepoAsync(rp, ["branch", backupName, "HEAD"]);
      if (backup.status !== 0) {
        return Response.json(
          { error: backup.stderr.trim() || backup.stdout.trim() || "Could not create backup branch; reset cancelled." },
          { status: 500 },
        );
      }
      const backupBranch = backupName;

      const soft = await runGitRepoAsync(rp, ["reset", "--soft", targetHash]);
      if (soft.status !== 0) {
        return Response.json(
          {
            error: soft.stderr.trim() || soft.stdout.trim() || "Soft reset failed",
            backupBranch,
          },
          { status: 500 },
        );
      }

      const stashMsg = `DevHub: ${aheadCount} commit${aheadCount === 1 ? "" : "s"} ahead of ${targetShort}`;
      const stash = await runGitRepoAsync(rp, [
        "stash",
        "push",
        "--include-untracked",
        "-m",
        stashMsg,
      ]);
      if (stash.status !== 0) {
        const gitError = stash.stderr.trim() || stash.stdout.trim() || "Stash failed";
        if (looksLikeIndexLockError(stash.stderr, stash.stdout)) {
          return indexLockResponse(rp, gitError);
        }
        // Soft reset already moved HEAD — empty commits may leave nothing to stash.
        if (/no local changes to save/i.test(gitError)) {
          return Response.json({
            ok: true,
            aheadCount,
            commit: targetHash,
            shortHash: targetShort,
            stashRef: null,
            stashMessage: null,
            backupBranch,
            message: `Reset to ${targetShort}. No file changes to stash (empty commits?).`,
          });
        }
        return Response.json(
          {
            error: `${gitError}${
              backupBranch
                ? ` Soft reset already applied — recover via branch ${backupBranch}.`
                : " Soft reset already applied — recover from reflog."
            }`,
            backupBranch,
          },
          { status: 500 },
        );
      }

      return Response.json({
        ok: true,
        aheadCount,
        commit: targetHash,
        shortHash: targetShort,
        stashRef: "stash@{0}",
        stashMessage: stashMsg,
        backupBranch,
      });
    }

    default:
      return Response.json({ error: `Unknown action: ${body.action}` }, { status: 400 });
  }
}


/** NDJSON progress stream for network ops: progress frames then one done frame. */
async function streamBranchAction(rp: string, body: BranchActionBody, req: Request): Promise<Response> {
  const started = Date.now();
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      let lastSentAt = 0;
      const send = (frame: Record<string, unknown>) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`)); } catch { closed = true; }
      };
      const emit = (line: string) => {
        const now = Date.now();
        if (now - lastSentAt < 80) return;
        lastSentAt = now;
        send({ type: "progress", line, elapsedMs: now - started });
      };
      const op: GitOpStream = { emit, signal: req.signal, onStderr: makeProgress(emit) };
      try {
        const response = await withRepoGitMutation(rp, () => applyBranchAction(rp, body, op));
        const text = await response.text();
        let parsed: unknown;
        try { parsed = JSON.parse(text); } catch { parsed = { error: text || `HTTP ${response.status}` }; }
        send({ type: "done", http: response.status, body: parsed });
      } catch (error) {
        send({ type: "done", http: 500, body: { error: error instanceof Error ? error.message : "Git operation failed" } });
      } finally {
        closed = true;
        try { controller.close(); } catch { /* already closed */ }
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" },
  });
}
