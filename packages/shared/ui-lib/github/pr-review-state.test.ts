import { describe, expect, it } from "vitest";
import type { GithubPrRow } from "../../github/pr-types.ts";
import {
  collectLinkedPrs,
  githubPrRowFromFeedback,
  indexGithubPrs,
  lookupGithubPr,
  pickPrimaryLinkedPr,
  prReviewState,
  shortPrLabel,
} from "./pr-review-state.ts";

const row = (overrides: Partial<GithubPrRow> & Pick<GithubPrRow, "repo" | "number" | "title" | "url">): GithubPrRow => ({
  ...overrides,
});

describe("prReviewState", () => {
  it("prefers merged and closed over review decision", () => {
    expect(prReviewState({ prState: "merged", reviewDecision: "APPROVED", approved: true })).toBe("merged");
    expect(prReviewState({ prState: "closed", reviewDecision: "CHANGES_REQUESTED" })).toBe("closed");
  });

  it("maps review decisions and draft on an open PR", () => {
    expect(prReviewState({ reviewDecision: "APPROVED" })).toBe("approved");
    expect(prReviewState({ approved: true })).toBe("approved");
    expect(prReviewState({ reviewDecision: "CHANGES_REQUESTED" })).toBe("changes-requested");
    expect(prReviewState({ reviewDecision: "REVIEW_REQUIRED" })).toBe("awaiting-review");
    expect(prReviewState({ reviewDecision: "REVIEW_REQUIRED", approved: true })).toBe("awaiting-review");
    expect(prReviewState({ reviewDecision: "CHANGES_REQUESTED", approved: true })).toBe("changes-requested");
    expect(prReviewState({ draft: true, reviewDecision: "REVIEW_REQUIRED" })).toBe("draft");
    expect(prReviewState({ prState: "open" })).toBe("awaiting-review");
  });

  it("uses a card fallback when the GitHub row is missing", () => {
    expect(prReviewState(undefined, "merged")).toBe("merged");
    expect(prReviewState(undefined, "closed")).toBe("closed");
    expect(prReviewState(undefined, "open")).toBe("awaiting-review");
    expect(prReviewState(undefined)).toBeUndefined();
  });
});

describe("collectLinkedPrs", () => {
  it("collects task-meta PR links and a watched prUrl, de-duplicated", () => {
    const prs = collectLinkedPrs({
      links: [
        { kind: "jira", id: "PTF-5485" },
        { kind: "pr", id: "example/app#280", label: "PTF-5485", href: "https://github.com/example/app/pull/280" },
        { kind: "pr", id: "example/app#280", href: "https://github.com/example/app/pull/280" },
        { kind: "repo", id: "example/app" },
      ],
      prUrl: "https://github.com/example/app/pull/280",
    });
    expect(prs).toEqual([
      {
        repo: "example/app",
        number: 280,
        href: "https://github.com/example/app/pull/280",
        label: "app#280",
      },
    ]);
  });

  it("keeps several PRs and shortens labels to repo#number", () => {
    const prs = collectLinkedPrs({
      links: [
        { kind: "pr", id: "example/insider-docs#708", href: "https://github.com/example/insider-docs/pull/708" },
        { kind: "pr", id: "example/app#262", href: "https://github.com/example/app/pull/262" },
      ],
    });
    expect(prs.map((pr) => pr.label)).toEqual(["insider-docs#708", "app#262"]);
  });
});

describe("indexGithubPrs / lookupGithubPr", () => {
  it("finds a row by full or short repo name", () => {
    const indexed = indexGithubPrs([
      row({
        repo: "example/insider-docs",
        number: 708,
        title: "Release docs",
        url: "https://github.com/example/insider-docs/pull/708",
        reviewDecision: "APPROVED",
        prState: "open",
      }),
    ]);
    expect(lookupGithubPr(indexed, "example/insider-docs", 708)?.reviewDecision).toBe("APPROVED");
    expect(lookupGithubPr(indexed, "insider-docs", 708)?.reviewDecision).toBe("APPROVED");
    expect(lookupGithubPr(indexed, "app", 708)).toBeUndefined();
  });
});

describe("shortPrLabel", () => {
  it("uses the repo basename", () => {
    expect(shortPrLabel("example/app", 280)).toBe("app#280");
    expect(shortPrLabel("app", 280)).toBe("app#280");
  });
});

describe("pickPrimaryLinkedPr", () => {
  it("prefers changes requested, then awaiting review, over approved or merged", () => {
    const picked = pickPrimaryLinkedPr(
      [
        { id: "ok", state: "approved" as const },
        { id: "changes", state: "changes-requested" as const },
        { id: "wait", state: "awaiting-review" as const },
      ],
      (item) => item.state,
    );
    expect(picked?.id).toBe("changes");
  });
});

describe("githubPrRowFromFeedback", () => {
  it("derives APPROVED from the latest human review activity", () => {
    const row = githubPrRowFromFeedback({
      url: "https://github.com/example/app/pull/273",
      state: "OPEN",
      self: "dev",
      repo: "example/app",
      activity: [
        { author: "reviewer", at: "2026-11-11T13:48:30Z", body: "", state: "COMMENTED", bot: false },
        { author: "reviewer", at: "2026-11-12T14:51:21Z", body: "", state: "APPROVED", bot: false },
        { author: "bot", at: "2026-11-12T15:00:00Z", body: "", state: "CHANGES_REQUESTED", bot: true },
      ],
      failedChecks: [],
    });
    expect(row?.number).toBe(273);
    expect(row?.reviewDecision).toBe("APPROVED");
    expect(row?.prState).toBe("open");
    expect(prReviewState(row)).toBe("approved");
  });
});
