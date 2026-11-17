import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fetchMyGithubPrs } from "./prs";

let root: string;
let rows: Array<Record<string, unknown>>;
let assignedRows: Array<Record<string, unknown>> | undefined;
function save(errors = false, reviewErrors = errors) {
  const response = (nodes: Array<Record<string, unknown>>) => ({ data: { viewer: { login: "me" }, search: { nodes } }, ...(errors ? { errors: [{ message: "Review state unavailable" }] } : {}) });
  fs.writeFileSync(path.join(root, "fixture.json"), JSON.stringify(response(rows)));
  fs.writeFileSync(path.join(root, "assigned.json"), JSON.stringify(response(assignedRows ?? rows)));
  fs.writeFileSync(path.join(root, "reviews.json"), JSON.stringify({ data: { viewer: { login: "me" }, search: { nodes: rows } }, ...(reviewErrors ? { errors: [{ message: "Review state unavailable" }] } : {}) }));
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "github-pr-search-"));
  assignedRows = undefined;
  rows = [{ number: 269, title: "Approved change", url: "https://github.com/acme/app/pull/269", repository: { nameWithOwner: "acme/app" },
    createdAt: "2026-11-10T12:00:00Z", updatedAt: "2026-11-13T12:00:00Z", author: { login: "reviewer", avatarUrl: "https://example.com/avatar" },
    state: "OPEN", isDraft: false, headRefOid: "a".repeat(40), reviewDecision: "APPROVED", mergeable: "CONFLICTING", latestOpinionatedReviews: { nodes: [{ state: "APPROVED" }] } }];
  vi.stubEnv("PATH", root + path.delimiter + process.env.PATH);
  vi.stubEnv("NOTES_DIR", path.join(root, "notes"));
  vi.stubEnv("DEVHUB_PR_SEARCH_FIXTURE", root);
  fs.writeFileSync(path.join(root, "gh"), `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const root = process.env.DEVHUB_PR_SEARCH_FIXTURE;
fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify(process.argv.slice(2)) + '\\n');
const file = process.argv.some(arg => arg.startsWith('q=assignee:')) ? 'assigned.json' : process.argv.some(arg => arg.startsWith('q=review-requested:')) ? 'reviews.json' : 'fixture.json';
process.stdout.write(fs.readFileSync(path.join(root, file), 'utf8'));
`, { mode: 0o700 });
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

it("returns approval and viewer identity in the initial request, without waiting for detail enrichment", async () => {
  save();
  const result = await fetchMyGithubPrs({ includeDetails: false });
  expect(result.viewerLogin).toBe("me");
  expect(result.reviews[0]).toMatchObject({ reviewDecision: "APPROVED", approved: true, mergeable: "CONFLICTING", headSha: "a".repeat(40), prState: "open" });
  const calls = fs.readFileSync(path.join(root, "calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]);
  expect(calls).toHaveLength(3);
  for (const args of calls) {
    expect(args).toContain("graphql");
    expect(args.some((arg) => arg.startsWith("query=") && arg.includes("reviewDecision") && arg.includes("headRefOid"))).toBe(true);
  }
  rows[0]!.headRefOid = "b".repeat(40);
  rows[0]!.mergeable = "MERGEABLE";
  save();
  expect((await fetchMyGithubPrs({ includeDetails: false })).reviews[0]).toMatchObject({ approved: true, reviewDecision: "APPROVED", mergeable: "MERGEABLE", headSha: "b".repeat(40) });
});

it("keeps assignee-only PRs outside owned repos separate from automatic review requests", async () => {
  assignedRows = [{ ...rows[0], number: 42, url: "https://github.com/other/service/pull/42", repository: { nameWithOwner: "other/service" } }];
  save();
  const result = await fetchMyGithubPrs({ includeDetails: false });
  expect(result.assigned?.map(row => row.url)).toEqual([rows[0]!.url, assignedRows[0]!.url]);
  expect(result.reviews.map(row => row.url)).toEqual([rows[0]!.url]);
});

it("uses standing approvals only when GitHub has no required-review decision", async () => {
  rows[0]!.reviewDecision = null;
  save();
  expect((await fetchMyGithubPrs({ includeDetails: false })).reviews[0]?.approved).toBe(true);
  rows[0]!.reviewDecision = "REVIEW_REQUIRED";
  save();
  expect((await fetchMyGithubPrs({ includeDetails: false })).reviews[0]).toMatchObject({ reviewDecision: "REVIEW_REQUIRED", approved: false });
});

it("fails a partial review-state response instead of relabelling approved PRs as awaiting review", async () => {
  save(true);
  await expect(fetchMyGithubPrs({ includeDetails: false })).rejects.toThrow("GitHub couldn't load PR review states");
});

it("keeps authored and assigned PRs when the review-request search fails", async () => {
  save(false, true);
  const result = await fetchMyGithubPrs({ includeDetails: false });
  expect(result.authored[0]?.url).toBe(rows[0]!.url);
  expect(result.assigned?.[0]?.url).toBe(rows[0]!.url);
  expect(result.reviews).toEqual([]);
  expect(result.sourceErrors?.reviews).toBeTruthy();
  expect(result.sourceErrors?.authored).toBeUndefined();
});

it("treats successful empty searches as an empty list without errors", async () => {
  rows = [];
  save();
  const result = await fetchMyGithubPrs({ includeDetails: false });
  expect(result).toMatchObject({ authored: [], reviews: [], assigned: [] });
  expect(result.sourceErrors).toBeUndefined();
});
