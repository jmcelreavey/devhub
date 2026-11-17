import type { GithubPrRow } from "@shared/github/pr-types";
import { collectLinkedPrs, lookupGithubPr, prReviewState, type LinkedPrSource } from "@shared/ui-lib/github/pr-review-state";

export interface LinkedPipeline {
  state: "failing" | "pending" | "passing";
  /** The PR's Checks tab. */
  href: string;
  /** Compact PR label, e.g. `app#280`. */
  label: string;
  counts?: GithubPrRow["checkCounts"];
}

/**
 * CI state for a task's linked PRs, from the cached PR rows (no extra fetch).
 * A failing pipeline on any linked PR wins: it is the one worth opening.
 */
export function linkedPipeline(links: readonly LinkedPrSource[] | null | undefined, index: Map<string, GithubPrRow>, prUrl?: string, prState?: GithubPrRow["prState"]): LinkedPipeline | undefined {
  const known = collectLinkedPrs({ links, prUrl }).flatMap((pr) => {
    const row = lookupGithubPr(index, pr.repo, pr.number);
    const review = prReviewState(row, pr.href === prUrl ? prState : undefined);
    return row?.checks && row.checks !== "none" && review !== "merged" && review !== "closed" ? [{ pr, row, state: row.checks }] : [];
  });
  const hit = known.find((item) => item.state === "failing") ?? known.find((item) => item.state === "pending") ?? known[0];
  if (!hit) return undefined;
  return {
    state: hit.state,
    href: `${(hit.row.url || hit.pr.href).replace(/\/+$/, "")}/checks`,
    label: hit.pr.label,
    counts: hit.row.checkCounts,
  };
}
