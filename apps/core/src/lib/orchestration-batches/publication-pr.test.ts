import { afterEach, expect, it, vi } from "vitest";
import type { BatchMember } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { execGh } from "../gh-exec";
import { findPublishedPr } from "./publication";

vi.mock("../gh-exec", () => ({ execGh: vi.fn() }));

const member = { repo: { destination: "fixture/app", branch: "main" } } as BatchMember;
const restRow = { html_url: "https://github.com/fixture/app/pull/1", draft: false, state: "open", head: { ref: "feat", sha: "abc" }, base: { ref: "main" } };
const graphqlRow = { url: "https://github.com/fixture/app/pull/1", headRefName: "feat", headRefOid: "abc", baseRefName: "main", isDraft: false, state: "OPEN" };

afterEach(() => { vi.mocked(execGh).mockReset(); });

it("reconciles a published PR from the REST pulls bucket", async () => {
  vi.mocked(execGh).mockResolvedValueOnce({ stdout: JSON.stringify([restRow]), stderr: "" });
  await expect(findPublishedPr("/tmp", member, "feat", "abc")).resolves.toMatchObject({ url: "https://github.com/fixture/app/pull/1", isDraft: false, state: "OPEN" });
  expect(vi.mocked(execGh).mock.calls[0][0][0]).toBe("api");
  expect(String(vi.mocked(execGh).mock.calls[0][0][1])).toContain("repos/fixture/app/pulls?head=");
  expect(vi.mocked(execGh)).toHaveBeenCalledTimes(1);
});

it("falls back to gh pr list when REST fails for a non-transient reason", async () => {
  vi.mocked(execGh).mockRejectedValueOnce(new Error("HTTP 422: Validation Failed"));
  vi.mocked(execGh).mockResolvedValueOnce({ stdout: JSON.stringify([graphqlRow]), stderr: "" });
  await expect(findPublishedPr("/tmp", member, "feat", "abc")).resolves.toMatchObject({ url: "https://github.com/fixture/app/pull/1" });
  expect(vi.mocked(execGh).mock.calls[1][0][0]).toBe("pr");
});

it("does not burn GraphQL when REST is already rate limited", async () => {
  vi.mocked(execGh).mockRejectedValueOnce(new Error("HTTP 403: API rate limit already exceeded for user ID 6317960."));
  await expect(findPublishedPr("/tmp", member, "feat", "abc")).rejects.toThrow("rate limit");
  expect(vi.mocked(execGh)).toHaveBeenCalledTimes(1);
});
