import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { githubProvider } from "./github";
import { clearGithubUserCache } from "./github-write";
import { writeNow } from "./write-store";
import { WriteInputSchema } from "./write-types";
import { previewGithubMerge } from "./github-review-threads";
import { directOutcome, integrationFailure } from "./write-api";
import { resolvePrMergeConflicts } from "../github/resolve-merge-conflicts";

const sha = "a".repeat(40);
const input = { action: "pr.merge", provider: "github", account: "default", ref: { provider: "github", account: "default", kind: "pr", id: "acme/app/12" }, expectedHeadSha: sha };
const provider = { ...githubProvider, accounts: () => [{ provider: "github", id: "default", label: "Fixture" }] };
let root: string;
let pr: Record<string, unknown>;
let mutationError: boolean;
let threads: Array<Record<string, unknown>>;
let afterResolution: Record<string, unknown> | undefined;
let threadError: boolean;
const calls = () => fs.readFileSync(path.join(root, "calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { query?: string; variables?: { input: { expectedHeadOid: string; mergeMethod?: string } } });
function saveFixture() { fs.writeFileSync(path.join(root, "fixture.json"), JSON.stringify({ pr, mutationError, threads, afterResolution, threadError })); }
function merge(idempotencyKey?: string, change: Record<string, unknown> = {}) {
  saveFixture();
  return writeNow({ ...input, ...change }, "default", AbortSignal.timeout(10000), { root: path.join(root, "writes"), provider: () => provider, idempotencyKey });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "github-merge-"));
  pr = {
    id: "PR_fixture", number: 12, title: "Approved change", url: "https://github.com/acme/app/pull/12", state: "OPEN", isDraft: false,
    headRefOid: sha, headRefName: "feature", baseRefName: "main", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED",
    latestOpinionatedReviews: { nodes: [{ state: "APPROVED" }] }, isMergeQueueEnabled: false, isInMergeQueue: false, autoMergeRequest: null,
    repository: { squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: true, autoMergeAllowed: true },
  };
  mutationError = false;
  threadError = false;
  threads = [];
  afterResolution = undefined;
  clearGithubUserCache();
  vi.stubEnv("DEVHUB_MERGE_FIXTURE", root);
  vi.stubEnv("PATH", root + path.delimiter + process.env.PATH);
  // A fake external GitHub CLI keeps the real transport, schema and write ledger in the test.
  fs.writeFileSync(path.join(root, "gh"), `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const root = process.env.DEVHUB_MERGE_FIXTURE;
const fixture = JSON.parse(fs.readFileSync(path.join(root, 'fixture.json'), 'utf8'));
let body = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => body += chunk);
process.stdin.on('end', () => {
 const request = body ? JSON.parse(body) : {};
 fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify(request) + '\\n');
 let result;
 if (process.argv.includes('user')) result = { login: 'fixture', id: 1 };
 else if (process.argv.includes('repos/acme/app/pulls/12')) result = { number: 12, node_id: 'PR_fixture', title: 'Approved change', body: '', html_url: fixture.pr.url, state: 'open', draft: false, updated_at: '2026-11-13', head: { sha: fixture.pr.headRefOid, ref: 'feature' }, base: { sha: 'b'.repeat(40), ref: 'main' } };
  else if (request.query.includes('reviewThreads(first:100')) {
    const start = Number(request.variables.after || 0), end = start + 100;
    result = { data: { repository: { pullRequest: { headRefOid: fixture.pr.headRefOid, reviewThreads: { nodes: fixture.threads.slice(start, end), pageInfo: { hasNextPage: end < fixture.threads.length, endCursor: end < fixture.threads.length ? String(end) : null } } } } } };
  }
  else if (request.query.startsWith('query')) result = { data: { node: fixture.pr } };
  else if (request.query.includes('resolveReviewThread')) {
    if (fixture.threadError) result = { errors: [{ message: 'Permission changed' }] };
    else {
      const thread = fixture.threads.find(thread => thread.id === request.variables.input.threadId);
      thread.isResolved = true;
      Object.assign(fixture.pr, fixture.afterResolution);
      fs.writeFileSync(path.join(root, 'fixture.json'), JSON.stringify(fixture));
      result = { data: { result: { thread: { id: thread.id, isResolved: true } } } };
    }
  }
 else if (fixture.mutationError) result = { errors: [{ message: 'Head changed or branch rules rejected the request' }] };
 else if (request.query.includes('enqueuePullRequest')) result = { data: { result: { mergeQueueEntry: { id: 'queue-1' } } } };
 else result = { data: { result: { pullRequest: { url: fixture.pr.url, state: request.query.includes('enablePullRequestAutoMerge') ? 'OPEN' : 'MERGED', autoMergeRequest: request.query.includes('enablePullRequestAutoMerge') ? { enabledAt: '2026-11-13' } : null } } } };
 process.stdout.write(JSON.stringify(result));
});
`, { mode: 0o700 });
});
afterEach(() => { vi.unstubAllEnvs(); clearGithubUserCache(); fs.rmSync(root, { recursive: true, force: true }); });

it.each([
  [false, "CLEAN", "mergePullRequest", "Merged PR"],
  [true, "CLEAN", "enqueuePullRequest", "Added PR to the merge queue"],
  [false, "BLOCKED", "enablePullRequestAutoMerge", "Auto-merge enabled"],
  [true, "BLOCKED", "enablePullRequestAutoMerge", "Auto-merge enabled"],
] as const)("respects queue=%s and state=%s, pins HEAD and records a confirmed result", async (queue, state, operation, detail) => {
  pr.isMergeQueueEnabled = queue; pr.mergeStateStatus = state;
  const { result } = await merge("once");
  expect(result.state).toBe("succeeded");
  expect(result.detail).toContain(detail);
  const mutation = calls().find((call) => call.query?.startsWith("mutation"))!;
  expect(mutation.query).toContain(`result:${operation}`);
  expect(mutation.variables?.input.expectedHeadOid).toBe(sha);
  expect(mutation.variables?.input.mergeMethod).toBe(queue ? undefined : "SQUASH");
  await merge("once");
  expect(calls().filter((call) => call.query?.startsWith("mutation"))).toHaveLength(1);
});

it.each([
  { state: "CLOSED" }, { isDraft: true }, { headRefOid: "c".repeat(40) },
  { reviewDecision: "CHANGES_REQUESTED", latestOpinionatedReviews: { nodes: [{ state: "CHANGES_REQUESTED" }] } },
  { reviewDecision: "REVIEW_REQUIRED" }, { reviewDecision: "CHANGES_REQUESTED" },
  { isInMergeQueue: true }, { autoMergeRequest: { enabledAt: "2026-11-13" } },
  { mergeable: "CONFLICTING" }, { mergeStateStatus: "UNKNOWN" },
  { mergeStateStatus: "BLOCKED", repository: { squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: true, autoMergeAllowed: false } },
])("rejects unsafe or stale PR state before any mutation: %j", async (change) => {
  Object.assign(pr, change);
  await expect(merge()).rejects.toMatchObject({ kind: "conflict" });
  expect(calls().some((call) => call.query?.startsWith("mutation"))).toBe(false);
});

it("retains unconfirmed outcomes without replaying the mutation", async () => {
  mutationError = true;
  expect((await merge("uncertain")).result.state).toBe("unknown");
  expect((await merge("uncertain")).result.state).toBe("unknown");
  expect(calls().filter((call) => call.query?.startsWith("mutation"))).toHaveLength(1);
});

it.each([{ mergeable: "CONFLICTING" }, { mergeStateStatus: "DIRTY" }])("identifies actual merge conflicts for chat recovery: %j", async (change) => {
  Object.assign(pr, change);
  const error = await merge().catch((error: unknown) => error);
  expect(error).toMatchObject({ kind: "conflict", code: "merge-conflicts" });
  expect(await integrationFailure(error).json()).toMatchObject({ code: "merge-conflicts" });
  expect(calls().some((call) => call.query?.startsWith("mutation"))).toBe(false);
});

it.each([{ mergeable: "CONFLICTING", headRefOid: "c".repeat(40) }, { mergeable: "CONFLICTING", reviewDecision: "REVIEW_REQUIRED" }, { mergeStateStatus: "UNKNOWN" }])("refuses conflict recovery for stale approval, HEAD or unknown state: %j", async (change) => {
  Object.assign(pr, change);
  saveFixture();
  const error = await resolvePrMergeConflicts({ repo: "acme/app", number: 12, expectedHeadSha: sha }, "http://fixture", AbortSignal.timeout(10000)).catch((error: unknown) => error);
  expect(error).toMatchObject({ kind: "conflict", code: undefined });
  expect(calls().some((call) => call.query?.startsWith("mutation"))).toBe(false);
});

it("validates native provider, account, reference and commit boundaries", () => {
  expect(WriteInputSchema.safeParse(input).success).toBe(true);
  for (const change of [{ provider: "jira" }, { expectedHeadSha: "--admin" }, { ref: { ...input.ref, account: "other" } }, { ref: { ...input.ref, id: "../app/12" } }]) {
    expect(WriteInputSchema.safeParse({ ...input, ...change }).success).toBe(false);
  }
  expect(WriteInputSchema.safeParse({ ...input, expectedHeadSha: undefined, resolveThreads: [{ id: "thread-1", revision: "a".repeat(64) }] }).success).toBe(false);
});

function unresolvedThread(id = "thread-1") {
  return { id, isResolved: false, viewerCanResolve: true, path: "src/app.ts", line: 12,
    comments: { totalCount: 1, nodes: [{ author: { login: "reviewer" }, body: "Handle this case", url: "https://github.com/acme/app/pull/12#discussion_r1" }] },
    latestComment: { nodes: [{ id: "comment-1", updatedAt: "2026-11-13T12:00:00Z" }] } };
}

async function consent() {
  saveFixture();
  const preview = await previewGithubMerge("default", "acme/app", 12, { signal: AbortSignal.timeout(10000) });
  return preview.threads.map(({ id, revision }) => ({ id, revision }));
}

it("checks review threads beyond the first page, including resolved conversations", async () => {
  threads = Array.from({ length: 100 }, (_, index) => ({ ...unresolvedThread(`resolved-${index}`), isResolved: true }));
  threads.push(unresolvedThread("last-page"));
  const selection = await consent();
  expect(selection.map((thread) => thread.id)).toEqual(["last-page"]);
  await expect(merge()).rejects.toMatchObject({ kind: "conflict" });
  expect(calls().some((call) => call.query?.startsWith("mutation"))).toBe(false);
});

it("never resolves or merges unresolved threads without consent", async () => {
  threads = [unresolvedThread()];
  await expect(merge()).rejects.toMatchObject({ kind: "conflict" });
  expect(calls().some((call) => call.query?.startsWith("mutation"))).toBe(false);
});

it("resolves only confirmed conversations, rechecks state and then merges", async () => {
  threads = [unresolvedThread()];
  pr.mergeStateStatus = "BLOCKED";
  afterResolution = { mergeStateStatus: "CLEAN" };
  const { result } = await merge("resolve-once", { resolveThreads: await consent() });
  expect(result.state).toBe("succeeded");
  expect(result.detail).toContain("Resolved 1 review thread. Merged PR");
  const mutations = calls().filter((call) => call.query?.startsWith("mutation"));
  expect(mutations).toHaveLength(2);
  expect(mutations[0]?.query).toContain("resolveReviewThread");
  expect(mutations[1]?.query).toContain("mergePullRequest");
});

it.each(["reply", "new-thread", "permission"])("rejects %s changes after the dialog, before any mutation", async (change) => {
  threads = [unresolvedThread()];
  const resolveThreads = await consent();
  if (change === "reply") threads[0]!.latestComment = { nodes: [{ id: "comment-2", updatedAt: "2026-11-13T13:00:00Z" }] };
  if (change === "new-thread") threads.push(unresolvedThread("thread-2"));
  if (change === "permission") threads[0]!.viewerCanResolve = false;
  await expect(merge(undefined, { resolveThreads })).rejects.toMatchObject({ kind: "conflict" });
  expect(calls().some((call) => call.query?.startsWith("mutation"))).toBe(false);
});

it.each([{ headRefOid: "c".repeat(40) }, { reviewDecision: "REVIEW_REQUIRED" }])("does not merge if state changes during thread resolution: %j", async (change) => {
  threads = [unresolvedThread()];
  afterResolution = change;
  const { result } = await merge(undefined, { resolveThreads: await consent() });
  expect(result.state).toBe("failed");
  expect(result.detail).toContain("Review threads were resolved. Merge was not requested");
  expect(calls().filter((call) => call.query?.startsWith("mutation"))).toHaveLength(1);
});

it("stops if resolution is unconfirmed and never replays an uncertain attempt", async () => {
  threads = [unresolvedThread()];
  threadError = true;
  const change = { resolveThreads: await consent() };
  expect((await merge("thread-failure", change)).result.state).toBe("unknown");
  expect((await merge("thread-failure", change)).result.state).toBe("unknown");
  const mutations = calls().filter((call) => call.query?.startsWith("mutation"));
  expect(mutations).toHaveLength(1);
  expect(mutations[0]?.query).toContain("resolveReviewThread");
});

it("preserves the conflict recovery code if conflicts appear during review-thread resolution", async () => {
  threads = [unresolvedThread()];
  afterResolution = { mergeable: "CONFLICTING" };
  const outcome = await merge(undefined, { resolveThreads: await consent() });
  expect(outcome.result).toMatchObject({ state: "failed", code: "merge-conflicts" });
  expect(await directOutcome(outcome, {}).json()).toMatchObject({ outcome: "failed", result: { code: "merge-conflicts" } });
  expect(calls().filter((call) => call.query?.startsWith("mutation"))).toHaveLength(1);
});
