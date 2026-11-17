import { afterEach, expect, it, vi } from "vitest";
import { getJiraSourceContext } from "./client";

vi.mock("./env", () => ({ getResolvedJiraEnv: () => ({ domain: "fixture.invalid" }), apiBase: () => "https://fixture.invalid/rest/api/3", authHeader: () => "fixture", jsonHeaders: () => ({}) }));
afterEach(() => vi.unstubAllGlobals());
const text = (value: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: value }] }] });
it("recovers every comment page and full description without silently acknowledging shortened context", async () => {
  const description = "d".repeat(100_001), comments = Array.from({ length: 21 }, (_, id) => ({ id: String(id), body: text("c".repeat(20_001)), author: { displayName: "Fixture" } }));
  const fetcher = vi.fn(async (url: string) => {
    if (!url.includes("/comment?")) return Response.json({ fields: { summary: "Fixture", description: text(description), comment: { comments: comments.slice(0, 2), total: comments.length } } });
    const start = Number(new URL(url).searchParams.get("startAt"));
    return Response.json({ total: comments.length, comments: comments.slice(start, start + 10) });
  });
  vi.stubGlobal("fetch", fetcher);
  const source = await getJiraSourceContext("FAKE-1");
  expect(source.description).toBe(description);
  expect(source.comments).toHaveLength(21);
  expect(source.comments.every((comment) => comment.text.length === 20_001)).toBe(true);
  expect(source.truncated).toBe(false);
  expect(fetcher.mock.calls.map(([url]) => url).filter((url) => url.includes("/comment?")).map((url) => new URL(url).searchParams.get("startAt"))).toEqual(["0", "10", "20"]);
});
it.each(["missing-total", "failed-page", "duplicate"])("blocks incomplete required context: %s", async (failure) => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!url.includes("/comment?")) return Response.json({ fields: { description: null, comment: { comments: [], ...(failure === "missing-total" ? {} : { total: 2 }) } } });
    if (failure === "failed-page") return new Response("unavailable", { status: 503 });
    return Response.json({ total: 2, comments: [{ id: "same", body: text("one") }, { id: "same", body: text("two") }] });
  }));
  await expect(getJiraSourceContext("FAKE-1")).rejects.toThrow(/required|recover all|incomplete/i);
});
