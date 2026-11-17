import type { GithubPrRow, PrFeedbackSnapshot } from "../../github/pr-types.ts";
import { parseGithubPrRef, parseGithubPrUrl } from "../entity-links/parse-pr.ts";
import { isApprovedPr } from "./actionable-prs.ts";

/** Visible review/lifecycle state for a compact PR pill. */
export type PrReviewState =
  | "approved"
  | "changes-requested"
  | "awaiting-review"
  | "merged"
  | "closed"
  | "draft";

export const PR_REVIEW_STATE_LABEL: Record<PrReviewState, string> = {
  approved: "Approved",
  "changes-requested": "Changes requested",
  "awaiting-review": "Awaiting review",
  merged: "Merged",
  closed: "Closed",
  draft: "Draft",
};

export interface LinkedPrRef {
  /** `owner/repo` when known, otherwise the short repo name. */
  repo: string;
  number: number;
  href: string;
  /** Compact label, e.g. `app#280`. */
  label: string;
}

export interface LinkedPrSource {
  kind?: string;
  id?: string;
  label?: string;
  href?: string;
}

export function shortPrLabel(repo: string, number: number): string {
  const short = repo.includes("/") ? repo.slice(repo.lastIndexOf("/") + 1) : repo;
  return `${short}#${number}`;
}

export function prLookupKeys(repo: string, number: number): string[] {
  const full = repo.toLowerCase();
  const short = (repo.includes("/") ? repo.slice(repo.lastIndexOf("/") + 1) : repo).toLowerCase();
  const keys = [`${full}#${number}`];
  if (short !== full) keys.push(`${short}#${number}`);
  return keys;
}

/** Merge + closed win over review decision; draft only applies to an open PR. */
export function prReviewState(
  row?: Pick<GithubPrRow, "reviewDecision" | "approved" | "prState" | "draft"> | null,
  fallback?: "open" | "merged" | "closed",
): PrReviewState | undefined {
  const prState = row?.prState ?? fallback;
  if (prState === "merged" || fallback === "merged") return "merged";
  if (prState === "closed") return "closed";
  if (row?.draft) return "draft";
  if (row && isApprovedPr(row)) return "approved";
  if (row?.reviewDecision === "CHANGES_REQUESTED") return "changes-requested";
  if (row?.reviewDecision === "REVIEW_REQUIRED" || prState === "open" || row) return "awaiting-review";
  if (fallback === "open") return "awaiting-review";
  return undefined;
}

export function collectLinkedPrs(input: {
  links?: readonly LinkedPrSource[] | null;
  prUrl?: string | null;
}): LinkedPrRef[] {
  const out: LinkedPrRef[] = [];
  const seen = new Set<string>();

  const add = (raw: string | undefined, hrefHint?: string) => {
    const parsed = raw ? parseGithubPrRef(raw) : hrefHint ? parseGithubPrUrl(hrefHint) ?? parseGithubPrRef(hrefHint) : null;
    if (!parsed) return;
    const key = `${parsed.repo.toLowerCase()}#${parsed.number}`;
    if (seen.has(key)) return;
    seen.add(key);
    const href = hrefHint && parseGithubPrUrl(hrefHint) ? hrefHint : `https://github.com/${parsed.repo}/pull/${parsed.number}`;
    out.push({ repo: parsed.repo, number: parsed.number, href, label: shortPrLabel(parsed.repo, parsed.number) });
  };

  for (const link of input.links ?? []) {
    if (link.kind && link.kind !== "pr") continue;
    if (link.kind === "pr" || looksLikePr(link)) {
      add(link.href || link.id, link.href);
    }
  }
  if (input.prUrl) add(input.prUrl, input.prUrl);
  return out;
}

function looksLikePr(link: LinkedPrSource): boolean {
  return Boolean((link.href && parseGithubPrUrl(link.href)) || (link.id && parseGithubPrRef(link.id)));
}

/** Index of cached GitHub PR rows for O(1) lookup by `owner/repo#n` or `repo#n`. */
export function indexGithubPrs(rows: readonly GithubPrRow[]): Map<string, GithubPrRow> {
  const index = new Map<string, GithubPrRow>();
  for (const row of rows) {
    for (const key of prLookupKeys(row.repo, row.number)) {
      const existing = index.get(key);
      // Prefer a row that already carries review state when the short key collides.
      if (!existing || richerPrRow(row, existing)) index.set(key, row);
    }
  }
  return index;
}

export function lookupGithubPr(
  index: Map<string, GithubPrRow>,
  repo: string,
  number: number,
): GithubPrRow | undefined {
  for (const key of prLookupKeys(repo, number)) {
    const hit = index.get(key);
    if (hit) return hit;
  }
  return undefined;
}

function richerPrRow(next: GithubPrRow, prev: GithubPrRow): boolean {
  const score = (row: GithubPrRow) =>
    (row.reviewDecision ? 4 : 0) + (row.prState ? 2 : 0) + (row.approved ? 1 : 0) + (row.draft ? 1 : 0);
  return score(next) > score(prev);
}

/** Lower is more urgent for a single glanceable pill. */
export const PR_REVIEW_STATE_RANK: Record<PrReviewState, number> = {
  "changes-requested": 0,
  "awaiting-review": 1,
  draft: 2,
  approved: 3,
  merged: 4,
  closed: 5,
};

export function rankPrReviewState(state?: PrReviewState | null): number {
  return state ? PR_REVIEW_STATE_RANK[state] : 6;
}

/** The PR whose review state should represent a row that has several. */
export function pickPrimaryLinkedPr<T>(items: readonly T[], stateOf: (item: T) => PrReviewState | undefined): T | undefined {
  if (items.length === 0) return undefined;
  return [...items].sort((a, b) => rankPrReviewState(stateOf(a)) - rankPrReviewState(stateOf(b)))[0];
}

/**
 * Lift a feedback snapshot (already on GET /api/github/prs) into a cache row
 * so linked pills can show approval without an extra GitHub fetch.
 */
export function githubPrRowFromFeedback(snapshot: PrFeedbackSnapshot): GithubPrRow | null {
  const parsed = parseGithubPrUrl(snapshot.url);
  if (!parsed) return null;
  const prState = normalizeFeedbackState(snapshot.state);
  const reviewDecision = reviewDecisionFromActivity(snapshot.activity);
  return {
    repo: snapshot.repo || parsed.repo,
    number: parsed.number,
    title: "",
    url: snapshot.url,
    prState,
    reviewDecision,
    approved: reviewDecision === "APPROVED" ? true : undefined,
  };
}

export function githubPrRowsFromFeedback(snapshots: readonly PrFeedbackSnapshot[] | undefined | null): GithubPrRow[] {
  const rows: GithubPrRow[] = [];
  for (const snapshot of snapshots ?? []) {
    const row = githubPrRowFromFeedback(snapshot);
    if (row) rows.push(row);
  }
  return rows;
}

function normalizeFeedbackState(state: string | undefined): GithubPrRow["prState"] | undefined {
  const value = (state || "").toLowerCase();
  if (value === "open") return "open";
  if (value === "merged") return "merged";
  if (value === "closed") return "closed";
  return undefined;
}

function reviewDecisionFromActivity(
  activity: PrFeedbackSnapshot["activity"] | undefined,
): GithubPrRow["reviewDecision"] | undefined {
  const decisions = (activity ?? [])
    .filter((event) => !event.bot && (event.state === "APPROVED" || event.state === "CHANGES_REQUESTED"))
    .sort((a, b) => Date.parse(a.at || "") - Date.parse(b.at || ""));
  const last = decisions.at(-1);
  if (last?.state === "APPROVED") return "APPROVED";
  if (last?.state === "CHANGES_REQUESTED") return "CHANGES_REQUESTED";
  return undefined;
}
