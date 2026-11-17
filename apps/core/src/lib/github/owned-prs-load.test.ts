import { describe, expect, it } from "vitest";
import type { RepoPrRadarRow } from "../../../../../packages/shared/repos/ownership-types";
import { isOpenUnapprovedPr } from "../../../../../packages/shared/ui-lib/github/actionable-prs";
import { reviewDecisionFromRadar, toOwnedPrRow } from "./owned-prs-load";

function radar(overrides: Partial<RepoPrRadarRow> & Pick<RepoPrRadarRow, "number" | "title">): RepoPrRadarRow {
  return {
    url: `https://github.com/acme/app/pull/${overrides.number}`,
    author: { login: "dev", avatarUrl: null },
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-12T00:00:00.000Z",
    isDraft: false,
    files: [],
    domains: [],
    team: "",
    review: { mineRequested: false, reviewedBy: [], nobodyLooking: true, decision: "REVIEW_REQUIRED" },
    checks: "passing",
    stale: false,
    uncoveredPaths: [],
    ...overrides,
  };
}

describe("toOwnedPrRow", () => {
  it("copies the radar review decision onto the owned PR row", () => {
    const row = toOwnedPrRow("acme/app", radar({ number: 1, title: "Open", review: { mineRequested: false, reviewedBy: [], nobodyLooking: true, decision: "CHANGES_REQUESTED" } }));
    expect(row.reviewDecision).toBe("CHANGES_REQUESTED");
    expect(isOpenUnapprovedPr(row)).toBe(true);
  });

  it("drops an approved owned PR after mapping, and keeps a draft without a decision", () => {
    const approved = toOwnedPrRow("acme/app", radar({ number: 2, title: "Signed off", review: { mineRequested: false, reviewedBy: ["me"], nobodyLooking: false, decision: "APPROVED" } }));
    const draft = toOwnedPrRow("acme/app", radar({ number: 3, title: "WIP", isDraft: true, review: { mineRequested: false, reviewedBy: [], nobodyLooking: true, decision: null } }));
    expect(reviewDecisionFromRadar("APPROVED")).toBe("APPROVED");
    expect(reviewDecisionFromRadar(null)).toBeUndefined();
    expect([approved, draft].filter(isOpenUnapprovedPr)).toEqual([expect.objectContaining({ number: 3, draft: true })]);
  });
});
