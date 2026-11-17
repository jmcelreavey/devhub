import { execGh } from "../gh-exec";

import type { PrChecksState } from "../../../../../packages/shared/github/pr-types";
export type { PrChecksState } from "../../../../../packages/shared/github/pr-types";

export interface BranchOpenPr {
  number: number;
  title: string;
  url: string;
  /** Aggregate of every check run / commit status on the head commit. */
  checks: PrChecksState;
  /** Counts behind {@link checks}, for the tooltip. */
  checkCounts: { passed: number; failed: number; pending: number };
}

export interface WorkflowRun {
  status?: string;
  conclusion?: string;
  headSha?: string;
}

export interface GhCheckRow {
  /** Check runs use conclusion+status; commit statuses use state. */
  conclusion?: string;
  status?: string;
  state?: string;
}

interface GhPrListRow {
  number?: number;
  title?: string;
  url?: string;
  statusCheckRollup?: GhCheckRow[];
}

/**
 * Collapse gh's mixed check-run / commit-status rows into one state.
 *
 * Anything still running outranks a pass but not a failure: a PR with one
 * failed and one queued check is failing, and knowing that early is the point.
 */
export function summarizeChecks(rows: GhCheckRow[] | undefined): {
  checks: PrChecksState;
  checkCounts: { passed: number; failed: number; pending: number };
} {
  const counts = { passed: 0, failed: 0, pending: 0 };
  for (const row of rows ?? []) {
    const verdict = (row.conclusion || row.state || "").toUpperCase();
    const status = (row.status || "").toUpperCase();
    if (!verdict && status && status !== "COMPLETED") {
      counts.pending += 1;
    } else if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(verdict)) {
      counts.passed += 1;
    } else if (["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"].includes(verdict)) {
      counts.failed += 1;
    } else if (verdict === "PENDING" || verdict === "EXPECTED" || status === "IN_PROGRESS") {
      counts.pending += 1;
    }
  }
  const checks: PrChecksState =
    counts.failed > 0 ? "failing"
    : counts.pending > 0 ? "pending"
    : counts.passed > 0 ? "passing"
    : "none";
  return { checks, checkCounts: counts };
}


export interface CheckStateCount {
  state?: string | null;
  count?: number | null;
}

/**
 * Cheap rollup from GraphQL `checkRunCountsByState` / `statusContextCountsByState`
 * (one search query for the whole queue — no per-check nodes).
 *
 * Bucket rules match {@link summarizeChecks}. Authoritative `rollupState` only
 * breaks ties when every bucket is empty (GitHub can report FAILURE with no
 * countable contexts on weird commits).
 */
export function summarizeCheckCountBuckets(input: {
  rollupState?: string | null;
  checkRunCountsByState?: readonly CheckStateCount[] | null;
  statusContextCountsByState?: readonly CheckStateCount[] | null;
}): {
  checks: PrChecksState;
  checkCounts: { passed: number; failed: number; pending: number };
} {
  const counts = { passed: 0, failed: 0, pending: 0 };
  const bump = (stateRaw: string | null | undefined, n: number) => {
    if (!n || n < 0) return;
    const state = (stateRaw ?? "").toUpperCase();
    if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(state)) counts.passed += n;
    else if (
      ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(
        state,
      )
    ) {
      counts.failed += n;
    } else if (
      ["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED", "STALE"].includes(
        state,
      )
    ) {
      counts.pending += n;
    }
  };
  for (const row of input.checkRunCountsByState ?? []) bump(row.state, row.count ?? 0);
  for (const row of input.statusContextCountsByState ?? []) bump(row.state, row.count ?? 0);

  if (counts.failed === 0 && counts.pending === 0 && counts.passed === 0) {
    const rollup = (input.rollupState ?? "").toUpperCase();
    if (rollup === "FAILURE" || rollup === "ERROR") {
      return { checks: "failing", checkCounts: counts };
    }
    if (rollup === "PENDING" || rollup === "EXPECTED") {
      return { checks: "pending", checkCounts: counts };
    }
    if (rollup === "SUCCESS") {
      return { checks: "passing", checkCounts: counts };
    }
    return { checks: "none", checkCounts: counts };
  }

  const checks: PrChecksState =
    counts.failed > 0 ? "failing"
    : counts.pending > 0 ? "pending"
    : counts.passed > 0 ? "passing"
    : "none";
  return { checks, checkCounts: counts };
}

export function summarizeWorkflowRuns(
  runs: WorkflowRun[],
  currentHeadSha?: string | null,
): "passing" | "pending" | "failing" | "unknown" {
  const headSha = currentHeadSha ?? runs.find((run) => run.headSha)?.headSha;
  const headRuns = headSha ? runs.filter((run) => run.headSha === headSha) : [];
  if (headRuns.length === 0) return "unknown";
  if (headRuns.some((run) => run.conclusion && !["success", "neutral", "skipped"].includes(run.conclusion))) return "failing";
  if (headRuns.some((run) => run.status !== "completed")) return "pending";
  return headRuns.every((run) => ["success", "neutral", "skipped"].includes(run.conclusion ?? "")) ? "passing" : "unknown";
}

/**
 * Open PR whose head branch matches `headBranch` in the local clone (`gh pr list`).
 * Returns null when none, or when gh fails / the clone isn't a GitHub remote.
 */
export async function findOpenPrForHeadBranch(
  repoPath: string,
  headBranch: string,
): Promise<BranchOpenPr | null> {
  return loadBranchPr(headBranch, [], repoPath);
}

export async function findOpenPrForGithubBranch(fullName: string, headBranch: string): Promise<BranchOpenPr | null> {
  return loadBranchPr(headBranch, ["--repo", fullName]);
}

async function loadBranchPr(headBranch: string, repoArgs: string[], cwd?: string): Promise<BranchOpenPr | null> {
  const branch = headBranch.trim();
  if (!branch || branch === "HEAD") return null;

  try {
    const { stdout } = await execGh(
      [
        "pr",
        "list",
        ...repoArgs,
        "--head",
        branch,
        "--state",
        "open",
        "--limit",
        "1",
        "--json",
        "number,title,url,statusCheckRollup",
      ],
      { cwd },
    );
    const trimmed = stdout.trim();
    if (!trimmed) return null;
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const row = parsed[0] as GhPrListRow;
    const number = typeof row.number === "number" ? row.number : Number(row.number);
    const title = typeof row.title === "string" ? row.title : "";
    const url = typeof row.url === "string" ? row.url : "";
    if (!Number.isFinite(number) || !url) return null;
    return { number, title, url, ...summarizeChecks(row.statusCheckRollup) };
  } catch {
    return null;
  }
}
