import type { GithubPrRow, PrReviewQueueEntry } from "@shared/github/pr-types";

export interface ReviewNoteSummary {
  path: string;
  title: string;
  repo: string | null;
  prNumbers: number[];
  verdict?: string | null;
}

export interface ReviewedPr {
  pr: GithubPrRow;
  note: ReviewNoteSummary;
}

/** `org/app` and `app` name the same repo; notes recorded from a filename only know the short form. */
function sameRepo(prRepo: string, noteRepo: string): boolean {
  const left = prRepo.toLowerCase();
  const right = noteRepo.toLowerCase();
  return left === right || left.endsWith(`/${right}`) || right.endsWith(`/${left}`) || left.replace("/", "-") === right;
}

/** PRs someone else raised and asked the user to review that already have a review note, newest note first. */
export function reviewedPrs(reviews: readonly GithubPrRow[], notes: readonly ReviewNoteSummary[], queue: readonly PrReviewQueueEntry[] = []): ReviewedPr[] {
  const out: ReviewedPr[] = [];
  for (const pr of reviews) {
    if (queue.some(review => review.url === pr.url && review.state !== "ready")) continue;
    const note = notes.find((candidate) => candidate.repo && candidate.prNumbers.includes(pr.number) && sameRepo(pr.repo, candidate.repo));
    if (note) out.push({ pr, note });
  }
  return out;
}
