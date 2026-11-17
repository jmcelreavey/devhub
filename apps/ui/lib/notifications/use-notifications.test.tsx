/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { NotificationsFeed, Notification } from "@shared/notifications/types";

const live = vi.hoisted(() => ({
  profile: { data: { active: "work" } as { active: string } | undefined, error: undefined as Error | undefined, mutate: vi.fn() },
  feed: {
    data: undefined as NotificationsFeed | undefined,
    error: undefined as Error | undefined,
    mutate: vi.fn(),
  },
}));

vi.mock("@/lib/hooks/use-fetch", () => ({
  useLive: (key: string | null) => key?.startsWith("/api/tasks/profiles") ? live.profile : live.feed,
}));

import { applyNotificationOverrides, useNotifications } from "./use-notifications";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  live.feed.mutate.mockReset();
  live.profile.mutate.mockReset();
});

const item = (id: string, extra?: Partial<Notification>): Notification => ({
  id, version: `v-${id}`, source: "agent", severity: "action", title: id, link: `/work?task=${id}`,
  createdAt: "2026-11-10T12:00:00.000Z", read: false, dismissed: false, ...extra,
});

const feedOf = (...items: Notification[]): NotificationsFeed => ({
  items, unread: items.filter(entry => !entry.read && !entry.dismissed).length,
  urgent: items.filter(entry => entry.severity === "urgent" && !entry.dismissed).length,
  ownedReposOnly: false,
  sourcePrefs: { github: true, ci: true, agent: true, plugin: true, datadog: true },
  sources: { github: "ok", ci: "ok", agent: "ok", datadog: "off", plugin: "ok", "plugin-trust": "ok" },
});

it("keeps dismissed rows hidden when a later poll returns the original unread feed", () => {
  const initial = feedOf(item("a"), item("b"), item("c"));
  const overrides = new Map([
    ["a", { version: "v-a", action: "dismiss" as const }],
    ["b", { version: "v-b", action: "dismiss" as const }],
  ]);
  const next = applyNotificationOverrides(initial, overrides);
  expect(next.items.filter(entry => !entry.dismissed).map(entry => entry.id)).toEqual(["c"]);
  expect(next.unread).toBe(1);
});

it("dismisses several rows immediately and posts every id without waiting on earlier clicks", async () => {
  const initial = feedOf(item("a"), item("b"), item("c"));
  live.feed.data = initial;
  const posts: string[][] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { ids: string[] };
    posts.push(body.ids);
    await gate;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }));

  const { result, rerender } = renderHook(() => useNotifications());
  let first!: Promise<void>;
  let second!: Promise<void>;
  await act(async () => {
    first = result.current.update({ ids: ["a"], action: "dismiss" });
    second = result.current.update({ ids: ["b"], action: "dismiss" });
  });
  expect(result.current.data?.items.filter(entry => !entry.dismissed).map(entry => entry.id)).toEqual(["c"]);
  expect(result.current.data?.unread).toBe(1);

  await act(async () => {
    release();
    await Promise.all([first, second]);
  });
  expect(posts.flat().sort()).toEqual(["a", "b"]);

  live.feed.data = initial;
  rerender();
  expect(result.current.data?.items.filter(entry => !entry.dismissed).map(entry => entry.id)).toEqual(["c"]);
  expect(result.current.data?.unread).toBe(1);
});
