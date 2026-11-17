import { describe, expect, it } from "vitest";
import type { GithubPrRow } from "../../github/pr-types.ts";
import { actionablePrCount, actionablePrs, isOpenUnapprovedPr, isViewerPr, ownPrNeedsAction, prIdentity, visiblePrQueue, visibleWorkReviewPrs } from "./actionable-prs.ts";

function pr(overrides: Partial<GithubPrRow> & Pick<GithubPrRow, "repo" | "number">): GithubPrRow {
  const repo = overrides.repo;
  const number = overrides.number;
  return {
    title: `${repo}#${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    ...overrides,
  };
}

const mineFailing = pr({ repo: "me/app", number: 1, checks: "failing" });
const ownedReview = pr({ repo: "me/owned", number: 2 });
const unownedReview = pr({ repo: "acme/markets-app", number: 42, title: "Homepage design feedback" });
const ownedRepos = ["me/owned"];

describe("actionablePrs", () => {
  it("keeps authored action items and owned review-requested PRs only, by default", () => {
    const result = actionablePrs([mineFailing], [ownedReview, unownedReview], ownedRepos);
    expect(result.mine.map(prIdentity)).toEqual(["me/app#1"]);
    expect(result.reviews.map(prIdentity)).toEqual(["me/owned#2"]);
    expect(result.linked).toEqual([]);
  });

  it("adds an unowned PR that has a DevHub auto review or task attached", () => {
    const result = actionablePrs([mineFailing], [ownedReview, unownedReview], ownedRepos, [unownedReview]);
    expect(result.reviews.map(prIdentity)).toEqual(["me/owned#2"]);
    expect(result.linked).toEqual([unownedReview]);
    expect(actionablePrCount([mineFailing], [ownedReview, unownedReview], ownedRepos, [unownedReview])).toBe(3);
  });

  it("does not repeat an attached PR that already appears in Mine or Owned reviews", () => {
    const result = actionablePrs([mineFailing], [ownedReview], ownedRepos, [mineFailing, ownedReview]);
    expect(result.linked).toEqual([]);
  });

  it("drops closed or merged attached PRs and keeps an attached PR that is not in the GitHub queues", () => {
    const closed = pr({ repo: "acme/old", number: 9, prState: "merged" });
    const onlyLinked = pr({ repo: "acme/other", number: 4, title: "Task-linked" });
    const result = actionablePrs([], [], ownedRepos, [closed, onlyLinked]);
    expect(result.linked).toEqual([onlyLinked]);
  });
});

describe("isOpenUnapprovedPr", () => {
  it("keeps open unapproved PRs and drafts, and drops approved, merged, or closed ones", () => {
    expect(isOpenUnapprovedPr(pr({ repo: "acme/app", number: 1, reviewDecision: "REVIEW_REQUIRED" }))).toBe(true);
    expect(isOpenUnapprovedPr(pr({ repo: "acme/app", number: 2, reviewDecision: "CHANGES_REQUESTED" }))).toBe(true);
    expect(isOpenUnapprovedPr(pr({ repo: "acme/app", number: 3, draft: true }))).toBe(true);
    // A standing approval is not enough while GitHub still says review is required.
    expect(isOpenUnapprovedPr(pr({ repo: "acme/app", number: 4, approved: true, reviewDecision: "REVIEW_REQUIRED" }))).toBe(true);
    expect(isOpenUnapprovedPr(pr({ repo: "acme/app", number: 5, reviewDecision: "APPROVED" }))).toBe(false);
    expect(isOpenUnapprovedPr(pr({ repo: "acme/app", number: 6, prState: "merged" }))).toBe(false);
    expect(isOpenUnapprovedPr(pr({ repo: "acme/app", number: 7, prState: "closed" }))).toBe(false);
  });
});

describe("visiblePrQueue and actionable lists", () => {
  it("drops approved and merged rows from every active queue, including cached rows", () => {
    const approved = pr({ repo: "me/owned", number: 8, reviewDecision: "APPROVED" });
    const merged = pr({ repo: "acme/old", number: 9, prState: "merged" });
    const draft = pr({ repo: "me/owned", number: 10, draft: true });
    const mineApproved = pr({ repo: "me/app", number: 11, reviewDecision: "APPROVED", approved: true, checks: "passing" });
    expect(visiblePrQueue([unownedReview, approved, merged, draft])).toEqual([unownedReview, draft]);
    expect(ownPrNeedsAction(mineApproved)).toBe(false);
    const result = actionablePrs([mineFailing, mineApproved], [ownedReview, approved], ownedRepos, [unownedReview, approved, merged]);
    expect(result.mine.map(prIdentity)).toEqual(["me/app#1"]);
    expect(result.reviews.map(prIdentity)).toEqual(["me/owned#2"]);
    expect(result.linked).toEqual([unownedReview]);
  });
});

describe("visibleWorkReviewPrs", () => {
  it("keeps a fresh approval authoritative after it leaves the peer queue, despite an older owned-repository response", () => {
    const outdated = pr({ repo: "acme/app", number: 269, reviewDecision: "REVIEW_REQUIRED" });
    const current = { ...outdated, reviewDecision: "APPROVED" as const };
    expect(visibleWorkReviewPrs([outdated], [], [], [], "me", [current])).toEqual([]);
  });
  it("recognises the viewer's PR from its author when it is missing from the authored search", () => {
    const mine = pr({ repo: "acme/app", number: 256, author: { login: "JMcElreavey" } });
    expect(isViewerPr(mine, new Set(), "jmcelreavey")).toBe(true);
    expect(isViewerPr(mine, new Set(), "reviewer")).toBe(false);
    const approved = { ...mine, reviewDecision: "APPROVED" as const };
    expect(visibleWorkReviewPrs([approved], [], [], [], "jmcelreavey")).toEqual([approved]);
  });
  it("keeps approved authored PRs available to merge while keeping approved peer PRs out", () => {
    const mine = pr({ repo: "acme/app", number: 275, reviewDecision: "APPROVED" });
    const peer = pr({ repo: "acme/app", number: 269, reviewDecision: "APPROVED" });
    expect(visibleWorkReviewPrs([peer], [], [], [mine])).toEqual([mine]);
    expect(visibleWorkReviewPrs([], [], [], [{ ...mine, prState: "merged" }])).toEqual([]);
  });

  it("honours an explicit new review requirement or a removed standing approval", () => {
    const approved = pr({ repo: "acme/app", number: 269, approved: true, reviewDecision: "APPROVED" });
    const dismissed = { ...approved, approved: false, reviewDecision: undefined };
    expect(visibleWorkReviewPrs([approved], [dismissed])).toEqual([dismissed]);
    const required = { ...approved, reviewDecision: "REVIEW_REQUIRED" as const };
    expect(visibleWorkReviewPrs([approved], [required])).toEqual([required]);
  });
  it("keeps a standing approval out of the review queue when GitHub has no required-review decision", () => {
    const approved = pr({ repo: "acme/app", number: 269, prState: "open", approved: true, headSha: "new-head" });
    expect(visibleWorkReviewPrs([], [approved])).toEqual([]);
  });

  it("does not replace a known approval with a search row whose review details have not loaded", () => {
    const approved = pr({ repo: "acme/app", number: 269, prState: "open", reviewDecision: "APPROVED" });
    const refreshing = pr({ repo: "acme/app", number: 269, prState: "open", updatedAt: "2026-11-13T16:00:00Z" });
    expect(visibleWorkReviewPrs([approved], [refreshing], [refreshing])).toEqual([]);
  });

  it("unions owned, review-requested, and linked PRs, and drops approved or merged rows", () => {
    const approved = pr({ repo: "me/owned", number: 8, reviewDecision: "APPROVED" });
    const merged = pr({ repo: "acme/old", number: 9, prState: "merged" });
    const rows = visibleWorkReviewPrs([ownedReview, approved], [unownedReview, merged], [unownedReview, approved]);
    expect(rows.map(prIdentity).sort()).toEqual(["acme/markets-app#42", "me/owned#2"]);
  });
});
