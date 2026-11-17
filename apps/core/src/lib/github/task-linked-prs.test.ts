import { describe, expect, it, vi } from "vitest";
import type { GithubPrRow, GithubPrsApiPayload } from "../../../../../packages/shared/github/pr-types";
import type { LinkedPrRef } from "./linked-prs";
import type { PrListMeta, PrListMetaLookup } from "./prs";
import {
  TASK_LINKED_PR_LIMIT,
  carryHiddenLinkedRows,
  missingLinkedPrRefs,
  resolveTaskLinkedPrs,
  rowFromLinkedMeta,
} from "./task-linked-prs";

const approvedRef: LinkedPrRef = {
  url: "https://github.com/example/app/pull/273",
  repo: "example/app",
  number: 273,
  title: "Task-linked PR",
  sources: ["task"],
};
const listed: GithubPrRow = {
  repo: "example/app",
  number: 1,
  title: "Already in the authored list",
  url: "https://github.com/example/app/pull/1",
  prState: "open",
  reviewDecision: "REVIEW_REQUIRED",
};
const listedRef: LinkedPrRef = {
  url: listed.url,
  repo: listed.repo,
  number: listed.number,
  sources: ["task"],
};

function payload(overrides: Partial<GithubPrsApiPayload> = {}): GithubPrsApiPayload {
  return {
    authored: [listed],
    reviews: [],
    recentlyReviewed: [],
    configured: true,
    ...overrides,
  };
}

function metaLookup(entries: Array<[string, Partial<PrListMeta>]>, extra?: { warning?: string; rateLimited?: boolean }): PrListMetaLookup {
  const map: PrListMetaLookup = new Map(
    entries.map(([url, meta]) => [
      url,
      {
        draft: false,
        approved: false,
        checks: "none",
        checkCounts: { passed: 0, failed: 0, pending: 0 },
        ...meta,
      } as PrListMeta,
    ]),
  );
  if (extra?.warning) map.warning = extra.warning;
  if (extra?.rateLimited) map.rateLimited = true;
  return map;
}

describe("missingLinkedPrRefs", () => {
  it("skips PRs already in the list payload and caps the remainder", () => {
    const extras: LinkedPrRef[] = Array.from({ length: 60 }, (_, index) => ({
      url: `https://github.com/example/app/pull/${100 + index}`,
      repo: "example/app",
      number: 100 + index,
      sources: ["task"],
    }));
    const missing = missingLinkedPrRefs([listedRef, approvedRef, ...extras], payload());
    expect(missing.map((ref) => ref.url)).not.toContain(listed.url);
    expect(missing[0]?.url).toBe(approvedRef.url);
    expect(missing).toHaveLength(TASK_LINKED_PR_LIMIT);
  });
});

describe("rowFromLinkedMeta", () => {
  it("maps an approved open PR without inventing a row when meta is missing", () => {
    expect(rowFromLinkedMeta(approvedRef, undefined)).toBeNull();
    const row = rowFromLinkedMeta(approvedRef, {
      draft: false,
      approved: true,
      reviewDecision: "APPROVED",
      checks: "passing",
      checkCounts: { passed: 1, failed: 0, pending: 0 },
      feedback: {
        url: approvedRef.url,
        state: "OPEN",
        self: "me",
        activity: [],
        failedChecks: [],
      },
    });
    expect(row).toMatchObject({
      url: approvedRef.url,
      repo: "example/app",
      number: 273,
      prState: "open",
      reviewDecision: "APPROVED",
      approved: true,
    });
  });
});

describe("resolveTaskLinkedPrs", () => {
  it("fetches a missing approved PR and merges it into taskLinked", async () => {
    const fetchMeta = vi.fn(async (rows: GithubPrRow[]) => {
      expect(rows.map((row) => row.url)).toEqual([approvedRef.url]);
      return metaLookup([
        [
          approvedRef.url,
          {
            approved: true,
            reviewDecision: "APPROVED",
            feedback: { url: approvedRef.url, state: "OPEN", self: "me", activity: [], failedChecks: [] },
          },
        ],
      ]);
    });
    const rows = await resolveTaskLinkedPrs({
      payload: payload(),
      refs: [listedRef, approvedRef],
      previous: [],
      fetchMeta,
    });
    expect(fetchMeta).toHaveBeenCalledOnce();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ url: approvedRef.url, reviewDecision: "APPROVED", prState: "open" });
  });

  it("does not refetch PRs already in the list payload", async () => {
    const fetchMeta = vi.fn(async () => metaLookup([]));
    const rows = await resolveTaskLinkedPrs({
      payload: payload(),
      refs: [listedRef],
      previous: [],
      fetchMeta,
    });
    expect(fetchMeta).not.toHaveBeenCalled();
    expect(rows).toEqual([]);
  });

  it("skips the GitHub call when rate-limited and keeps the previous row", async () => {
    const previous: GithubPrRow[] = [
      { repo: "example/app", number: 273, title: "Cached", url: approvedRef.url, reviewDecision: "APPROVED", prState: "open" },
    ];
    const fetchMeta = vi.fn(async () => metaLookup([]));
    const rows = await resolveTaskLinkedPrs({
      payload: payload(),
      refs: [approvedRef],
      previous,
      fetchMeta,
      rateLimited: true,
    });
    expect(fetchMeta).not.toHaveBeenCalled();
    expect(rows).toEqual(previous);
  });

  it("keeps the previous row when the lookup itself is rate-limited, without inventing awaiting-review", async () => {
    const previous: GithubPrRow[] = [
      { repo: "example/app", number: 273, title: "Cached", url: approvedRef.url, reviewDecision: "APPROVED", prState: "open" },
    ];
    const fetchMeta = vi.fn(async () =>
      metaLookup([], { warning: "API rate limit exceeded", rateLimited: true }),
    );
    const rows = await resolveTaskLinkedPrs({
      payload: payload(),
      refs: [approvedRef],
      previous,
      fetchMeta,
    });
    expect(rows).toEqual(previous);
    expect(rows.some((row) => row.reviewDecision === "REVIEW_REQUIRED" || (!row.reviewDecision && row.prState === "open"))).toBe(false);
  });

  it("caps the GraphQL batch at 50 refs", async () => {
    const refs: LinkedPrRef[] = Array.from({ length: 60 }, (_, index) => ({
      url: `https://github.com/example/app/pull/${200 + index}`,
      repo: "example/app",
      number: 200 + index,
      sources: ["task"],
    }));
    const fetchMeta = vi.fn(async (rows: GithubPrRow[]) => {
      expect(rows).toHaveLength(TASK_LINKED_PR_LIMIT);
      return metaLookup(
        rows.map((row) => [
          row.url,
          {
            reviewDecision: "REVIEW_REQUIRED" as const,
            feedback: { url: row.url, state: "OPEN", self: "me", activity: [], failedChecks: [] },
          },
        ]),
      );
    });
    const rows = await resolveTaskLinkedPrs({
      payload: payload({ authored: [] }),
      refs,
      previous: [],
      fetchMeta,
    });
    expect(fetchMeta).toHaveBeenCalledOnce();
    expect(rows).toHaveLength(TASK_LINKED_PR_LIMIT);
  });
});

describe("carryHiddenLinkedRows", () => {
  it("keeps an approved authored PR in taskLinked without refetching it", async () => {
    const approved: GithubPrRow = {
      repo: "example/app",
      number: 273,
      title: "Task-linked PR",
      url: approvedRef.url,
      prState: "open",
      reviewDecision: "APPROVED",
      approved: true,
      checks: "passing",
    };
    const hidden = carryHiddenLinkedRows(
      [listedRef, approvedRef],
      [listed, approved],
      (row) => row.reviewDecision === "APPROVED" || row.prState === "merged" || row.prState === "closed",
    );
    expect(hidden).toEqual([approved]);
    const fetchMeta = vi.fn(async () => metaLookup([]));
    const rows = await resolveTaskLinkedPrs({
      payload: payload({ authored: [listed] }),
      refs: [listedRef, approvedRef],
      previous: [],
      knownRows: hidden,
      fetchMeta,
    });
    expect(fetchMeta).not.toHaveBeenCalled();
    expect(rows).toEqual([approved]);
  });
});
