import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getAutoPrReviewRecord, pruneStaleAutoPrReviews, recordAutoPrReviewStart } from "./auto-pr-review-state";
import { runAutoPrReview } from "./auto-pr-review";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "manual-pr-review-"));
  vi.stubEnv("DEVHUB_CHECKOUT_DEV", "1");
  vi.stubEnv("DEVHUB_APP_DATA", root);
  vi.stubEnv("NOTES_DIR", path.join(root, "notes"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it("preserves explicitly queued reviews when the automatic queue is pruned", async () => {
  const row = { repo: "other/service", number: 42, url: "https://github.com/other/service/pull/42", title: "Review me", updatedAt: "" };
  await recordAutoPrReviewStart({ ...row, manual: true });
  await recordAutoPrReviewStart({ ...row, url: "https://github.com/other/service/pull/43", number: 43 });
  await pruneStaleAutoPrReviews([]);
  expect(getAutoPrReviewRecord(row.url)?.manual).toBe(true);
  expect(getAutoPrReviewRecord("https://github.com/other/service/pull/43")).toBeUndefined();
});

it("only bypasses automatic repository filters for the explicitly selected PR", async () => {
  const row = { repo: "other/service", number: 42, url: "https://github.com/other/service/pull/42", title: "Review me", draft: false };
  const reviews = [row, { ...row, number: 43, url: "https://github.com/other/service/pull/43" }];
  const result = await runAutoPrReview({ reviews, targetUrl: row.url, allowlist: new Set(["owned/app"]), dryRun: true });
  expect(result.candidates?.map(candidate => candidate.row.url)).toEqual([row.url]);
  const started = await runAutoPrReview({ reviews, targetUrl: row.url, allowlist: new Set(["owned/app"]), startReview: async () => ({}) });
  expect(started.started.map(review => review.url)).toEqual([row.url]);
  expect(getAutoPrReviewRecord(row.url)?.manual).toBe(true);
  const draft = await runAutoPrReview({ reviews: [{ ...row, draft: true }], targetUrl: row.url, dryRun: true });
  expect(draft.candidates).toEqual([]);
  expect(draft.skipped[0]?.reason).toBe("draft");
});
