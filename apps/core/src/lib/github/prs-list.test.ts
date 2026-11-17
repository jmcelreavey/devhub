import { expect, it, vi } from "vitest";
import type { GithubPrsApiPayload } from "../../../../../packages/shared/github/pr-types";

const mocks = vi.hoisted(() => ({
  cache: null as GithubPrsApiPayload | null,
  stale: null as GithubPrsApiPayload | null,
  prs: vi.fn(), metadata: vi.fn(),
  authenticated: vi.fn(async () => true),
}));
vi.mock("../integrations/screen-data", () => ({ githubScreen: { prs: mocks.prs, archived: async () => false, recentlyReviewed: async () => [] } }));
vi.mock("../gh-exec", () => ({ isGithubCliAuthenticated: mocks.authenticated, mapGithubCliError: () => ({ status: 500, error: "Unavailable" }) }));
vi.mock("../standup/github-merged", () => ({ getGithubLogin: async () => "me" }));
vi.mock("../notes/review-index-server", () => ({ reviewNoteActivityByPath: () => new Map() }));
vi.mock("./skipped-prs", () => ({ listSkippedPrs: () => [] }));
vi.mock("./linked-prs", () => ({ attachLinkedPrs: (payload: GithubPrsApiPayload) => payload, loadLinkedPrRefs: () => [] }));
vi.mock("./prs", () => ({
  readGithubPrsListCache: () => mocks.cache,
  readStaleGithubPrsListCache: () => mocks.stale ?? mocks.cache,
  writeGithubPrsListCache: (data: GithubPrsApiPayload) => { mocks.cache = data; },
  fetchPrListMetaByUrl: mocks.metadata,
  fetchPrFeedbackMeta: async () => new Map(),
}));
import { loadGithubPrsList, peekGithubPrsList } from "./prs-list";

it("shares initial searches and shows rows while slow detail checks continue", async () => {
  const row = { number: 1, title: "Review me", url: "https://github.com/me/repo/pull/1", repo: "me/repo" };
  mocks.prs.mockResolvedValue({ authored: [], reviews: [row] });
  let complete!: (value: Map<string, object>) => void;
  mocks.metadata.mockReturnValue(new Promise(resolve => { complete = resolve; }));
  const [work, notifications] = await Promise.all([loadGithubPrsList(), loadGithubPrsList()]);
  expect(mocks.prs).toHaveBeenCalledTimes(1);
  expect(mocks.prs).toHaveBeenCalledWith({ includeDetails: false });
  expect(work.reviews).toEqual([row]);
  expect(notifications.detailsState).toBe("pending");
  const details = loadGithubPrsList(true);
  complete(new Map());
  expect((await details).detailsState).toBe("ready");
});

it("peeks at the cached list without starting a GitHub fetch", () => {
  mocks.cache = {
    generatedAt: "2026-11-10T00:00:00.000Z", configured: true, authored: [], detailsState: "pending",
    reviews: [{ number: 1, title: "Review me", url: "https://github.com/me/repo/pull/1", repo: "me/repo" }], recentlyReviewed: [],
  };
  mocks.prs.mockClear();
  const peeked = peekGithubPrsList();
  expect(peeked?.reviews).toHaveLength(1);
  expect(peeked?.cached).toBe(true);
  expect(mocks.prs).not.toHaveBeenCalled();
  mocks.cache = null;
  expect(peekGithubPrsList()).toBeNull();
});

it("serves a cached list immediately without calling GitHub or gh auth", async () => {
  const row = { number: 1, title: "Review me", url: "https://github.com/me/repo/pull/1", repo: "me/repo" };
  mocks.cache = { generatedAt: "2026-11-10T00:00:00.000Z", configured: true, authored: [], detailsState: "ready", reviews: [row], recentlyReviewed: [] };
  mocks.stale = null;
  mocks.prs.mockClear();
  mocks.authenticated.mockClear();
  const payload = await loadGithubPrsList();
  expect(payload.reviews).toEqual([row]);
  expect(payload.cached).toBe(true);
  expect(mocks.prs).not.toHaveBeenCalled();
  expect(mocks.authenticated).not.toHaveBeenCalled();
});

it("serves a stale list immediately and refreshes GitHub in the background", async () => {
  const row = { number: 1, title: "Review me", url: "https://github.com/me/repo/pull/1", repo: "me/repo" };
  mocks.cache = null;
  mocks.stale = { generatedAt: "2026-11-10T00:00:00.000Z", configured: true, authored: [], detailsState: "ready", reviews: [row], recentlyReviewed: [] };
  let finish!: (value: { authored: []; reviews: typeof row[] }) => void;
  mocks.prs.mockReturnValue(new Promise<{ authored: []; reviews: typeof row[] }>(resolve => { finish = resolve; }));
  const payload = await loadGithubPrsList();
  expect(payload.reviews).toEqual([row]);
  expect(payload.stale).toBe(true);
  expect(payload.cached).toBe(true);
  expect(mocks.prs).toHaveBeenCalledTimes(1);
  finish({ authored: [], reviews: [{ ...row, title: "Fresh" }] });
  await vi.waitFor(() => expect(mocks.cache?.reviews[0]?.title).toBe("Fresh"));
});

it("starts a background refresh when refresh is requested, without blocking on GitHub", async () => {
  const row = { number: 1, title: "Review me", url: "https://github.com/me/repo/pull/1", repo: "me/repo" };
  mocks.cache = { generatedAt: "2026-11-10T00:00:00.000Z", configured: true, authored: [], detailsState: "ready", reviews: [row], recentlyReviewed: [] };
  mocks.stale = null;
  mocks.prs.mockClear();
  mocks.prs.mockReturnValue(new Promise(() => undefined));
  const payload = await loadGithubPrsList(false, true);
  expect(payload.reviews).toEqual([row]);
  expect(payload.cached).toBe(true);
  expect(mocks.prs).toHaveBeenCalledTimes(1);
});

it("keeps approved authored PRs available to merge and drops them from peer review queues", () => {
  const open = { number: 1, title: "Review me", url: "https://github.com/me/repo/pull/1", repo: "me/repo", reviewDecision: "REVIEW_REQUIRED" as const };
  const approved = { number: 2, title: "Approved", url: "https://github.com/me/repo/pull/2", repo: "me/repo", reviewDecision: "APPROVED" as const };
  const merged = { number: 3, title: "Merged", url: "https://github.com/me/repo/pull/3", repo: "me/repo", prState: "merged" as const };
  mocks.cache = {
    generatedAt: "2026-11-12T00:00:00.000Z",
    configured: true,
    authored: [open, approved, merged],
    reviews: [open, approved, merged],
    recentlyReviewed: [{ ...merged, reviewedAt: "2026-11-11T00:00:00.000Z" }],
    detailsState: "ready",
  };
  const peeked = peekGithubPrsList();
  expect(peeked?.authored).toEqual([open, approved]);
  expect(peeked?.reviews).toEqual([open]);
  expect(peeked?.reviewStates).toContainEqual(approved);
  expect(peeked?.recentlyReviewed).toEqual([{ ...merged, reviewedAt: "2026-11-11T00:00:00.000Z" }]);
  mocks.cache = null;
});
