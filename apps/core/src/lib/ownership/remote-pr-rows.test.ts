import { afterEach, expect, it, vi } from "vitest";
import { githubWaitIo, readGithubRateLimitReset } from "../orchestration-batches/github-wait";

const mocks = vi.hoisted(() => ({
  execGhJsonArray: vi.fn(),
  getGithubLogin: vi.fn(async () => "me"),
}));

vi.mock("../gh-exec", () => ({ execGhJsonArray: mocks.execGhJsonArray }));
vi.mock("../standup/github-merged", () => ({ getGithubLogin: mocks.getGithubLogin }));

import { loadRemotePrRows, REMOTE_PR_TTL_MS, resetRemotePrRowCache } from "./remote-pr-rows";

const repo = "owner/app";
const row = { number: 1, title: "Fix leak", url: "https://github.com/owner/app/pull/1" };
const rateLimit = new Error("GraphQL: API rate limit already exceeded for user ID 1.");

afterEach(() => {
  resetRemotePrRowCache();
  mocks.execGhJsonArray.mockReset();
  mocks.getGithubLogin.mockReset();
  mocks.getGithubLogin.mockResolvedValue("me");
  githubWaitIo.readRateLimitReset = readGithubRateLimitReset;
  vi.useRealTimers();
});

it("shares one in-flight GitHub request per repo", async () => {
  let finish!: (value: typeof row[]) => void;
  mocks.execGhJsonArray.mockReturnValue(new Promise<typeof row[]>((resolve) => { finish = resolve; }));
  const first = loadRemotePrRows(repo);
  const second = loadRemotePrRows(repo);
  expect(mocks.execGhJsonArray).toHaveBeenCalledTimes(1);
  finish([row]);
  expect((await first).rows).toEqual([row]);
  expect((await second).rows).toEqual([row]);
  expect(mocks.execGhJsonArray).toHaveBeenCalledTimes(1);
});

it("serves a cached list without calling GitHub", async () => {
  mocks.execGhJsonArray.mockResolvedValueOnce([row]);
  await loadRemotePrRows(repo);
  mocks.execGhJsonArray.mockClear();
  const again = await loadRemotePrRows(repo);
  expect(again.rows).toEqual([row]);
  expect(mocks.execGhJsonArray).not.toHaveBeenCalled();
});

it("caches a rate-limit failure, serves stale rows, and does not call gh until reset", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-10T16:00:00Z"));
  mocks.execGhJsonArray.mockResolvedValueOnce([row]);
  expect((await loadRemotePrRows(repo)).rows).toEqual([row]);

  vi.setSystemTime(new Date("2026-11-10T16:00:00Z").getTime() + REMOTE_PR_TTL_MS + 1);
  const reset = Date.now() + 10 * 60_000;
  githubWaitIo.readRateLimitReset = vi.fn(async () => reset);

  let reject!: (error: Error) => void;
  mocks.execGhJsonArray.mockReset();
  mocks.execGhJsonArray.mockReturnValue(new Promise<never>((_, no) => { reject = no; }));

  const stale = await loadRemotePrRows(repo);
  expect(stale.rows).toEqual([row]);
  expect(mocks.execGhJsonArray).toHaveBeenCalledTimes(1);

  reject(rateLimit);
  await vi.waitFor(() => expect(githubWaitIo.readRateLimitReset).toHaveBeenCalledTimes(1));

  mocks.execGhJsonArray.mockClear();
  const duringBackoff = await Promise.all([loadRemotePrRows(repo), loadRemotePrRows(repo)]);
  expect(duringBackoff[0]?.rows).toEqual([row]);
  expect(duringBackoff[1]?.rows).toEqual([row]);
  expect(mocks.execGhJsonArray).not.toHaveBeenCalled();
  expect(githubWaitIo.readRateLimitReset).toHaveBeenCalledTimes(1);
});
