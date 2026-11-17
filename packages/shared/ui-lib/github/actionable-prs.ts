import type { GithubPrRow } from "../../github/pr-types.ts";

export function prIdentity(pr: Pick<GithubPrRow, "repo" | "number">): string {
  return `${pr.repo.toLowerCase()}#${pr.number}`;
}

export function isApprovedPr(pr: Pick<GithubPrRow, "reviewDecision" | "approved">): boolean {
  return pr.reviewDecision ? pr.reviewDecision === "APPROVED" : pr.approved === true;
}

export function isViewerPr(pr: GithubPrRow, authored: ReadonlySet<string>, viewerLogin?: string): boolean {
  return authored.has(prIdentity(pr)) || Boolean(viewerLogin && pr.author?.login.toLowerCase() === viewerLogin.toLowerCase());
}

/** Explicit review requirements take precedence over standing approvals. */
export function isOpenUnapprovedPr(pr: Pick<GithubPrRow, "prState" | "reviewDecision" | "approved">): boolean {
  return !isClosedOrMerged(pr) && !isApprovedPr(pr);
}

export function visibleWorkReviewPrs(
  owned: readonly GithubPrRow[],
  reviews: readonly GithubPrRow[],
  linked: readonly GithubPrRow[] = [],
  authored: readonly GithubPrRow[] = [],
  viewerLogin?: string,
  reviewStates: readonly GithubPrRow[] = [],
): GithubPrRow[] {
  const unique = new Map<string, GithubPrRow>();
  const mine = new Set(authored.map(prIdentity));
  for (const pr of [...owned, ...reviews, ...linked, ...authored]) {
    const id = prIdentity(pr);
    const previous = unique.get(id);
    const hasReview = pr.reviewDecision !== undefined || pr.approved !== undefined;
    unique.set(id, { ...previous, ...pr,
      reviewDecision: hasReview ? pr.reviewDecision : previous?.reviewDecision,
      approved: hasReview ? pr.approved : previous?.approved,
    });
  }
  // The initial GitHub search is fresher than independent owned-repository inventories.
  for (const pr of reviewStates) {
    const id = prIdentity(pr);
    const previous = unique.get(id);
    if (previous && (pr.reviewDecision !== undefined || pr.approved !== undefined)) unique.set(id, { ...previous, ...pr, reviewDecision: pr.reviewDecision, approved: pr.approved });
  }
  return [...unique.values()].filter((pr) => !isClosedOrMerged(pr) && (isViewerPr(pr, mine, viewerLogin) || isOpenUnapprovedPr(pr)));
}

export function visiblePrQueue<T extends Pick<GithubPrRow, "prState" | "reviewDecision">>(rows: readonly T[]): T[] {
  return rows.filter(isOpenUnapprovedPr);
}

export function requestedPeerReviews(reviews: readonly GithubPrRow[], authored: readonly GithubPrRow[] = []): GithubPrRow[] {
  const seen = new Set(authored.map(prIdentity));
  return reviews.filter((pr) => {
    const identity = prIdentity(pr);
    if (seen.has(identity) || !isOpenUnapprovedPr(pr)) return false;
    seen.add(identity);
    return true;
  });
}

export function ownPrNeedsAction(pr: GithubPrRow): boolean {
  if (!isOpenUnapprovedPr(pr)) return false;
  if (pr.checks === "failing" || pr.reviewDecision === "CHANGES_REQUESTED") return true;
  return !pr.draft && pr.approved === true && (pr.checks === "passing" || pr.checks === "none");
}

export function isClosedOrMerged(pr: Pick<GithubPrRow, "prState">): boolean {
  return pr.prState === "closed" || pr.prState === "merged";
}

/**
 * The default Mine + Owned list, plus any PR that has a DevHub auto review or
 * a linked task even when the viewer does not own the repository.
 *
 * `linked` is the not-owned remainder after authored action items and owned
 * review-requested rows are taken. Callers can badge those rows as not owned.
 */
export function actionablePrs(
  authored: readonly GithubPrRow[],
  reviews: readonly GithubPrRow[],
  ownedRepos: readonly string[],
  attached: readonly GithubPrRow[] = [],
) {
  const owned = new Set(ownedRepos.map((repo) => repo.toLowerCase()));
  const mine = [...new Map(authored.filter(ownPrNeedsAction).map((pr) => [prIdentity(pr), pr])).values()];
  const requested = requestedPeerReviews(reviews, authored).filter((pr) => owned.has(pr.repo.toLowerCase()));
  const seen = new Set([...mine, ...requested].map(prIdentity));
  const linked: GithubPrRow[] = [];
  for (const pr of attached) {
    const id = prIdentity(pr);
    if (seen.has(id) || !isOpenUnapprovedPr(pr)) continue;
    seen.add(id);
    linked.push(pr);
  }
  return { mine, reviews: requested, linked };
}

export function actionablePrCount(
  authored: readonly GithubPrRow[],
  reviews: readonly GithubPrRow[],
  ownedRepos: readonly string[] = [],
  attached: readonly GithubPrRow[] = [],
): number {
  const actionable = actionablePrs(authored, reviews, ownedRepos, attached);
  return actionable.mine.length + actionable.reviews.length + actionable.linked.length;
}
