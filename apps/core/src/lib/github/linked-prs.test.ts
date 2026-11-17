import { describe, expect, it } from "vitest";
import { attachLinkedPrs, collectLinkedPrRefs, hydrateLinkedPrs } from "./linked-prs";
import type { GithubPrsApiPayload } from "../../../../../packages/shared/github/pr-types";

const unowned = {
  repo: "example-org/markets-app",
  number: 42,
  title: "Markets homepage",
  url: "https://github.com/example-org/markets-app/pull/42",
  checks: "passing" as const,
};
const authored = {
  repo: "me/app",
  number: 1,
  title: "Mine",
  url: "https://github.com/me/app/pull/1",
};

describe("collectLinkedPrRefs", () => {
  it("merges auto reviews, review notes, review agent runs and task links, deduped by URL", () => {
    const refs = collectLinkedPrRefs({
      autoReviews: [{ url: unowned.url, repo: unowned.repo, number: unowned.number, title: unowned.title }],
      noteUrls: [`${unowned.url}/files`],
      agentRuns: [
        { prUrl: unowned.url, action: "review", title: "ABC-123 · markets-app#42" },
        { prUrl: "https://github.com/acme/app/pull/7", action: "implement" },
        { action: "review" },
      ],
      taskUrls: ["acme/app#7", "https://github.com/acme/app/pull/8"],
    });
    expect(refs).toEqual([
      {
        url: unowned.url,
        repo: unowned.repo,
        number: 42,
        title: unowned.title,
        sources: ["auto-review"],
      },
      {
        url: "https://github.com/acme/app/pull/7",
        repo: "acme/app",
        number: 7,
        sources: ["task"],
      },
      {
        url: "https://github.com/acme/app/pull/8",
        repo: "acme/app",
        number: 8,
        sources: ["task"],
      },
    ]);
  });

  it("ignores invalid URLs", () => {
    expect(collectLinkedPrRefs({ taskUrls: ["not-a-pr", ""], noteUrls: ["https://example.com/pull/1"] })).toEqual([]);
  });
});

describe("hydrateLinkedPrs", () => {
  it("reuses the live GitHub row and drops unseen, merged, or approved PRs", () => {
    const refs = collectLinkedPrRefs({
      autoReviews: [{ url: unowned.url, repo: unowned.repo, number: unowned.number }],
      taskUrls: [
        "https://github.com/acme/new/pull/4",
        "https://github.com/acme/old/pull/9",
        "https://github.com/acme/app/pull/6",
      ],
    });
    const rows = hydrateLinkedPrs(refs, [
      unowned,
      { repo: "acme/old", number: 9, title: "Done", url: "https://github.com/acme/old/pull/9", prState: "merged" },
      { repo: "acme/app", number: 6, title: "Signed off", url: "https://github.com/acme/app/pull/6", reviewDecision: "APPROVED" },
    ]);
    expect(rows).toEqual([unowned]);
  });
});

describe("attachLinkedPrs", () => {
  it("excludes authored PRs from the linked list and keeps an unowned review-requested row", () => {
    const payload: GithubPrsApiPayload = {
      configured: true,
      authored: [authored],
      reviews: [unowned],
      recentlyReviewed: [],
    };
    const refs = collectLinkedPrRefs({
      autoReviews: [{ url: unowned.url, repo: unowned.repo, number: unowned.number, title: unowned.title }],
      taskUrls: [authored.url],
    });
    expect(attachLinkedPrs(payload, refs).linked).toEqual([unowned]);
  });

  it("does not resurface a recently reviewed PR that lacks reviewDecision", () => {
    const approved = {
      repo: "example-org/app",
      number: 254,
      title: "Release candidate builds",
      url: "https://github.com/example-org/app/pull/254",
      prState: "open" as const,
    };
    const payload: GithubPrsApiPayload = {
      configured: true,
      authored: [],
      reviews: [],
      recentlyReviewed: [{ ...approved, reviewedAt: "2026-11-09T09:31:01Z" }],
    };
    const refs = collectLinkedPrRefs({
      autoReviews: [{ url: approved.url, repo: approved.repo, number: approved.number, title: approved.title }],
    });
    expect(attachLinkedPrs(payload, refs).linked).toEqual([]);
  });

  it("still links a recently reviewed PR that is explicitly unapproved", () => {
    const recent = {
      repo: "example-org/app",
      number: 261,
      title: "Still needs review",
      url: "https://github.com/example-org/app/pull/261",
      prState: "open" as const,
      reviewDecision: "REVIEW_REQUIRED" as const,
      reviewedAt: "2026-11-09T09:31:01Z",
    };
    const payload: GithubPrsApiPayload = {
      configured: true,
      authored: [],
      reviews: [],
      recentlyReviewed: [recent],
    };
    const refs = collectLinkedPrRefs({
      autoReviews: [{ url: recent.url, repo: recent.repo, number: recent.number, title: recent.title }],
    });
    expect(attachLinkedPrs(payload, refs).linked).toEqual([recent]);
  });

  it("drops a recently reviewed PR whose reviewDecision is APPROVED", () => {
    const approved = {
      repo: "example-org/app",
      number: 254,
      title: "Release candidate builds",
      url: "https://github.com/example-org/app/pull/254",
      prState: "open" as const,
      reviewDecision: "APPROVED" as const,
      reviewedAt: "2026-11-09T09:31:01Z",
    };
    const payload: GithubPrsApiPayload = {
      configured: true,
      authored: [],
      reviews: [],
      recentlyReviewed: [approved],
    };
    const refs = collectLinkedPrRefs({
      autoReviews: [{ url: approved.url, repo: approved.repo, number: approved.number, title: approved.title }],
    });
    expect(attachLinkedPrs(payload, refs).linked).toEqual([]);
  });
});
