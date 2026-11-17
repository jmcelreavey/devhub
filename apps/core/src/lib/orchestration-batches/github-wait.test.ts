import { afterEach, expect, it, vi } from "vitest";
import { BatchGithubWait, GITHUB_WAIT_CAP_MS, githubWaitIo, githubWaitPending, githubWaitSummary, isGithubWait, isGithubWaitCapExceeded, isTransientGithubError, readGithubRateLimitReset, resolveGithubRetryAt } from "./github-wait";

afterEach(() => {
  githubWaitIo.readRateLimitReset = readGithubRateLimitReset;
  vi.restoreAllMocks();
});

it("classifies rate limits, 5xx and network failures as transient, and leaves permanent errors alone", () => {
  expect(isTransientGithubError("GraphQL: API rate limit already exceeded for user ID 6317960.")).toBe(true);
  expect(isTransientGithubError("HTTP 403: You have exceeded a secondary rate limit")).toBe(true);
  expect(isTransientGithubError("HTTP 429: too many requests. Retry-After: 30")).toBe(true);
  expect(isTransientGithubError("HTTP 502: Bad Gateway")).toBe(true);
  expect(isTransientGithubError("ETIMEDOUT: request timed out")).toBe(true);
  expect(isTransientGithubError("Multiple matching PRs need manual reconciliation.")).toBe(false);
  expect(isTransientGithubError("The matching PR is closed or has a different head. Inspect it before retrying.")).toBe(false);
  expect(isTransientGithubError("hook failed before commit")).toBe(false);
  // A bare number or the word "timeout" in a real failure is not a GitHub outage.
  expect(isTransientGithubError("pre-commit failed: src/components/tout/tout.spec.tsx:563 expected 500 to be 200")).toBe(false);
  expect(isTransientGithubError("Jest: Exceeded timeout of 5000 ms for a test")).toBe(false);
});

it("uses the GitHub rate-limit reset for retryAt and falls back to backoff", async () => {
  const now = Date.parse("2026-11-10T15:33:32.000Z");
  const reset = Date.parse("2026-11-10T16:35:00.000Z");
  githubWaitIo.readRateLimitReset = vi.fn(async () => reset);
  expect(await resolveGithubRetryAt("GraphQL: API rate limit already exceeded for user ID 6317960.", undefined, now)).toBe(new Date(reset).toISOString());
  githubWaitIo.readRateLimitReset = vi.fn(async () => null);
  expect(await resolveGithubRetryAt("HTTP 502: Bad Gateway", undefined, now)).toBe(new Date(now + 60_000).toISOString());
  expect(await resolveGithubRetryAt("HTTP 502: Bad Gateway", { waitAttempt: 3 }, now)).toBe(new Date(now + 600_000).toISOString());
});

it("escalates after an hour of continuous transient failure unless a rate-limit reset is still in the future", () => {
  const now = Date.parse("2026-11-10T16:40:00.000Z");
  const started = new Date(now - GITHUB_WAIT_CAP_MS - 1).toISOString();
  expect(isGithubWaitCapExceeded({ waitStartedAt: started }, "HTTP 502: Bad Gateway", now)).toBe(true);
  expect(isGithubWaitCapExceeded({ waitStartedAt: started, retryAt: new Date(now + 60_000).toISOString() }, "GraphQL: API rate limit already exceeded", now)).toBe(false);
  expect(isGithubWaitCapExceeded({ waitStartedAt: new Date(now - 1_000).toISOString() }, "HTTP 502: Bad Gateway", now)).toBe(false);
});

it("describes a rate-limit wait without asking the owner to retry", () => {
  const retryAt = "2026-11-10T16:35:00.000Z";
  const summary = githubWaitSummary({ retryAt, detail: "GraphQL: API rate limit already exceeded for user ID 6317960." });
  expect(summary).toContain("Waiting for GitHub rate limit");
  expect(summary).toMatch(/resumes ~/);
  expect(isGithubWait(new BatchGithubWait(summary, retryAt))).toBe(true);
  expect(githubWaitPending({ operations: [{ key: "draft-pr:repo", state: "waiting", at: retryAt, retryAt: new Date(Date.now() + 60_000).toISOString() }] })).toBe(true);
  expect(githubWaitPending({ operations: [{ key: "draft-pr:repo", state: "waiting", at: retryAt, retryAt: new Date(Date.now() - 1_000).toISOString() }] })).toBe(false);
});
